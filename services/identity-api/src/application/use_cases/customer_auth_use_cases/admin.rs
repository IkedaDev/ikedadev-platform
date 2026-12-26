use super::{CustomerAuthError, CustomerAuthService};
use crate::domain::models::{
    normalize_allowed_origin, CustomerAccountView, CustomerAuthConfig,
    CustomerOAuthProviderAdminView, FEATURE_CUSTOMER_AUTH,
};
use crate::domain::repositories::{
    AdminUpdateCustomerAccountData, CustomerAccountListFilter, UpsertCustomerAuthConfigData,
    UpsertCustomerOAuthProviderData,
};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::TenantContext;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

pub const SCOPE_CUSTOMER_AUTH_READ: &str = "customer_auth:read";
pub const SCOPE_CUSTOMER_AUTH_WRITE: &str = "customer_auth:write";
const SCOPE_TENANT_ADMIN: &str = "tenant:admin";
const SCOPE_PLATFORM_ADMIN: &str = "platform:admin";

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpsertCustomerAuthConfigCommand {
    pub allow_self_registration: bool,
    pub password_enabled: bool,
    pub otp_enabled: bool,
    pub require_email_verification: bool,
    #[serde(default)]
    pub allowed_redirect_origins: Vec<String>,
    #[serde(default = "default_access_ttl")]
    pub access_token_ttl_seconds: i32,
    #[serde(default = "default_refresh_ttl_days")]
    pub refresh_token_ttl_days: i32,
}

const fn default_access_ttl() -> i32 {
    900
}

const fn default_refresh_ttl_days() -> i32 {
    30
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpsertCustomerOAuthProviderCommand {
    pub is_enabled: bool,
    pub client_id: String,
    /// Optional on updates to preserve previously encrypted secret; required on first creation.
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub extra_config: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
pub struct AdminListCustomerAccountsQuery {
    pub q: Option<String>,
    pub is_active: Option<bool>,
    pub crm_client_id: Option<Uuid>,
    pub page: Option<u64>,
    pub limit: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct AdminUpdateCustomerAccountCommand {
    #[serde(default)]
    pub is_active: Option<bool>,
    /// Use `Some(Some(uuid))` to link, `Some(None)` to unlink, `None` to leave unchanged.
    #[serde(default, with = "double_option")]
    pub crm_client_id: Option<Option<Uuid>>,
    #[serde(default)]
    pub full_name: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

mod double_option {
    use serde::{Deserialize, Deserializer};

    pub fn deserialize<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
    where
        T: Deserialize<'de>,
        D: Deserializer<'de>,
    {
        Deserialize::deserialize(deserializer).map(Some)
    }
}

fn require_admin_read(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;
    if ctx.has_scope(SCOPE_PLATFORM_ADMIN)
        || ctx.has_scope(SCOPE_TENANT_ADMIN)
        || ctx.has_scope(SCOPE_CUSTOMER_AUTH_READ)
        || ctx.has_scope(SCOPE_CUSTOMER_AUTH_WRITE)
    {
        Ok(())
    } else {
        Err(AppError::Forbidden(format!(
            "Missing required scope: '{SCOPE_CUSTOMER_AUTH_READ}'"
        )))
    }
}

fn require_admin_write(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;
    if ctx.has_scope(SCOPE_PLATFORM_ADMIN)
        || ctx.has_scope(SCOPE_TENANT_ADMIN)
        || ctx.has_scope(SCOPE_CUSTOMER_AUTH_WRITE)
    {
        Ok(())
    } else {
        Err(AppError::Forbidden(format!(
            "Missing required scope: '{SCOPE_CUSTOMER_AUTH_WRITE}'"
        )))
    }
}

impl CustomerAuthService {
    pub async fn admin_get_config(
        &self,
        ctx: &TenantContext,
    ) -> Result<CustomerAuthConfig, CustomerAuthError> {
        require_admin_read(ctx)?;
        self.load_effective_config(ctx.tenant_id).await
    }

    pub async fn admin_upsert_config(
        &self,
        ctx: &TenantContext,
        cmd: UpsertCustomerAuthConfigCommand,
    ) -> Result<CustomerAuthConfig, CustomerAuthError> {
        require_admin_write(ctx)?;

        if !(60..=86_400).contains(&cmd.access_token_ttl_seconds) {
            return Err(AppError::validation(
                "Invalid access_token_ttl_seconds",
                [ValidationErrorDetail::new(
                    "access_token_ttl_seconds",
                    "Must be between 60 and 86400 seconds",
                )],
            )
            .into());
        }
        if !(1..=365).contains(&cmd.refresh_token_ttl_days) {
            return Err(AppError::validation(
                "Invalid refresh_token_ttl_days",
                [ValidationErrorDetail::new(
                    "refresh_token_ttl_days",
                    "Must be between 1 and 365 days",
                )],
            )
            .into());
        }

        let mut normalized_origins = Vec::with_capacity(cmd.allowed_redirect_origins.len());
        for raw in &cmd.allowed_redirect_origins {
            let norm = normalize_allowed_origin(raw, self.allow_insecure_http_urls)?;
            if !normalized_origins.contains(&norm) {
                normalized_origins.push(norm);
            }
        }

        let updated = self
            .repo
            .upsert_config(
                ctx.tenant_id,
                UpsertCustomerAuthConfigData {
                    allow_self_registration: cmd.allow_self_registration,
                    password_enabled: cmd.password_enabled,
                    otp_enabled: cmd.otp_enabled,
                    require_email_verification: cmd.require_email_verification,
                    allowed_redirect_origins: normalized_origins,
                    access_token_ttl_seconds: cmd.access_token_ttl_seconds,
                    refresh_token_ttl_days: cmd.refresh_token_ttl_days,
                },
            )
            .await?;

        Ok(updated)
    }

    pub async fn admin_list_providers(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<CustomerOAuthProviderAdminView>, CustomerAuthError> {
        require_admin_read(ctx)?;
        let rows = self.repo.list_oauth_providers(ctx.tenant_id).await?;
        Ok(rows
            .into_iter()
            .map(CustomerOAuthProviderAdminView::from)
            .collect())
    }

    pub async fn admin_upsert_provider(
        &self,
        ctx: &TenantContext,
        provider: &str,
        cmd: UpsertCustomerOAuthProviderCommand,
    ) -> Result<CustomerOAuthProviderAdminView, CustomerAuthError> {
        require_admin_write(ctx)?;

        let provider_key = provider.trim().to_ascii_lowercase();
        if !self.oauth_registry.is_supported(&provider_key) {
            return Err(AppError::BadRequest(format!(
                "Unsupported OAuth provider '{provider_key}'. Supported providers: {}",
                self.oauth_registry.supported_providers().join(", ")
            ))
            .into());
        }

        let client_id = cmd.client_id.trim();
        if client_id.is_empty() {
            return Err(AppError::validation(
                "Invalid client_id",
                [ValidationErrorDetail::new(
                    "client_id",
                    "client_id cannot be empty",
                )],
            )
            .into());
        }

        let client_secret_encrypted = match cmd.client_secret.as_deref().map(str::trim) {
            Some(secret) if !secret.is_empty() => Some(
                self.cipher
                    .encrypt_json_envelope(&serde_json::json!({ "client_secret": secret }))?,
            ),
            _ => None,
        };

        let scopes: Vec<String> = cmd
            .scopes
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let rec = self
            .repo
            .upsert_oauth_provider(
                ctx.tenant_id,
                UpsertCustomerOAuthProviderData {
                    provider: provider_key,
                    is_enabled: cmd.is_enabled,
                    client_id: client_id.to_string(),
                    client_secret_encrypted,
                    scopes,
                    extra_config: cmd.extra_config.unwrap_or_else(|| serde_json::json!({})),
                },
            )
            .await?;

        Ok(CustomerOAuthProviderAdminView::from(rec))
    }

    pub async fn admin_delete_provider(
        &self,
        ctx: &TenantContext,
        provider: &str,
    ) -> Result<(), CustomerAuthError> {
        require_admin_write(ctx)?;
        let deleted = self
            .repo
            .delete_oauth_provider(ctx.tenant_id, provider)
            .await?;
        if !deleted {
            return Err(AppError::NotFound(format!(
                "OAuth provider '{}' not configured for this tenant",
                provider.trim().to_ascii_lowercase()
            ))
            .into());
        }
        Ok(())
    }

    pub async fn admin_list_accounts(
        &self,
        ctx: &TenantContext,
        query: AdminListCustomerAccountsQuery,
    ) -> Result<(Vec<CustomerAccountView>, u64, u64, u64), CustomerAuthError> {
        require_admin_read(ctx)?;
        let page = query.page.unwrap_or(1).max(1);
        let limit = query.limit.unwrap_or(20).clamp(1, 100);

        let filter = CustomerAccountListFilter {
            search: query.q,
            is_active: query.is_active,
            crm_client_id: query.crm_client_id,
            page,
            limit,
        };

        let (rows, total) = self.repo.list_accounts(ctx.tenant_id, &filter).await?;
        let views = rows
            .into_iter()
            .map(|(acc, idents)| CustomerAccountView::from_parts(acc, idents))
            .collect();

        Ok((views, page, limit, total))
    }

    pub async fn admin_update_account(
        &self,
        ctx: &TenantContext,
        account_id: Uuid,
        cmd: AdminUpdateCustomerAccountCommand,
    ) -> Result<CustomerAccountView, CustomerAuthError> {
        require_admin_write(ctx)?;

        let full_name = cmd.full_name.map(|s| {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        });

        let updated = self
            .repo
            .admin_update_account(
                ctx.tenant_id,
                account_id,
                AdminUpdateCustomerAccountData {
                    is_active: cmd.is_active,
                    crm_client_id: cmd.crm_client_id,
                    full_name,
                    metadata: cmd.metadata,
                },
            )
            .await?
            .ok_or_else(|| AppError::NotFound("Customer account not found".to_string()))?;

        let identities = self
            .repo
            .list_identities_for_account(ctx.tenant_id, updated.id)
            .await?;

        Ok(CustomerAccountView::from_parts(updated, identities))
    }

    pub async fn admin_revoke_sessions(
        &self,
        ctx: &TenantContext,
        account_id: Uuid,
    ) -> Result<u64, CustomerAuthError> {
        require_admin_write(ctx)?;

        let exists = self
            .repo
            .find_account_by_id(ctx.tenant_id, account_id)
            .await?
            .is_some();
        if !exists {
            return Err(AppError::NotFound("Customer account not found".to_string()).into());
        }

        let revoked = self
            .repo
            .revoke_all_refresh_tokens_for_account(ctx.tenant_id, account_id)
            .await?;
        Ok(revoked)
    }

    pub async fn admin_delete_account(
        &self,
        ctx: &TenantContext,
        account_id: Uuid,
    ) -> Result<(), CustomerAuthError> {
        require_admin_write(ctx)?;
        let deleted = self
            .repo
            .soft_delete_account(ctx.tenant_id, account_id)
            .await?;
        if !deleted {
            return Err(AppError::NotFound("Customer account not found".to_string()).into());
        }
        Ok(())
    }
}
