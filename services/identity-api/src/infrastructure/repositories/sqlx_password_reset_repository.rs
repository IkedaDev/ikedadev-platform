use crate::domain::models::PasswordResetCandidate;
use crate::domain::repositories::{ConsumePasswordResetOutcome, PasswordResetTokenRepository};
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct CandidateRow {
    user_id: Uuid,
    tenant_id: Uuid,
    tenant_slug: String,
    tenant_name: String,
    email: String,
    full_name: String,
}

#[derive(Debug, FromRow)]
struct ResolveTenantRow {
    tenant_id: Uuid,
}

#[derive(Debug, FromRow)]
struct LockedResetTokenRow {
    id: Uuid,
    user_id: Uuid,
    expires_at: DateTime<Utc>,
    used_at: Option<DateTime<Utc>>,
}

/// PostgreSQL + RLS implementation of `PasswordResetTokenRepository`.
pub struct SqlxPasswordResetTokenRepository {
    pool: PgPool,
}

impl SqlxPasswordResetTokenRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl PasswordResetTokenRepository for SqlxPasswordResetTokenRepository {
    async fn find_reset_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<PasswordResetCandidate>, AppError> {
        let rows = sqlx::query_as::<_, CandidateRow>(
            r#"
            SELECT user_id, tenant_id, tenant_slug, tenant_name, email, full_name
            FROM auth_find_password_reset_candidates($1, $2)
            "#,
        )
        .bind(email)
        .bind(tenant_slug)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to find password reset candidates: {e}"))
        })?;

        Ok(rows
            .into_iter()
            .map(|r| PasswordResetCandidate {
                user_id: r.user_id,
                tenant_id: r.tenant_id,
                tenant_slug: r.tenant_slug,
                tenant_name: r.tenant_name,
                email: r.email,
                full_name: r.full_name,
            })
            .collect())
    }

    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError> {
        let row = sqlx::query_as::<_, ResolveTenantRow>(
            r#"
            SELECT tenant_id
            FROM auth_resolve_password_reset_token($1)
            "#,
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to resolve password reset token tenant: {e}"
            ))
        })?;

        Ok(row.map(|r| r.tenant_id))
    }

    async fn create_token(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
    ) -> Result<Uuid, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Invalidate any previously issued unused tokens for this user in this tenant
        sqlx::query(
            r#"
            UPDATE password_reset_tokens
            SET used_at = NOW()
            WHERE tenant_id = $1 AND user_id = $2 AND used_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to invalidate prior password reset tokens: {e}"
            ))
        })?;

        let id = Uuid::new_v4();
        sqlx::query(
            r#"
            INSERT INTO password_reset_tokens (id, tenant_id, user_id, token_hash, expires_at)
            VALUES ($1, $2, $3, $4, $5)
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .bind(user_id)
        .bind(token_hash)
        .bind(expires_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to insert password reset token: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(id)
    }

    async fn consume_and_reset_password(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
        new_password_hash: &str,
    ) -> Result<ConsumePasswordResetOutcome, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, LockedResetTokenRow>(
            r#"
            SELECT id, user_id, expires_at, used_at
            FROM password_reset_tokens
            WHERE token_hash = $1 AND tenant_id = $2
            FOR UPDATE
            "#,
        )
        .bind(token_hash)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to lock password reset token: {e}"))
        })?;

        let Some(row) = existing else {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(ConsumePasswordResetOutcome::InvalidOrExpired);
        };

        if row.used_at.is_some() || row.expires_at <= Utc::now() {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(ConsumePasswordResetOutcome::InvalidOrExpired);
        }

        // Verify the owning user is still active and not soft-deleted before applying the reset
        let user_active: Option<bool> = sqlx::query_scalar(
            r#"
            SELECT (is_active AND deleted_at IS NULL)
            FROM tenant_users
            WHERE id = $1 AND tenant_id = $2
            FOR UPDATE
            "#,
        )
        .bind(row.user_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to verify user state for password reset: {e}"
            ))
        })?;

        if user_active != Some(true) {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(ConsumePasswordResetOutcome::InvalidOrExpired);
        }

        // Mark token as single-use consumed
        sqlx::query(
            r#"
            UPDATE password_reset_tokens
            SET used_at = NOW()
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(row.id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to mark password reset token used: {e}"))
        })?;

        // Update user password and clear must_change_password
        let updated = sqlx::query(
            r#"
            UPDATE tenant_users
            SET password_hash = $1,
                password_updated_at = NOW(),
                must_change_password = false,
                updated_at = NOW()
            WHERE id = $2
              AND tenant_id = $3
              AND is_active = true
              AND deleted_at IS NULL
            "#,
        )
        .bind(new_password_hash)
        .bind(row.user_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update user password: {e}")))?;

        if updated.rows_affected() == 0 {
            tx.rollback().await.map_err(|e| {
                AppError::DatabaseError(format!("Transaction rollback failed: {e}"))
            })?;
            return Ok(ConsumePasswordResetOutcome::InvalidOrExpired);
        }

        // Revoke all active refresh tokens for this user
        sqlx::query(
            r#"
            UPDATE refresh_tokens
            SET revoked_at = NOW()
            WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(row.user_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to revoke active refresh tokens after password reset: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(ConsumePasswordResetOutcome::ResetCompleted {
            user_id: row.user_id,
        })
    }
}
