use crate::error::AppError;
use crate::tenant::{ApiKeyValidator, AuthenticatedKey};
use async_trait::async_trait;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct AuthenticateApiKeyRow {
    tenant_id: Uuid,
    scopes: Vec<String>,
}

/// SQLx-backed `ApiKeyValidator` calling `public.authenticate_api_key($1)` on `identity_db`.
///
/// Centralized in `ikeda-core` (behind the `sqlx` feature) so all microservices and
/// `ikeda-monolith` share the exact same implementation without duplication.
pub struct SqlxApiKeyValidator {
    pool: PgPool,
}

impl SqlxApiKeyValidator {
    /// Creates a new validator backed by a pool connected to `identity_db`.
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl ApiKeyValidator for SqlxApiKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        let row = sqlx::query_as::<_, AuthenticateApiKeyRow>(
            r#"
            SELECT tenant_id, scopes
            FROM authenticate_api_key($1)
            "#,
        )
        .bind(key_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to authenticate API key: {e}")))?;

        Ok(row.map(|r| AuthenticatedKey {
            tenant_id: r.tenant_id,
            scopes: r.scopes,
        }))
    }
}
