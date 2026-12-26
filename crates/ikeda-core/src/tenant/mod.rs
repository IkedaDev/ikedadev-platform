pub mod context;
pub mod customer;
pub mod extractor;
pub mod jwt;
pub mod middleware;
#[cfg(feature = "sqlx")]
pub mod sqlx_validator;
pub mod validator;

#[cfg(test)]
mod tests;

pub use context::{resolve_enabled_features_from_json, ActorType, AuthSource, TenantContext};
pub use customer::CustomerContext;
pub use extractor::{HEADER_API_KEY, HEADER_SCOPES, HEADER_TENANT_ID, HEADER_USER_ID};
pub use jwt::{
    AuthenticatedUser, JwksConfig, JwksJwtValidator, JwtValidator, DEFAULT_JWKS_CACHE_TTL_SECS,
    DEFAULT_JWKS_REFRESH_COOLDOWN_SECS, DEFAULT_TENANT_CLAIM_NAME,
};
pub use middleware::{
    enforce_feature_middleware, require_any_feature_layer, require_feature_layer,
    FeatureGuardState, FeatureRequirement,
};
#[cfg(feature = "sqlx")]
pub use sqlx_validator::SqlxApiKeyValidator;
pub use validator::{
    hash_api_key, ApiKeyValidator, AuthenticatedKey, CachedApiKeyValidator,
    DEFAULT_API_KEY_CACHE_TTL_SECS,
};
