use crate::domain::models::{GatewayEnvironment, GatewayProvider, PaymentGatewayConfig};
use crate::domain::repositories::GatewayConfigRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct GatewayRow {
    id: Uuid,
    tenant_id: Uuid,
    provider: String,
    display_name: String,
    environment: String,
    supported_currencies: Vec<String>,
    credentials_encrypted: serde_json::Value,
    webhook_secret_hash: Option<String>,
    is_active: bool,
    is_default: bool,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<GatewayRow> for PaymentGatewayConfig {
    type Error = AppError;

    fn try_from(row: GatewayRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            provider: GatewayProvider::from_str(&row.provider)?,
            display_name: row.display_name,
            environment: GatewayEnvironment::from_str(&row.environment)?,
            supported_currencies: row.supported_currencies,
            credentials_encrypted: row.credentials_encrypted,
            webhook_secret_hash: row.webhook_secret_hash,
            is_active: row.is_active,
            is_default: row.is_default,
            metadata: row.metadata,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        })
    }
}

pub struct SqlxGatewayConfigRepository {
    pool: PgPool,
}

impl SqlxGatewayConfigRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

fn map_db_err(err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "A gateway configuration with that provider/environment or default flag already exists"
                    .to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("Gateway repository error: {err}"))
}

#[async_trait]
impl GatewayConfigRepository for SqlxGatewayConfigRepository {
    async fn create(
        &self,
        tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if config.is_default {
            sqlx::query(
                "UPDATE payment_gateway_configs SET is_default = false, updated_at = NOW() WHERE tenant_id = $1 AND is_default = true AND deleted_at IS NULL",
            )
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(map_db_err)?;
        }

        let row = sqlx::query_as::<_, GatewayRow>(
            r#"
            INSERT INTO payment_gateway_configs (
                id, tenant_id, provider, display_name, environment,
                supported_currencies, credentials_encrypted, webhook_secret_hash,
                is_active, is_default, metadata, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            RETURNING id, tenant_id, provider, display_name, environment,
                      supported_currencies, credentials_encrypted, webhook_secret_hash,
                      is_active, is_default, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(config.id)
        .bind(tenant_id)
        .bind(config.provider.as_str())
        .bind(&config.display_name)
        .bind(config.environment.as_str())
        .bind(&config.supported_currencies)
        .bind(&config.credentials_encrypted)
        .bind(&config.webhook_secret_hash)
        .bind(config.is_active)
        .bind(config.is_default)
        .bind(&config.metadata)
        .bind(config.created_at)
        .bind(config.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PaymentGatewayConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, GatewayRow>(
            r#"
            SELECT id, tenant_id, provider, display_name, environment,
                   supported_currencies, credentials_encrypted, webhook_secret_hash,
                   is_active, is_default, metadata, created_at, updated_at, deleted_at
            FROM payment_gateway_configs
            WHERE deleted_at IS NULL
            ORDER BY is_default DESC, created_at ASC
            "#,
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, GatewayRow>(
            r#"
            SELECT id, tenant_id, provider, display_name, environment,
                   supported_currencies, credentials_encrypted, webhook_secret_hash,
                   is_active, is_default, metadata, created_at, updated_at, deleted_at
            FROM payment_gateway_configs
            WHERE id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_active_for_provider(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        environment: Option<GatewayEnvironment>,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = match environment {
            Some(env) => {
                sqlx::query_as::<_, GatewayRow>(
                    r#"
                    SELECT id, tenant_id, provider, display_name, environment,
                           supported_currencies, credentials_encrypted, webhook_secret_hash,
                           is_active, is_default, metadata, created_at, updated_at, deleted_at
                    FROM payment_gateway_configs
                    WHERE provider = $1 AND environment = $2 AND is_active = true AND deleted_at IS NULL
                    LIMIT 1
                    "#,
                )
                .bind(provider.as_str())
                .bind(env.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(map_db_err)?
            }
            None => {
                sqlx::query_as::<_, GatewayRow>(
                    r#"
                    SELECT id, tenant_id, provider, display_name, environment,
                           supported_currencies, credentials_encrypted, webhook_secret_hash,
                           is_active, is_default, metadata, created_at, updated_at, deleted_at
                    FROM payment_gateway_configs
                    WHERE provider = $1 AND is_active = true AND deleted_at IS NULL
                    ORDER BY is_default DESC, CASE WHEN environment = 'PRODUCTION' THEN 0 ELSE 1 END
                    LIMIT 1
                    "#,
                )
                .bind(provider.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(map_db_err)?
            }
        };

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_default(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, GatewayRow>(
            r#"
            SELECT id, tenant_id, provider, display_name, environment,
                   supported_currencies, credentials_encrypted, webhook_secret_hash,
                   is_active, is_default, metadata, created_at, updated_at, deleted_at
            FROM payment_gateway_configs
            WHERE is_active = true AND deleted_at IS NULL
            ORDER BY is_default DESC, created_at ASC
            LIMIT 1
            "#,
        )
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if config.is_default {
            sqlx::query(
                "UPDATE payment_gateway_configs SET is_default = false, updated_at = NOW() WHERE tenant_id = $1 AND id <> $2 AND is_default = true AND deleted_at IS NULL",
            )
            .bind(tenant_id)
            .bind(config.id)
            .execute(&mut *tx)
            .await
            .map_err(map_db_err)?;
        }

        let row = sqlx::query_as::<_, GatewayRow>(
            r#"
            UPDATE payment_gateway_configs
            SET display_name = $2,
                environment = $3,
                supported_currencies = $4,
                credentials_encrypted = $5,
                webhook_secret_hash = $6,
                is_active = $7,
                is_default = $8,
                metadata = $9,
                updated_at = NOW()
            WHERE id = $1 AND deleted_at IS NULL
            RETURNING id, tenant_id, provider, display_name, environment,
                      supported_currencies, credentials_encrypted, webhook_secret_hash,
                      is_active, is_default, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(config.id)
        .bind(&config.display_name)
        .bind(config.environment.as_str())
        .bind(&config.supported_currencies)
        .bind(&config.credentials_encrypted)
        .bind(&config.webhook_secret_hash)
        .bind(config.is_active)
        .bind(config.is_default)
        .bind(&config.metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_db_err)?
        .ok_or_else(|| AppError::NotFound("Payment gateway configuration not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE payment_gateway_configs SET deleted_at = NOW(), is_default = false, is_active = false, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
