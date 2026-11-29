use crate::domain::models::AuthUserInfo;
use ikeda_core::error::AppError;
use jsonwebtoken::jwk::JwkSet;

/// Port for issuing signed RS256 access tokens and exposing the public JWKS document.
pub trait TokenIssuerPort: Send + Sync {
    /// Signs a short-lived RS256 JWT access token for the authenticated user.
    fn issue_access_token(&self, user: &AuthUserInfo) -> Result<(String, u64), AppError>;

    /// Returns the public JWKS document (`/.well-known/jwks.json`) containing active and optional previous keys.
    fn jwk_set(&self) -> JwkSet;

    /// Returns the configured refresh token TTL in seconds.
    fn refresh_token_ttl_secs(&self) -> u64;
}
