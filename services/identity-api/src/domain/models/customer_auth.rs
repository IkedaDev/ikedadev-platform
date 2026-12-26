use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use url::Url;
use utoipa::ToSchema;
use uuid::Uuid;

/// Commercial feature flag key for B2C Customer Auth (`features.customer_auth`).
pub const FEATURE_CUSTOMER_AUTH: &str = "customer_auth";

/// Default OAuth state TTL (10 minutes).
pub const OAUTH_STATE_TTL_SECS: i64 = 600;
/// Default OTP code TTL (10 minutes).
pub const OTP_CODE_TTL_SECS: i64 = 600;
/// Default email verification 6-digit code TTL (15 minutes).
pub const EMAIL_VERIFICATION_TTL_SECS: i64 = 15 * 60;
/// Default password reset token TTL (30 minutes).
pub const PASSWORD_RESET_TTL_SECS: i64 = 30 * 60;
/// Default admin-issued account activation / password setup token TTL (24 hours).
pub const ACTIVATION_TOKEN_TTL_SECS: i64 = 24 * 60 * 60;
/// Default max verification attempts per OTP/reset/verify token.
pub const DEFAULT_TOKEN_MAX_ATTEMPTS: i32 = 5;

/// Purpose of a single-use `customer_auth_tokens` record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CustomerAuthTokenPurpose {
    VerifyEmail,
    ResetPassword,
    LoginOtp,
}

impl CustomerAuthTokenPurpose {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::VerifyEmail => "VERIFY_EMAIL",
            Self::ResetPassword => "RESET_PASSWORD",
            Self::LoginOtp => "LOGIN_OTP",
        }
    }
}

/// Per-tenant B2C customer authentication configuration (`customer_auth_configs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CustomerAuthConfig {
    pub tenant_id: Uuid,
    pub allow_self_registration: bool,
    pub password_enabled: bool,
    pub otp_enabled: bool,
    pub require_email_verification: bool,
    pub allowed_redirect_origins: Vec<String>,
    pub access_token_ttl_seconds: i32,
    pub refresh_token_ttl_days: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl CustomerAuthConfig {
    /// Returns default per-tenant configuration when no row exists yet in `customer_auth_configs`.
    #[must_use]
    pub fn default_for_tenant(tenant_id: Uuid) -> Self {
        let now = Utc::now();
        Self {
            tenant_id,
            allow_self_registration: true,
            password_enabled: true,
            otp_enabled: false,
            require_email_verification: false,
            allowed_redirect_origins: Vec::new(),
            access_token_ttl_seconds: 900,
            refresh_token_ttl_days: 30,
            created_at: now,
            updated_at: now,
        }
    }
}

/// Validates and normalizes an allowlisted origin entry (`https://app.example.com` or
/// `http://localhost:4321` when `allow_insecure_http` is enabled).
pub fn normalize_allowed_origin(
    raw_origin: &str,
    allow_insecure_http: bool,
) -> Result<String, AppError> {
    let trimmed = raw_origin.trim();
    let parsed = Url::parse(trimmed).map_err(|_| {
        AppError::validation(
            "Invalid allowed_redirect_origins entry",
            [ValidationErrorDetail::new(
                "allowed_redirect_origins",
                format!("'{trimmed}' is not a valid URL origin"),
            )],
        )
    })?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::validation(
            "Credentials are not allowed in redirect origins",
            [ValidationErrorDetail::new(
                "allowed_redirect_origins",
                "Origin must not contain embedded credentials",
            )],
        ));
    }

    if parsed.fragment().is_some()
        || parsed.query().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
    {
        return Err(AppError::validation(
            "Redirect origins must not include path, query, or fragment",
            [ValidationErrorDetail::new(
                "allowed_redirect_origins",
                format!("'{trimmed}' must be a bare origin (scheme://host[:port])"),
            )],
        ));
    }

    validate_url_scheme_policy(&parsed, allow_insecure_http, "allowed_redirect_origins")?;
    Ok(parsed.origin().ascii_serialization())
}

/// Strictly validates an OAuth `redirect_uri` against the tenant's `allowed_redirect_origins`.
///
/// - Parses via `url::Url::parse`.
/// - Prohibits embedded credentials (`user:pass@`) and fragments (`#...`).
/// - Requires `https://` unless `allow_insecure_http == true` and host is `localhost`/`127.0.0.1`.
/// - Compares exact `origin().ascii_serialization()` (never `starts_with`).
pub fn validate_redirect_uri(
    raw_uri: &str,
    allowed_origins: &[String],
    allow_insecure_http: bool,
) -> Result<String, AppError> {
    let trimmed = raw_uri.trim();
    let parsed = Url::parse(trimmed).map_err(|_| {
        AppError::validation(
            "Invalid redirect_uri",
            [ValidationErrorDetail::new(
                "redirect_uri",
                "Must be a valid absolute URL",
            )],
        )
    })?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::validation(
            "Invalid redirect_uri",
            [ValidationErrorDetail::new(
                "redirect_uri",
                "redirect_uri must not contain embedded credentials",
            )],
        ));
    }

    if parsed.fragment().is_some() {
        return Err(AppError::validation(
            "Invalid redirect_uri",
            [ValidationErrorDetail::new(
                "redirect_uri",
                "redirect_uri must not contain a URL fragment",
            )],
        ));
    }

    validate_url_scheme_policy(&parsed, allow_insecure_http, "redirect_uri")?;

    let target_origin = parsed.origin().ascii_serialization();
    let is_allowed = allowed_origins.iter().any(|entry| {
        Url::parse(entry.trim())
            .ok()
            .is_some_and(|allowed| allowed.origin().ascii_serialization() == target_origin)
    });

    if !is_allowed {
        return Err(AppError::BadRequest(
            "redirect_uri origin is not in the tenant's allowed_redirect_origins".to_string(),
        ));
    }

    Ok(parsed.to_string())
}

fn validate_url_scheme_policy(
    parsed: &Url,
    allow_insecure_http: bool,
    field: &str,
) -> Result<(), AppError> {
    match parsed.scheme() {
        "https" => Ok(()),
        "http" => {
            let is_localhost = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"));
            if allow_insecure_http && is_localhost {
                Ok(())
            } else {
                Err(AppError::validation(
                    "HTTPS is required for redirect URIs",
                    [ValidationErrorDetail::new(
                        field,
                        "Only https:// origins are allowed (http://localhost is permitted only in development)",
                    )],
                ))
            }
        }
        _ => Err(AppError::validation(
            "Unsupported URL scheme",
            [ValidationErrorDetail::new(
                field,
                "Only https:// (or http://localhost in dev) is supported",
            )],
        )),
    }
}

/// Public OAuth provider summary exposed in `GET /v1/customer-auth/{tenant_slug}/public-config`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PublicOAuthProviderInfo {
    pub provider: String,
    pub is_enabled: bool,
}

/// Public B2C authentication discovery payload for a tenant's storefront login UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CustomerAuthPublicConfig {
    pub tenant_slug: String,
    pub tenant_name: String,
    pub allow_self_registration: bool,
    pub password_enabled: bool,
    pub otp_enabled: bool,
    pub require_email_verification: bool,
    pub oauth_providers: Vec<PublicOAuthProviderInfo>,
}

/// Internal DB record for `customer_oauth_providers` (contains encrypted secret envelope).
#[derive(Debug, Clone)]
pub struct CustomerOAuthProviderRecord {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub provider: String,
    pub is_enabled: bool,
    pub client_id: String,
    pub client_secret_encrypted: serde_json::Value,
    pub scopes: Vec<String>,
    pub extra_config: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Safe admin view of a configured OAuth provider (never exposes `client_secret`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CustomerOAuthProviderAdminView {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub provider: String,
    pub is_enabled: bool,
    pub client_id: String,
    pub has_client_secret: bool,
    pub scopes: Vec<String>,
    pub extra_config: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<CustomerOAuthProviderRecord> for CustomerOAuthProviderAdminView {
    fn from(rec: CustomerOAuthProviderRecord) -> Self {
        let has_client_secret = ikeda_core::crypto::AesGcmSecretCipher::is_encrypted_envelope(
            &rec.client_secret_encrypted,
        );
        Self {
            id: rec.id,
            tenant_id: rec.tenant_id,
            provider: rec.provider,
            is_enabled: rec.is_enabled,
            client_id: rec.client_id,
            has_client_secret,
            scopes: rec.scopes,
            extra_config: rec.extra_config,
            created_at: rec.created_at,
            updated_at: rec.updated_at,
        }
    }
}

/// Linked external OAuth identity (`customer_identities`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CustomerIdentity {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub customer_account_id: Uuid,
    pub provider: String,
    pub provider_subject: String,
    pub provider_email: Option<String>,
    pub email_verified: bool,
    pub linked_at: DateTime<Utc>,
}

/// B2C customer account (`customer_accounts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CustomerAccount {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub email: String,
    #[serde(skip_serializing)]
    pub password_hash: Option<String>,
    pub full_name: Option<String>,
    pub avatar_url: Option<String>,
    pub email_verified_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub crm_client_id: Option<Uuid>,
    pub metadata: serde_json::Value,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Customer account with linked OAuth identities (for `/me` and admin views).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CustomerAccountView {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub email: String,
    pub full_name: Option<String>,
    pub avatar_url: Option<String>,
    pub email_verified_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub crm_client_id: Option<Uuid>,
    pub has_password: bool,
    pub metadata: serde_json::Value,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub identities: Vec<CustomerIdentity>,
}

impl CustomerAccountView {
    #[must_use]
    pub fn from_parts(account: CustomerAccount, identities: Vec<CustomerIdentity>) -> Self {
        let has_password = account.password_hash.is_some();
        Self {
            id: account.id,
            tenant_id: account.tenant_id,
            email: account.email,
            full_name: account.full_name,
            avatar_url: account.avatar_url,
            email_verified_at: account.email_verified_at,
            is_active: account.is_active,
            crm_client_id: account.crm_client_id,
            has_password,
            metadata: account.metadata,
            last_login_at: account.last_login_at,
            created_at: account.created_at,
            updated_at: account.updated_at,
            identities,
        }
    }
}

/// Token pair + customer profile returned by B2C authentication flows.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CustomerAuthTokenResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub token_type: String,
    pub expires_in: u64,
    pub customer: CustomerAccountView,
}

/// OAuth authorization start response containing the provider redirect URL.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CustomerOAuthStartResponse {
    pub authorization_url: String,
    pub state: String,
    pub expires_in: u64,
}

/// Delivery payload returned ONLY to authenticated server-to-server BFF callers
/// (`X-Api-Key`) so the tenant BFF can dispatch OTP / reset / verification emails
/// via `notifications-api`. Never exposed to anonymous public callers.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct IssuedCustomerAuthDelivery {
    pub customer_account_id: Uuid,
    pub email: String,
    pub full_name: Option<String>,
    pub code: String,
    pub purpose: CustomerAuthTokenPurpose,
    pub expires_at: DateTime<Utc>,
}

/// Server-to-server response for OTP / password-forgot / email-verification issuance.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CustomerAuthCodeRequestResponse {
    pub issued: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<IssuedCustomerAuthDelivery>,
}

/// Pre-RLS tenant resolution result from `customer_auth_resolve_tenant_by_slug`.
#[derive(Debug, Clone)]
pub struct ResolvedCustomerTenant {
    pub tenant_id: Uuid,
    pub tenant_slug: String,
    pub tenant_name: String,
    pub tenant_features: serde_json::Value,
    pub customer_auth_enabled: bool,
}

/// Pre-RLS refresh token resolution result from `customer_auth_resolve_refresh_token`.
#[derive(Debug, Clone)]
pub struct ResolvedCustomerRefreshTenant {
    pub tenant_id: Uuid,
    pub tenant_features: serde_json::Value,
}

/// Pre-RLS OAuth state resolution result from `customer_auth_resolve_oauth_state`.
#[derive(Debug, Clone)]
pub struct ResolvedCustomerOAuthStateTenant {
    pub tenant_id: Uuid,
    pub provider: String,
    pub tenant_features: serde_json::Value,
}

/// Consumed single-use OAuth state record returned atomically on callback exchange.
#[derive(Debug, Clone)]
pub struct ConsumedCustomerOAuthState {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub provider: String,
    pub pkce_verifier_encrypted: serde_json::Value,
    pub nonce: String,
    pub redirect_uri: String,
}

/// Stored refresh token record (`customer_refresh_tokens`).
#[derive(Debug, Clone)]
pub struct CustomerRefreshTokenRecord {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub customer_account_id: Uuid,
    pub token_family_id: Uuid,
    pub expires_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

/// Outcome of atomic single-use token verification (`LOGIN_OTP`, `RESET_PASSWORD`, `VERIFY_EMAIL`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerifyCustomerAuthTokenOutcome {
    /// Code matched an active, non-expired token with attempts remaining and was consumed atomically.
    Consumed { customer_account_id: Uuid },
    /// Code did not match or token was expired/exhausted/missing.
    InvalidOrExpired,
    /// Token exceeded `max_attempts` and has been locked/invalidated.
    AttemptsExhausted,
}

/// Outcome of atomic customer refresh token rotation.
#[derive(Debug, Clone)]
pub enum RotateCustomerRefreshOutcome {
    Rotated {
        customer_account_id: Uuid,
        token_family_id: Uuid,
    },
    ReuseDetected {
        token_family_id: Uuid,
    },
    InvalidOrExpired,
}
