use crate::domain::models::{
    AuthError, AuthTokenResponse, AuthUserInfo, ClientMeta, LoginOutcome,
    PasswordResetRequestResponse,
};
use crate::domain::repositories::TenantRepository;
use crate::domain::services::IdentityProviderPort;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Request payload for `POST /v1/auth/login`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LoginCommand {
    /// User email address.
    pub email: String,
    /// User plaintext password.
    pub password: String,
    /// Optional tenant slug to disambiguate accounts existing in multiple tenants.
    #[serde(default)]
    pub tenant_slug: Option<String>,
}

/// Request payload for `POST /v1/auth/refresh`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RefreshCommand {
    /// Opaque refresh token previously issued by `/v1/auth/login` or `/v1/auth/refresh`.
    pub refresh_token: String,
}

/// Request payload for `POST /v1/auth/logout`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LogoutCommand {
    /// Opaque refresh token to revoke.
    pub refresh_token: String,
}

/// Request payload for `POST /v1/auth/change-password`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ChangePasswordCommand {
    /// User's current password.
    pub current_password: String,
    /// Desired new password (8..=128 characters).
    pub new_password: String,
    /// Optional current refresh token to keep active while revoking all other sessions.
    #[serde(default)]
    pub current_refresh_token: Option<String>,
}

/// Use case: authenticates a user and issues an RS256 access token + opaque refresh token.
pub struct LoginUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl LoginUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(
        &self,
        cmd: LoginCommand,
        meta: &ClientMeta,
    ) -> Result<LoginOutcome, AuthError> {
        self.idp
            .authenticate(&cmd.email, &cmd.password, cmd.tenant_slug.as_deref(), meta)
            .await
    }
}

/// Use case: rotates a refresh token with reuse/theft detection.
pub struct RefreshTokenUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl RefreshTokenUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(
        &self,
        cmd: RefreshCommand,
        meta: &ClientMeta,
    ) -> Result<AuthTokenResponse, AuthError> {
        self.idp.refresh(&cmd.refresh_token, meta).await
    }
}

/// Use case: revokes a refresh token on logout.
pub struct LogoutUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl LogoutUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(&self, cmd: LogoutCommand) -> Result<(), AppError> {
        self.idp.logout(&cmd.refresh_token).await
    }
}

/// Use case: updates the authenticated user's password and revokes other active refresh tokens.
pub struct ChangePasswordUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl ChangePasswordUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        cmd: ChangePasswordCommand,
    ) -> Result<(), AppError> {
        self.idp
            .change_password(
                tenant_id,
                user_id,
                &cmd.current_password,
                &cmd.new_password,
                cmd.current_refresh_token.as_deref(),
            )
            .await
    }
}

/// Request payload for `POST /v1/auth/switch-tenant` (`platform:admin` only).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SwitchTenantCommand {
    /// Active target tenant UUID to operate in.
    pub target_tenant_id: Uuid,
}

/// Response payload for `POST /v1/auth/switch-tenant`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SwitchTenantTokenResponse {
    /// Short-lived RS256 access token scoped to `tenant_id` with `platform:admin` role.
    pub access_token: String,
    /// Token type (`"Bearer"`).
    pub token_type: String,
    /// Access token lifetime in seconds.
    pub expires_in: u64,
    /// Target tenant UUID.
    pub tenant_id: Uuid,
    /// Target tenant slug.
    pub tenant_slug: String,
    /// Target tenant display name.
    pub tenant_name: String,
}

/// Use case: issues an RS256 access token scoped to an active target tenant for a `platform:admin`.
pub struct SwitchTenantUseCase {
    idp: Arc<dyn IdentityProviderPort>,
    tenant_repo: Arc<dyn TenantRepository>,
}

impl SwitchTenantUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>, tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { idp, tenant_repo }
    }

    pub async fn execute(
        &self,
        actor_user_id: Uuid,
        cmd: SwitchTenantCommand,
    ) -> Result<SwitchTenantTokenResponse, AppError> {
        let tenant = self
            .tenant_repo
            .find_by_id(cmd.target_tenant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound(format!("Tenant '{}' not found", cmd.target_tenant_id))
            })?;

        if !tenant.status.eq_ignore_ascii_case("ACTIVE") || tenant.deleted_at.is_some() {
            return Err(AppError::Forbidden(format!(
                "Cannot operate in tenant '{}' because it is not ACTIVE",
                tenant.slug
            )));
        }

        let features = tenant.enabled_feature_keys();

        let user_info = AuthUserInfo {
            id: actor_user_id,
            tenant_id: tenant.id,
            tenant_status: tenant.status.clone(),
            suspension_reasons: Vec::new(),
            email: String::new(),
            full_name: String::new(),
            roles: vec!["platform:admin".to_string()],
            features,
            must_change_password: false,
        };

        let (access_token, expires_in) = self.idp.issue_switched_tenant_token(&user_info)?;

        Ok(SwitchTenantTokenResponse {
            access_token,
            token_type: "Bearer".to_string(),
            expires_in,
            tenant_id: tenant.id,
            tenant_slug: tenant.slug,
            tenant_name: tenant.name,
        })
    }
}

/// Request payload for `POST /v1/auth/password-reset/request` (`platform:admin` server-to-server only).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RequestPasswordResetCommand {
    /// Target user email address.
    pub email: String,
    /// Optional tenant slug to restrict token generation to a single active organization.
    #[serde(default)]
    pub tenant_slug: Option<String>,
}

/// Request payload for `POST /v1/auth/reset-password` (public, rate-limited).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ResetPasswordCommand {
    /// Single-use opaque password reset token delivered via email.
    pub token: String,
    /// Desired new password (8..=128 characters).
    pub new_password: String,
}

/// Use case: issues single-use password reset token(s) for active matching account(s).
pub struct RequestPasswordResetUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl RequestPasswordResetUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(
        &self,
        cmd: RequestPasswordResetCommand,
        meta: &ClientMeta,
    ) -> Result<PasswordResetRequestResponse, AuthError> {
        self.idp
            .request_password_reset(&cmd.email, cmd.tenant_slug.as_deref(), meta)
            .await
    }
}

/// Use case: validates a single-use password reset token, updates the password, and revokes sessions.
pub struct ResetPasswordUseCase {
    idp: Arc<dyn IdentityProviderPort>,
}

impl ResetPasswordUseCase {
    #[must_use]
    pub fn new(idp: Arc<dyn IdentityProviderPort>) -> Self {
        Self { idp }
    }

    pub async fn execute(
        &self,
        cmd: ResetPasswordCommand,
        meta: &ClientMeta,
    ) -> Result<(), AuthError> {
        self.idp
            .reset_password(&cmd.token, &cmd.new_password, meta)
            .await
    }
}
