use crate::domain::models::{
    EmailProviderConfig, EmailProviderPublicSettings, EmailProviderType, NotificationChannel,
    NotificationScope,
};
use crate::domain::ports::EmailProviderConfigRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct ProviderConfigRow {
    id: Uuid,
    tenant_id: Uuid,
    scope: String,
    channel: String,
    provider: String,
    from_email: String,
    from_name: Option<String>,
    reply_to: Option<String>,
    config_public: serde_json::Value,
    credentials_encrypted: Option<String>,
    credentials_hint: Option<String>,
    is_active: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<ProviderConfigRow> for EmailProviderConfig {
    type Error = AppError;

    fn try_from(row: ProviderConfigRow) -> Result<Self, Self::Error> {
        let scope = NotificationScope::parse(&row.scope).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid notification scope in DB: {}", row.scope))
        })?;
        let provider = EmailProviderType::parse(&row.provider).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid email provider in DB: {}", row.provider))
        })?;
        let channel = if row.channel.eq_ignore_ascii_case("EMAIL") {
            NotificationChannel::Email
        } else {
            return Err(AppError::DatabaseError(format!(
                "Invalid channel in DB: {}",
                row.channel
            )));
        };
        let config_public: EmailProviderPublicSettings =
            serde_json::from_value(row.config_public).unwrap_or_default();

        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            scope,
            channel,
            provider,
            from_email: row.from_email,
            from_name: row.from_name,
            reply_to: row.reply_to,
            config_public,
            credentials_encrypted: row.credentials_encrypted,
            credentials_hint: row.credentials_hint,
            is_active: row.is_active,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub struct SqlxEmailProviderConfigRepository {
    pool: PgPool,
}

impl SqlxEmailProviderConfigRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl EmailProviderConfigRepository for SqlxEmailProviderConfigRepository {
    async fn find_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Option<EmailProviderConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, ProviderConfigRow>(
            r#"
            SELECT id, tenant_id, scope, channel, provider, from_email, from_name, reply_to,
                   config_public, credentials_encrypted, credentials_hint, is_active,
                   created_at, updated_at
            FROM email_provider_configs
            WHERE tenant_id = $1 AND scope = $2 AND channel = 'EMAIL'
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to query email provider config: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn upsert(&self, cfg: &EmailProviderConfig) -> Result<EmailProviderConfig, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, cfg.tenant_id).await?;
        let config_json = serde_json::to_value(&cfg.config_public).map_err(|e| {
            AppError::InternalServerError(format!(
                "Failed to serialize public provider config: {e}"
            ))
        })?;

        let row = sqlx::query_as::<_, ProviderConfigRow>(
            r#"
            INSERT INTO email_provider_configs (
                id, tenant_id, scope, channel, provider, from_email, from_name, reply_to,
                config_public, credentials_encrypted, credentials_hint, is_active,
                created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            ON CONFLICT (tenant_id, scope, channel)
            DO UPDATE SET
                provider = EXCLUDED.provider,
                from_email = EXCLUDED.from_email,
                from_name = EXCLUDED.from_name,
                reply_to = EXCLUDED.reply_to,
                config_public = EXCLUDED.config_public,
                credentials_encrypted = EXCLUDED.credentials_encrypted,
                credentials_hint = EXCLUDED.credentials_hint,
                is_active = EXCLUDED.is_active,
                updated_at = EXCLUDED.updated_at
            RETURNING id, tenant_id, scope, channel, provider, from_email, from_name, reply_to,
                      config_public, credentials_encrypted, credentials_hint, is_active,
                      created_at, updated_at
            "#,
        )
        .bind(cfg.id)
        .bind(cfg.tenant_id)
        .bind(cfg.scope.as_str())
        .bind(cfg.channel.as_str())
        .bind(cfg.provider.as_str())
        .bind(&cfg.from_email)
        .bind(&cfg.from_name)
        .bind(&cfg.reply_to)
        .bind(config_json)
        .bind(&cfg.credentials_encrypted)
        .bind(&cfg.credentials_hint)
        .bind(cfg.is_active)
        .bind(cfg.created_at)
        .bind(cfg.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to upsert email provider config: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.try_into()
    }

    async fn delete_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            r#"
            DELETE FROM email_provider_configs
            WHERE tenant_id = $1 AND scope = $2 AND channel = 'EMAIL'
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to delete email provider config: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
