pub mod database;
pub mod native_auth;
pub mod oauth;
pub mod repositories;

pub use database::{begin_tenant_tx, create_pool, DatabaseConfig};
pub use native_auth::{
    Argon2PasswordHasher, InMemoryAuthRateLimiter, JwtIssuerConfig, KeyRingConfig,
    NativeIdentityProvider, RateLimiterConfig, Rs256TokenIssuer, RsaKeyRing,
    DEFAULT_ACCESS_TOKEN_TTL_SECS, DEFAULT_JWT_ISSUER, DEFAULT_REFRESH_TOKEN_TTL_SECS,
};
pub use oauth::{
    build_default_oauth_registry, FacebookOAuthAdapter, FacebookOAuthEndpoints, GoogleOAuthAdapter,
    GoogleOAuthEndpoints,
};
pub use repositories::{
    SqlxApiKeyRepository, SqlxCredentialRepository, SqlxCustomerAuthRepository,
    SqlxPasswordResetTokenRepository, SqlxRefreshTokenRepository, SqlxTenantDeploymentRepository,
    SqlxTenantRepository, SqlxTenantUserRepository, SqlxTenantWebhookRepository,
};
