use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Request metadata captured for refresh token audit trails and rate limiting.
#[derive(Debug, Clone, Default)]
pub struct ClientMeta {
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
}

/// Candidate account returned by pre-RLS login lookup (internal only; never serialized).
#[derive(Debug, Clone)]
pub struct LoginCandidate {
    pub user_id: Uuid,
    pub tenant_id: Uuid,
    pub tenant_slug: String,
    pub tenant_name: String,
    pub email: String,
    pub full_name: String,
    pub roles: Vec<String>,
    pub password_hash: String,
    pub must_change_password: bool,
}

/// Candidate account returned by pre-RLS password reset lookup (internal only; never serialized).
#[derive(Debug, Clone)]
pub struct PasswordResetCandidate {
    pub user_id: Uuid,
    pub tenant_id: Uuid,
    pub tenant_slug: String,
    pub tenant_name: String,
    pub email: String,
    pub full_name: String,
}

/// Single issued password reset token returned ONLY to a trusted `platform:admin` server caller
/// (such as `portal/bff`) so it can dispatch the reset email via `notifications-api`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct IssuedPasswordResetToken {
    pub tenant_id: Uuid,
    pub tenant_slug: String,
    pub tenant_name: String,
    pub email: String,
    pub full_name: String,
    pub reset_token: String,
    pub expires_in_secs: u64,
}

/// Server-to-server response for `POST /v1/auth/password-reset/request` (`platform:admin` only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PasswordResetRequestResponse {
    /// Zero, one, or multiple issued reset tokens (one per active matching tenant account).
    pub tokens: Vec<IssuedPasswordResetToken>,
}

/// Public tenant choice returned when an email+password matches multiple active tenants.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantSelectionOption {
    pub slug: String,
    pub name: String,
}

fn default_active_tenant_status() -> String {
    "ACTIVE".to_string()
}

/// Public user summary returned alongside issued auth tokens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AuthUserInfo {
    pub id: Uuid,
    pub tenant_id: Uuid,
    /// Current lifecycle status of the user's tenant (`"ACTIVE"` or `"SUSPENDED"`).
    #[serde(default = "default_active_tenant_status")]
    pub tenant_status: String,
    /// Active independent suspension reason codes for the user's tenant (e.g. `["BILLING"]`, `["ADMIN"]`).
    #[serde(default)]
    pub suspension_reasons: Vec<String>,
    pub email: String,
    pub full_name: String,
    pub roles: Vec<String>,
    /// Active commercial feature keys for the user's tenant (embedded in JWT `features` claim).
    #[serde(default)]
    pub features: Vec<String>,
    pub must_change_password: bool,
}

/// Token pair and user metadata returned by login and refresh endpoints.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AuthTokenResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub token_type: String,
    pub expires_in: u64,
    pub refresh_expires_in: u64,
    pub user: AuthUserInfo,
}

/// Result of a login attempt, including multi-tenant disambiguation after password verification.
#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)]
pub enum LoginOutcome {
    Authenticated(AuthTokenResponse),
    TenantSelectionRequired(Vec<TenantSelectionOption>),
}

/// Stored refresh token record (RLS-scoped to `tenant_id`).
#[derive(Debug, Clone)]
pub struct RefreshTokenRecord {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub user_id: Uuid,
    pub family_id: Uuid,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub replaced_by_id: Option<Uuid>,
    pub user_agent: Option<String>,
    pub ip_address: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Outcome of a rate-limit check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateLimitDecision {
    Allowed,
    Limited { retry_after_secs: u64 },
}

/// Domain error specifically for authentication flows that require custom HTTP responses
/// (e.g. `409 TENANT_SELECTION_REQUIRED` or `429 Too Many Requests` with `Retry-After`).
#[derive(Debug)]
pub enum AuthError {
    InvalidCredentials,
    RateLimited { retry_after_secs: u64 },
    TenantSelectionRequired(Vec<TenantSelectionOption>),
    App(ikeda_core::error::AppError),
}

impl From<ikeda_core::error::AppError> for AuthError {
    fn from(err: ikeda_core::error::AppError) -> Self {
        Self::App(err)
    }
}
