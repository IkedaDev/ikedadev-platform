use crate::domain::models::{LoginCandidate, TenantUser};
use crate::domain::repositories::CredentialRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct LoginCandidateRow {
    user_id: Uuid,
    tenant_id: Uuid,
    tenant_slug: String,
    tenant_name: String,
    email: String,
    full_name: String,
    roles: Vec<String>,
    password_hash: String,
    must_change_password: bool,
}

#[derive(Debug, FromRow)]
struct UserWithPasswordRow {
    id: Uuid,
    tenant_id: Uuid,
    email: String,
    full_name: String,
    roles: Vec<String>,
    is_active: bool,
    must_change_password: bool,
    last_login_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
    password_hash: Option<String>,
}

/// PostgreSQL implementation of `CredentialRepository` using `SECURITY DEFINER`
/// pre-RLS lookup for login and RLS-bound transactions for all mutations.
pub struct SqlxCredentialRepository {
    pool: PgPool,
}

impl SqlxCredentialRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl CredentialRepository for SqlxCredentialRepository {
    async fn find_login_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<LoginCandidate>, AppError> {
        let rows = sqlx::query_as::<_, LoginCandidateRow>(
            r#"
            SELECT user_id, tenant_id, tenant_slug, tenant_name,
                   email, full_name, roles, password_hash, must_change_password
            FROM auth_find_login_candidates($1, $2)
            "#,
        )
        .bind(email)
        .bind(tenant_slug)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to query login candidates: {e}")))?;

        Ok(rows
            .into_iter()
            .map(|r| LoginCandidate {
                user_id: r.user_id,
                tenant_id: r.tenant_id,
                tenant_slug: r.tenant_slug,
                tenant_name: r.tenant_name,
                email: r.email,
                full_name: r.full_name,
                roles: r.roles,
                password_hash: r.password_hash,
                must_change_password: r.must_change_password,
            })
            .collect())
    }

    async fn find_user_with_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<(TenantUser, Option<String>)>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, UserWithPasswordRow>(
            r#"
            SELECT id, tenant_id, email, full_name, roles,
                   is_active, must_change_password, last_login_at,
                   created_at, updated_at, deleted_at, password_hash
            FROM tenant_users
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(user_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to load user credentials under RLS: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.map(|r| {
            let user = TenantUser {
                id: r.id,
                tenant_id: r.tenant_id,
                email: r.email,
                full_name: r.full_name,
                roles: r.roles,
                is_active: r.is_active,
                must_change_password: r.must_change_password,
                last_login_at: r.last_login_at,
                created_at: r.created_at,
                updated_at: r.updated_at,
                deleted_at: r.deleted_at,
            };
            (user, r.password_hash)
        }))
    }

    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        password_hash: &str,
        must_change_password: bool,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            UPDATE tenant_users
            SET password_hash = $1,
                password_updated_at = NOW(),
                must_change_password = $2,
                updated_at = NOW()
            WHERE id = $3 AND tenant_id = $4 AND deleted_at IS NULL
            "#,
        )
        .bind(password_hash)
        .bind(must_change_password)
        .bind(user_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update password hash: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }

    async fn update_password_and_revoke_sessions(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        password_hash: &str,
        must_change_password: bool,
        except_token_hash: Option<&str>,
    ) -> Result<Option<bool>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            UPDATE tenant_users
            SET password_hash = $1,
                password_updated_at = NOW(),
                must_change_password = $2,
                updated_at = NOW()
            WHERE id = $3 AND tenant_id = $4 AND deleted_at IS NULL
            "#,
        )
        .bind(password_hash)
        .bind(must_change_password)
        .bind(user_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update password hash: {e}")))?;

        if result.rows_affected() == 0 {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(Some(false));
        }

        if let Some(keep_hash) = except_token_hash {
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

        Ok(Some(true))
    }

    async fn touch_last_login(&self, tenant_id: Uuid, user_id: Uuid) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        sqlx::query(
            r#"
            UPDATE tenant_users
            SET last_login_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(user_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update last_login_at: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(())
    }
}
