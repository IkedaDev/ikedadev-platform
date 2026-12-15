use crate::domain::models::{
    AuthError, AuthTokenResponse, AuthUserInfo, ClientMeta, LoginOutcome,
    PasswordResetRequestResponse,
};
use async_trait::async_trait;
use ikeda_core::error::AppError;
use jsonwebtoken::jwk::JwkSet;
use uuid::Uuid;

/// Input payload for provisioning a user's credentials in the Identity Provider.
#[derive(Debug, Clone)]
pub struct CreateIdpUserInput {
    pub tenant_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub full_name: String,
    /// Optional initial password; when `None`, the provider generates a strong temporary password.
    pub initial_password: Option<String>,
    pub roles: Vec<String>,
    /// Whether the user should be required to change password on first login.
    pub must_change_password: Option<bool>,
}

/// Result returned after provisioning credentials in the Identity Provider.
#[derive(Debug, Clone)]
pub struct ProvisionedIdpUser {
    pub user_id: Uuid,
    /// Stored password hash (Argon2id PHC string) for native providers, or `None` for external IdPs.
    pub password_hash: Option<String>,
    /// One-time generated plaintext password if none was supplied.
    pub generated_password: Option<String>,
    /// Resolved `must_change_password` flag.
    pub must_change_password: bool,
}

/// Decoupled domain port for Identity Provider operations.
///
/// Implemented by `NativeIdentityProvider` (Argon2id + RS256 JWKS + Refresh Token Rotation),
/// while keeping the boundary clean so an external OIDC/SAML IdP can be plugged in later.
#[async_trait]
pub trait IdentityProviderPort: Send + Sync {
    /// Prepares/provisions user credentials for a newly created tenant user.
    async fn create_user(&self, input: CreateIdpUserInput) -> Result<ProvisionedIdpUser, AppError>;

    /// Disables a user account and revokes all active sessions/refresh tokens.
    async fn disable_user(&self, tenant_id: Uuid, user_id: Uuid) -> Result<(), AppError>;

    /// Authenticates a user by email + password (and optional `tenant_slug`) and issues a token pair.
    async fn authenticate(
        &self,
        email: &str,
        password: &str,
        tenant_slug: Option<&str>,
        meta: &ClientMeta,
    ) -> Result<LoginOutcome, AuthError>;

    /// Rotates a refresh token and returns a fresh access + refresh token pair.
    async fn refresh(
        &self,
        refresh_token: &str,
        meta: &ClientMeta,
    ) -> Result<AuthTokenResponse, AuthError>;

    /// Revokes the provided refresh token.
    async fn logout(&self, refresh_token: &str) -> Result<(), AppError>;

    /// Verifies `current_password`, updates to `new_password`, and revokes other active sessions
    /// (preserving `except_refresh_token` if supplied).
    async fn change_password(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        current_password: &str,
        new_password: &str,
        except_refresh_token: Option<&str>,
    ) -> Result<(), AppError>;

    /// Returns the public JWKS set for verifying issued RS256 access tokens.
    fn jwks(&self) -> JwkSet;

    /// Issues a short-lived RS256 access token scoped to another active tenant for a `platform:admin`.
    fn issue_switched_tenant_token(
        &self,
        _user_info: &AuthUserInfo,
    ) -> Result<(String, u64), AppError> {
        Err(AppError::InternalServerError(
            "Tenant switching is not supported by this identity provider".to_string(),
        ))
    }

    /// Generates single-use password reset token(s) for active account(s) matching `email`
    /// (and optional `tenant_slug`). Only called by trusted `platform:admin` server callers.
    async fn request_password_reset(
        &self,
        _email: &str,
        _tenant_slug: Option<&str>,
        _meta: &ClientMeta,
    ) -> Result<PasswordResetRequestResponse, AuthError> {
        Err(AuthError::App(AppError::InternalServerError(
            "Password reset is not supported by this identity provider".to_string(),
        )))
    }

    /// Consumes a single-use password reset token, updates the user's password with Argon2id,
    /// and revokes all active refresh tokens.
    async fn reset_password(
        &self,
        _token: &str,
        _new_password: &str,
        _meta: &ClientMeta,
    ) -> Result<(), AuthError> {
        Err(AuthError::App(AppError::InternalServerError(
            "Password reset is not supported by this identity provider".to_string(),
        )))
    }
}
