pub mod context;
pub mod extractor;
pub mod jwt;
#[cfg(feature = "sqlx")]
pub mod sqlx_validator;
pub mod validator;

#[cfg(test)]
mod tests;

pub use context::{AuthSource, TenantContext};
pub use extractor::{HEADER_API_KEY, HEADER_SCOPES, HEADER_TENANT_ID, HEADER_USER_ID};
pub use jwt::{
    AuthenticatedUser, JwksConfig, JwksJwtValidator, JwtValidator, DEFAULT_JWKS_CACHE_TTL_SECS,
    DEFAULT_JWKS_REFRESH_COOLDOWN_SECS, DEFAULT_TENANT_CLAIM_NAME,
};
#[cfg(feature = "sqlx")]
pub use sqlx_validator::SqlxApiKeyValidator;
pub use validator::{
    hash_api_key, ApiKeyValidator, AuthenticatedKey, CachedApiKeyValidator,
    DEFAULT_API_KEY_CACHE_TTL_SECS,
};
