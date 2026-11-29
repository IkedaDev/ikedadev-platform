use crate::domain::models::{AuthError, AuthTokenResponse, ClientMeta, LoginOutcome};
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
