pub mod admin;
pub mod oauth;
pub mod public_auth;
pub mod tokens_and_recovery;

#[cfg(test)]
mod tests;

pub use admin::{
    AdminActivationTokenPayload, AdminCreateCustomerAccountCommand,
    AdminCreatedCustomerAccountResponse, AdminIssuedActivationTokenResponse,
    AdminListCustomerAccountsQuery, AdminUpdateCustomerAccountCommand,
    UpsertCustomerAuthConfigCommand, UpsertCustomerOAuthProviderCommand,
};
pub use oauth::{CustomerOAuthExchangeCommand, CustomerOAuthStartCommand};
pub use public_auth::{
    CustomerLoginCommand, CustomerLogoutCommand, CustomerRefreshCommand, CustomerRegisterCommand,
    UpdateCustomerProfileCommand,
};
pub use tokens_and_recovery::{
    CustomerEmailVerificationRequestCommand, CustomerEmailVerifyCommand, CustomerOtpRequestCommand,
    CustomerOtpVerifyCommand, CustomerPasswordForgotCommand, CustomerPasswordResetCommand,
};

use crate::domain::models::{
    ClientMeta, CustomerAccount, CustomerAccountView, CustomerAuthConfig,
    CustomerAuthTokenResponse, RateLimitDecision, ResolvedCustomerTenant, FEATURE_CUSTOMER_AUTH,
};
use crate::domain::repositories::CustomerAuthRepository;
use crate::domain::services::{
    AuthRateLimiterPort, CustomerAccessTokenInput, OAuthProviderRegistry, PasswordHasherPort,
    TokenIssuerPort,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{Duration, Utc};
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::resolve_enabled_features_from_json;
use rand::{Rng, RngCore};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

/// Domain-specific error for B2C Customer Auth carrying structured HTTP status & machine codes.
#[derive(Debug)]
pub enum CustomerAuthError {
    /// 403 Forbidden with an explicit machine-readable error code
    /// (e.g. `"EMAIL_NOT_VERIFIED"`, `"SELF_REGISTRATION_DISABLED"`).
    ForbiddenWithCode { code: &'static str, message: String },
    /// 429 Too Many Requests with `Retry-After` seconds.
    RateLimited { retry_after_secs: u64 },
    /// Standard `AppError` (`400`, `401`, `403 MODULE_DISABLED`, `404`, `409 ConflictWithCode`, `422`, `500`).
    App(AppError),
}

impl From<AppError> for CustomerAuthError {
    fn from(err: AppError) -> Self {
        Self::App(err)
    }
}

/// Unified B2C Customer Auth application service orchestrating all public and admin use cases.
#[derive(Clone)]
pub struct CustomerAuthService {
    pub(crate) repo: Arc<dyn CustomerAuthRepository>,
    pub(crate) hasher: Arc<dyn PasswordHasherPort>,
    pub(crate) token_issuer: Arc<dyn TokenIssuerPort>,
    pub(crate) rate_limiter: Arc<dyn AuthRateLimiterPort>,
    pub(crate) cipher: Arc<AesGcmSecretCipher>,
    pub(crate) oauth_registry: OAuthProviderRegistry,
    pub(crate) allow_insecure_http_urls: bool,
}

impl CustomerAuthService {
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        repo: Arc<dyn CustomerAuthRepository>,
        hasher: Arc<dyn PasswordHasherPort>,
        token_issuer: Arc<dyn TokenIssuerPort>,
        rate_limiter: Arc<dyn AuthRateLimiterPort>,
        cipher: Arc<AesGcmSecretCipher>,
        oauth_registry: OAuthProviderRegistry,
        allow_insecure_http_urls: bool,
    ) -> Self {
        Self {
            repo,
            hasher,
            token_issuer,
            rate_limiter,
            cipher,
            oauth_registry,
            allow_insecure_http_urls,
        }
    }

    pub(crate) async fn resolve_active_customer_auth_tenant(
        &self,
        tenant_slug: &str,
    ) -> Result<ResolvedCustomerTenant, CustomerAuthError> {
        let slug = tenant_slug.trim();
        if slug.is_empty() {
            return Err(AppError::NotFound("Tenant not found".to_string()).into());
        }

        let resolved = self
            .repo
            .resolve_tenant_by_slug(slug)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Active tenant '{slug}' not found")))?;

        if !resolved.customer_auth_enabled {
            return Err(AppError::ModuleDisabled(format!(
                "Module '{FEATURE_CUSTOMER_AUTH}' is disabled for this tenant"
            ))
            .into());
        }

        Ok(resolved)
    }

    pub(crate) async fn load_effective_config(
        &self,
        tenant_id: Uuid,
    ) -> Result<CustomerAuthConfig, CustomerAuthError> {
        Ok(self
            .repo
            .get_config(tenant_id)
            .await?
            .unwrap_or_else(|| CustomerAuthConfig::default_for_tenant(tenant_id)))
    }

    pub(crate) fn check_rate_limit(
        &self,
        meta: &ClientMeta,
        rate_key: &str,
    ) -> Result<(), CustomerAuthError> {
        let ip = meta.ip_address.as_deref().unwrap_or("unknown");
        match self.rate_limiter.check(ip, rate_key) {
            RateLimitDecision::Allowed => Ok(()),
            RateLimitDecision::Limited { retry_after_secs } => {
                Err(CustomerAuthError::RateLimited { retry_after_secs })
            }
        }
    }

    pub(crate) fn record_rate_limit_failure(&self, meta: &ClientMeta, rate_key: &str) {
        let ip = meta.ip_address.as_deref().unwrap_or("unknown");
        self.rate_limiter.record_failure(ip, rate_key);
    }

    pub(crate) fn record_rate_limit_success(&self, rate_key: &str) {
        self.rate_limiter.record_success(rate_key);
    }

    pub(crate) async fn issue_session_tokens(
        &self,
        tenant_id: Uuid,
        tenant_features: &serde_json::Value,
        cfg: &CustomerAuthConfig,
        account: CustomerAccount,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let mut features: Vec<String> = resolve_enabled_features_from_json(tenant_features)
            .into_iter()
            .collect();
        features.sort();

        let ttl_secs = u64::try_from(cfg.access_token_ttl_seconds.clamp(60, 86_400)).unwrap_or(900);
        let (access_token, expires_in) =
            self.token_issuer
                .issue_customer_access_token(&CustomerAccessTokenInput {
                    customer_account_id: account.id,
                    tenant_id,
                    crm_client_id: account.crm_client_id,
                    email: account.email.clone(),
                    full_name: account.full_name.clone(),
                    features,
                    ttl_secs,
                })?;

        let raw_refresh = generate_opaque_token(32);
        let refresh_hash = sha256_hex(&raw_refresh);
        let family_id = Uuid::new_v4();
        let refresh_days = i64::from(cfg.refresh_token_ttl_days.clamp(1, 365));
        let expires_at = Utc::now() + Duration::days(refresh_days);
        let device_info = serde_json::json!({
            "ip_address": meta.ip_address,
            "user_agent": meta.user_agent,
        });

        self.repo
            .insert_refresh_token(
                tenant_id,
                account.id,
                family_id,
                &refresh_hash,
                expires_at,
                device_info,
            )
            .await?;

        self.repo.touch_last_login(tenant_id, account.id).await?;
        let identities = self
            .repo
            .list_identities_for_account(tenant_id, account.id)
            .await?;

        Ok(CustomerAuthTokenResponse {
            access_token,
            refresh_token: raw_refresh,
            token_type: "Bearer".to_string(),
            expires_in,
            customer: CustomerAccountView::from_parts(account, identities),
        })
    }
}

pub(crate) fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) fn generate_opaque_token(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

/// Generates a cryptographically secure, unbiased 6-digit numeric code (`000000`..=`999999`)
/// using `OsRng` uniform range sampling (zero modulo bias). Shared by `LOGIN_OTP` and `VERIFY_EMAIL`.
pub(crate) fn generate_numeric_code_6() -> String {
    let n: u32 = rand::rngs::OsRng.gen_range(0..1_000_000);
    format!("{n:06}")
}

/// Validates that a verification/OTP code consists of exactly 6 ASCII digits (`/^\d{6}$/`).
pub(crate) fn is_valid_numeric_code_6(code: &str) -> bool {
    code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())
}

pub(crate) fn compute_pkce_s256_challenge(code_verifier: &str) -> String {
    let digest = Sha256::digest(code_verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

pub(crate) fn normalize_and_validate_email(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > 255 {
        return Err(AppError::validation(
            "Invalid email address",
            [ValidationErrorDetail::new(
                "email",
                "Email must be between 1 and 255 characters",
            )],
        ));
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return Err(AppError::validation(
            "Invalid email address",
            [ValidationErrorDetail::new(
                "email",
                "Must be a valid email address",
            )],
        ));
    };
    if local.is_empty()
        || domain.is_empty()
        || domain.contains('@')
        || !domain.contains('.')
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(AppError::validation(
            "Invalid email address",
            [ValidationErrorDetail::new(
                "email",
                "Must be a valid email address",
            )],
        ));
    }
    Ok(trimmed)
}

pub(crate) fn validate_password_policy(password: &str) -> Result<(), AppError> {
    let len = password.chars().count();
    if !(8..=128).contains(&len) {
        return Err(AppError::validation(
            "Invalid password",
            [ValidationErrorDetail::new(
                "password",
                "Password must be between 8 and 128 characters",
            )],
        ));
    }
    Ok(())
}
