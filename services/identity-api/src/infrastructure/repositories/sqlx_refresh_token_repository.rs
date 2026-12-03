use crate::domain::models::{ClientMeta, RefreshTokenRecord};
use crate::domain::repositories::{RefreshTokenRepository, RotateRefreshOutcome};
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct ResolveTenantRow {
    tenant_id: Uuid,
}

#[derive(Debug, FromRow)]
struct LockedRefreshRow {
    id: Uuid,
    user_id: Uuid,
    family_id: Uuid,
    expires_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
    replaced_by_id: Option<Uuid>,
}

/// PostgreSQL + RLS implementation of `RefreshTokenRepository`.
pub struct SqlxRefreshTokenRepository {
    pool: PgPool,
}

impl SqlxRefreshTokenRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl RefreshTokenRepository for SqlxRefreshTokenRepository {
    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError> {
        let row = sqlx::query_as::<_, ResolveTenantRow>(
            r#"
            SELECT tenant_id
            FROM auth_resolve_refresh_token($1)
            "#,
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to resolve refresh token tenant: {e}"))
        })?;

        Ok(row.map(|r| r.tenant_id))
    }

    async fn insert(&self, tenant_id: Uuid, record: &RefreshTokenRecord) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        sqlx::query(
            r#"
            INSERT INTO refresh_tokens (
                id, tenant_id, user_id, family_id, token_hash,
                expires_at, revoked_at, replaced_by_id, user_agent, ip_address, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            "#,
        )
        .bind(record.id)
        .bind(tenant_id)
        .bind(record.user_id)
        .bind(record.family_id)
        .bind(&record.token_hash)
        .bind(record.expires_at)
        .bind(record.revoked_at)
        .bind(record.replaced_by_id)
        .bind(&record.user_agent)
        .bind(&record.ip_address)
        .bind(record.created_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to insert refresh token: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(())
    }

    async fn rotate(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        meta: &ClientMeta,
    ) -> Result<RotateRefreshOutcome, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, LockedRefreshRow>(
            r#"
            SELECT id, user_id, family_id, expires_at, revoked_at, replaced_by_id
            FROM refresh_tokens
            WHERE token_hash = $1 AND tenant_id = $2
            FOR UPDATE
            "#,
        )
        .bind(old_token_hash)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock refresh token: {e}")))?;

        let Some(row) = existing else {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(RotateRefreshOutcome::InvalidOrExpired);
        };

        // Reuse / theft detection: token was already revoked or rotated previously
        if row.revoked_at.is_some() || row.replaced_by_id.is_some() {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = COALESCE(revoked_at, NOW())
                WHERE family_id = $1 AND tenant_id = $2 AND revoked_at IS NULL
                "#,
            )
            .bind(row.family_id)
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to revoke compromised token family: {e}"))
            })?;

            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

            return Ok(RotateRefreshOutcome::ReusedToken {
                family_id: row.family_id,
            });
        }

        if row.expires_at <= Utc::now() {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = NOW()
                WHERE id = $1 AND tenant_id = $2
                "#,
            )
            .bind(row.id)
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to mark expired refresh token: {e}"))
            })?;

            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

            return Ok(RotateRefreshOutcome::InvalidOrExpired);
        }

        // Verify the owning user is still active and not soft-deleted BEFORE inserting a rotated token
        let user_active: Option<bool> = sqlx::query_scalar(
            r#"
            SELECT (is_active AND deleted_at IS NULL)
            FROM tenant_users
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(row.user_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to verify user active state: {e}")))?;

        if user_active != Some(true) {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = COALESCE(revoked_at, NOW())
                WHERE family_id = $1 AND tenant_id = $2 AND revoked_at IS NULL
                "#,
            )
            .bind(row.family_id)
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to revoke refresh token family for inactive user: {e}"
                ))
            })?;

            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

            return Ok(RotateRefreshOutcome::InvalidOrExpired);
        }

        let new_id = Uuid::new_v4();
        let now = Utc::now();

        sqlx::query(
            r#"
            INSERT INTO refresh_tokens (
                id, tenant_id, user_id, family_id, token_hash,
                expires_at, revoked_at, replaced_by_id, user_agent, ip_address, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, $7, $8, $9)
            "#,
        )
        .bind(new_id)
        .bind(tenant_id)
        .bind(row.user_id)
        .bind(row.family_id)
        .bind(new_token_hash)
        .bind(new_expires_at)
        .bind(&meta.user_agent)
        .bind(&meta.ip_address)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to insert rotated refresh token: {e}"))
        })?;

        sqlx::query(
            r#"
            UPDATE refresh_tokens
            SET revoked_at = $1, replaced_by_id = $2
            WHERE id = $3 AND tenant_id = $4
            "#,
        )
        .bind(now)
        .bind(new_id)
        .bind(row.id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to mark old refresh token rotated: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(RotateRefreshOutcome::Rotated {
            user_id: row.user_id,
            family_id: row.family_id,
            new_record_id: new_id,
        })
    }

    async fn revoke_by_hash(&self, tenant_id: Uuid, token_hash: &str) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let family_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT family_id
            FROM refresh_tokens
            WHERE token_hash = $1 AND tenant_id = $2
            "#,
        )
        .bind(token_hash)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to look up refresh token family: {e}"))
        })?;

        let rows_affected = if let Some(fid) = family_id {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = NOW()
                WHERE family_id = $1 AND tenant_id = $2 AND revoked_at IS NULL
                "#,
            )
            .bind(fid)
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to revoke refresh token family: {e}"))
            })?
            .rows_affected()
        } else {
            0
        };

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(rows_affected > 0)
    }

    async fn revoke_all_for_user(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        except_token_hash: Option<&str>,
    ) -> Result<u64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = if let Some(keep_hash) = except_token_hash {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = NOW()
                WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND token_hash <> $3
                "#,
            )
            .bind(tenant_id)
            .bind(user_id)
            .bind(keep_hash)
            .execute(&mut *tx)
            .await
        } else {
            sqlx::query(
                r#"
                UPDATE refresh_tokens
                SET revoked_at = NOW()
                WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await
        }
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to revoke user refresh tokens: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected())
    }
}
