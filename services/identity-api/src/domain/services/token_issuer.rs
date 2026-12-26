use crate::domain::models::AuthUserInfo;
use ikeda_core::error::AppError;
use jsonwebtoken::jwk::JwkSet;
use uuid::Uuid;

/// Input claims for issuing a B2C end-customer RS256 access token (`actor_type = "customer"`).
#[derive(Debug, Clone)]
pub struct CustomerAccessTokenInput {
    pub customer_account_id: Uuid,
    pub tenant_id: Uuid,
    pub crm_client_id: Option<Uuid>,
    pub email: String,
    pub full_name: Option<String>,
    pub features: Vec<String>,
    pub ttl_secs: u64,
}

/// Port for issuing signed RS256 access tokens and exposing the public JWKS document.
pub trait TokenIssuerPort: Send + Sync {
    /// Signs a short-lived RS256 JWT access token for an authenticated B2B tenant user.
    fn issue_access_token(&self, user: &AuthUserInfo) -> Result<(String, u64), AppError>;

    /// Signs a short-lived RS256 JWT access token for an authenticated B2C customer
    /// (`actor_type: "customer"`, `roles: ["customer:self"]`).
    fn issue_customer_access_token(
        &self,
        customer: &CustomerAccessTokenInput,
    ) -> Result<(String, u64), AppError>;

    /// Returns the public JWKS document (`/.well-known/jwks.json`) containing active and optional previous keys.
    fn jwk_set(&self) -> JwkSet;

    /// Returns the configured refresh token TTL in seconds.
    fn refresh_token_ttl_secs(&self) -> u64;
}
