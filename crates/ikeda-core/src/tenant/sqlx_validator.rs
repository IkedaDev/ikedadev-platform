use crate::error::AppError;
use crate::tenant::{resolve_enabled_features_from_json, ApiKeyValidator, AuthenticatedKey};
use async_trait::async_trait;
use serde::Deserialize;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct AuthenticateApiKeyJsonRow {
    row_json: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct AuthenticateApiKeyPayload {
    tenant_id: Uuid,
    #[serde(default)]
    scopes: Vec<String>,
    #[serde(default)]
    tenant_features: Option<serde_json::Value>,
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
        // Using `to_jsonb(r)` reads `(tenant_id, scopes, tenant_features)` from the updated
        // `identity_db` function while remaining resilient if an isolated legacy test DB only
        // defines `(tenant_id, scopes)`.
        let row = sqlx::query_as::<_, AuthenticateApiKeyJsonRow>(
            r#"
            SELECT to_jsonb(r) AS row_json
            FROM authenticate_api_key($1) AS r
            "#,
        )
        .bind(key_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to authenticate API key: {e}")))?;

        match row {
            Some(r) => {
                let payload: AuthenticateApiKeyPayload = serde_json::from_value(r.row_json)
                    .map_err(|e| {
                        AppError::DatabaseError(format!(
                            "Failed to decode authenticate_api_key response: {e}"
                        ))
                    })?;

                let enabled_features = payload
                    .tenant_features
                    .as_ref()
                    .map(resolve_enabled_features_from_json);

                Ok(Some(AuthenticatedKey {
                    tenant_id: payload.tenant_id,
                    scopes: payload.scopes,
                    enabled_features,
                }))
            }
            None => Ok(None),
        }
    }
}
