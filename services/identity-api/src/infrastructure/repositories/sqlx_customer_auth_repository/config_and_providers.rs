use super::SqlxCustomerAuthRepository;
use crate::domain::models::{CustomerAuthConfig, CustomerOAuthProviderRecord};
use crate::domain::repositories::{UpsertCustomerAuthConfigData, UpsertCustomerOAuthProviderData};
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::error::AppError;
use sqlx::{postgres::PgRow, Row};
use uuid::Uuid;

fn map_config_row(row: &PgRow) -> CustomerAuthConfig {
    CustomerAuthConfig {
        tenant_id: row.get("tenant_id"),
        allow_self_registration: row.get("allow_self_registration"),
        password_enabled: row.get("password_enabled"),
        otp_enabled: row.get("otp_enabled"),
        require_email_verification: row.get("require_email_verification"),
        allowed_redirect_origins: row.get("allowed_redirect_origins"),
        access_token_ttl_seconds: row.get("access_token_ttl_seconds"),
        refresh_token_ttl_days: row.get("refresh_token_ttl_days"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

fn map_provider_row(row: &PgRow) -> CustomerOAuthProviderRecord {
    CustomerOAuthProviderRecord {
        id: row.get("id"),
        tenant_id: row.get("tenant_id"),
        provider: row.get("provider"),
        is_enabled: row.get("is_enabled"),
        client_id: row.get("client_id"),
        client_secret_encrypted: row.get("client_secret_encrypted"),
        scopes: row.get("scopes"),
        extra_config: row.get("extra_config"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

impl SqlxCustomerAuthRepository {
    pub(crate) async fn get_config_impl(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<CustomerAuthConfig>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "SELECT tenant_id, allow_self_registration, password_enabled, otp_enabled,
                    require_email_verification, allowed_redirect_origins,
                    access_token_ttl_seconds, refresh_token_ttl_days, created_at, updated_at
             FROM customer_auth_configs
             WHERE tenant_id = $1",
        )
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to load customer_auth_configs: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit get_config transaction: {e}"))
        })?;
        Ok(row.as_ref().map(map_config_row))
    }

    pub(crate) async fn upsert_config_impl(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerAuthConfigData,
    ) -> Result<CustomerAuthConfig, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "INSERT INTO customer_auth_configs (
                tenant_id, allow_self_registration, password_enabled, otp_enabled,
                require_email_verification, allowed_redirect_origins,
                access_token_ttl_seconds, refresh_token_ttl_days
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (tenant_id) DO UPDATE SET
                allow_self_registration = EXCLUDED.allow_self_registration,
                password_enabled = EXCLUDED.password_enabled,
                otp_enabled = EXCLUDED.otp_enabled,
                require_email_verification = EXCLUDED.require_email_verification,
                allowed_redirect_origins = EXCLUDED.allowed_redirect_origins,
                access_token_ttl_seconds = EXCLUDED.access_token_ttl_seconds,
                refresh_token_ttl_days = EXCLUDED.refresh_token_ttl_days,
                updated_at = NOW()
             RETURNING tenant_id, allow_self_registration, password_enabled, otp_enabled,
                       require_email_verification, allowed_redirect_origins,
                       access_token_ttl_seconds, refresh_token_ttl_days, created_at, updated_at",
        )
        .bind(tenant_id)
        .bind(data.allow_self_registration)
        .bind(data.password_enabled)
        .bind(data.otp_enabled)
        .bind(data.require_email_verification)
        .bind(&data.allowed_redirect_origins)
        .bind(data.access_token_ttl_seconds)
        .bind(data.refresh_token_ttl_days)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to upsert customer_auth_configs: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit upsert_config transaction: {e}"))
        })?;
        Ok(map_config_row(&row))
    }

    pub(crate) async fn list_oauth_providers_impl(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<CustomerOAuthProviderRecord>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query(
            "SELECT id, tenant_id, provider, is_enabled, client_id, client_secret_encrypted,
                    scopes, extra_config, created_at, updated_at
             FROM customer_oauth_providers
             WHERE tenant_id = $1
             ORDER BY provider ASC",
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to list customer_oauth_providers: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit list_oauth_providers tx: {e}"))
        })?;
        Ok(rows.iter().map(map_provider_row).collect())
    }

    pub(crate) async fn get_oauth_provider_impl(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<Option<CustomerOAuthProviderRecord>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "SELECT id, tenant_id, provider, is_enabled, client_id, client_secret_encrypted,
                    scopes, extra_config, created_at, updated_at
             FROM customer_oauth_providers
             WHERE tenant_id = $1 AND provider = $2",
        )
        .bind(tenant_id)
        .bind(provider.trim().to_ascii_lowercase())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to load customer_oauth_provider: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit get_oauth_provider tx: {e}"))
        })?;
        Ok(row.as_ref().map(map_provider_row))
    }

    pub(crate) async fn upsert_oauth_provider_impl(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerOAuthProviderData,
    ) -> Result<CustomerOAuthProviderRecord, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let provider = data.provider.trim().to_ascii_lowercase();

        let existing = sqlx::query(
            "SELECT client_secret_encrypted FROM customer_oauth_providers
             WHERE tenant_id = $1 AND provider = $2
             FOR UPDATE",
        )
        .bind(tenant_id)
        .bind(&provider)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to query existing oauth provider: {e}"))
        })?;

        let secret_envelope = match (data.client_secret_encrypted, existing) {
            (Some(new_secret), _) => new_secret,
            (None, Some(row)) => row.get::<serde_json::Value, _>("client_secret_encrypted"),
            (None, None) => {
                return Err(AppError::BadRequest(
                    "client_secret is required when configuring a new OAuth provider".to_string(),
                ));
            }
        };

        let row = sqlx::query(
            "INSERT INTO customer_oauth_providers (
                tenant_id, provider, is_enabled, client_id, client_secret_encrypted, scopes, extra_config
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (tenant_id, provider) DO UPDATE SET
                is_enabled = EXCLUDED.is_enabled,
                client_id = EXCLUDED.client_id,
                client_secret_encrypted = EXCLUDED.client_secret_encrypted,
                scopes = EXCLUDED.scopes,
                extra_config = EXCLUDED.extra_config,
                updated_at = NOW()
             RETURNING id, tenant_id, provider, is_enabled, client_id, client_secret_encrypted,
                       scopes, extra_config, created_at, updated_at",
        )
        .bind(tenant_id)
        .bind(&provider)
        .bind(data.is_enabled)
        .bind(data.client_id.trim())
        .bind(&secret_envelope)
        .bind(&data.scopes)
        .bind(&data.extra_config)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to upsert customer_oauth_provider: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit upsert_oauth_provider tx: {e}"))
        })?;
        Ok(map_provider_row(&row))
    }

    pub(crate) async fn delete_oauth_provider_impl(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "DELETE FROM customer_oauth_providers WHERE tenant_id = $1 AND provider = $2",
        )
        .bind(tenant_id)
        .bind(provider.trim().to_ascii_lowercase())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to delete customer_oauth_provider: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit delete_oauth_provider tx: {e}"))
        })?;
        Ok(res.rows_affected() > 0)
    }
}
