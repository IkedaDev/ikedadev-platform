pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use application::use_cases::CustomerAuthService;
use axum::Router;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{
    ApiKeyValidator, CachedApiKeyValidator, JwksConfig, JwksJwtValidator, JwtValidator,
    SqlxApiKeyValidator,
};
use ikeda_core::webhooks::{
    build_webhook_callback_url, InMemoryWebhookScheduler, QStashWebhookScheduler,
    QStashWebhookSchedulerConfig, WebhookDelayScheduler,
};
use ikeda_core::{RouterOptions, SharedAuth};
use infrastructure::{
    build_default_oauth_registry, Argon2PasswordHasher, DatabaseConfig, FacebookOAuthEndpoints,
    GoogleOAuthEndpoints, InMemoryAuthRateLimiter, JwtIssuerConfig, KeyRingConfig,
    NativeIdentityProvider, Rs256TokenIssuer, RsaKeyRing, SqlxApiKeyRepository,
    SqlxCredentialRepository, SqlxCustomerAuthRepository, SqlxPasswordResetTokenRepository,
    SqlxRefreshTokenRepository, SqlxTenantDeploymentRepository, SqlxTenantRepository,
    SqlxTenantUserRepository, SqlxTenantWebhookRepository,
};
use sqlx::PgPool;
use std::sync::Arc;

pub use presentation::{build_router, create_router, AppState};

/// Embedded SQLx migrations for `identity-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

#[cfg(feature = "dev-auth")]
const DEV_FALLBACK_ENCRYPTION_KEY: &str = "ikeda-dev-identity-encryption-key-change-in-prod";

/// Runtime configuration for `identity-api` (usable both standalone and in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub encryption_key: Option<String>,
    pub allow_insecure_http_urls: bool,
    pub google_oauth: GoogleOAuthEndpoints,
    pub facebook_oauth: FacebookOAuthEndpoints,
    pub key_ring: KeyRingConfig,
    pub jwt_issuer: JwtIssuerConfig,
    pub trust_forwarded_for: bool,
    pub qstash_token: Option<String>,
    pub qstash_current_signing_key: Option<String>,
    pub qstash_next_signing_key: Option<String>,
    pub qstash_base_url: String,
    pub public_base_url: Option<String>,
}

impl Config {
    /// Loads `identity-api` configuration from environment variables.
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/identity_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let trust_forwarded_for = std::env::var("AUTH_TRUST_FORWARDED_FOR")
            .ok()
            .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
        let encryption_key = std::env::var("IDENTITY_ENCRYPTION_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let is_production = std::env::var("APP_ENV").ok().is_some_and(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "production" | "prod"
            )
        });
        let allow_insecure_http_urls = !is_production
            && std::env::var("ALLOW_INSECURE_HTTP_URLS")
                .ok()
                .is_some_and(|v| {
                    matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
                });

        Self {
            database_url,
            db_max_connections,
            encryption_key,
            allow_insecure_http_urls,
            google_oauth: GoogleOAuthEndpoints::from_env(),
            facebook_oauth: FacebookOAuthEndpoints::from_env(),
            key_ring: KeyRingConfig::from_env(),
            jwt_issuer: JwtIssuerConfig::from_env(),
            trust_forwarded_for,
            qstash_token: std::env::var("QSTASH_TOKEN")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            qstash_current_signing_key: std::env::var("QSTASH_CURRENT_SIGNING_KEY")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            qstash_next_signing_key: std::env::var("QSTASH_NEXT_SIGNING_KEY")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            qstash_base_url: std::env::var("QSTASH_BASE_URL")
                .unwrap_or_else(|_| "https://qstash.upstash.io/v2/publish".to_string()),
            public_base_url: std::env::var("PUBLIC_BASE_URL")
                .ok()
                .filter(|s| !s.trim().is_empty()),
        }
    }
}

/// Constructed `identity-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Arc<dyn JwtValidator>,
}

fn resolve_encryption_key(cfg: &Config) -> Result<&str, AppError> {
    if let Some(key) = cfg
        .encryption_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(key);
    }

    #[cfg(feature = "dev-auth")]
    {
        tracing::warn!(
            "IDENTITY_ENCRYPTION_KEY is not set; using dev-auth fallback key (disabled in production builds)"
        );
        return Ok(DEV_FALLBACK_ENCRYPTION_KEY);
    }

    #[cfg(not(feature = "dev-auth"))]
    {
        Err(AppError::InternalServerError(
            "IDENTITY_ENCRYPTION_KEY is mandatory and must be configured (min 16 characters)"
                .to_string(),
        ))
    }
}

/// Builds the `identity-api` module using an existing `PgPool` (useful for tests or monolith).
pub fn build_with_pool(
    pool: PgPool,
    cfg: &Config,
    auth: Option<SharedAuth>,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let tenant_repo = Arc::new(SqlxTenantRepository::new(pool.clone()));
    let user_repo = Arc::new(SqlxTenantUserRepository::new(pool.clone()));
    let api_key_repo = Arc::new(SqlxApiKeyRepository::new(pool.clone()));
    let cred_repo = Arc::new(SqlxCredentialRepository::new(pool.clone()));
    let refresh_repo = Arc::new(SqlxRefreshTokenRepository::new(pool.clone()));
    let password_reset_repo = Arc::new(SqlxPasswordResetTokenRepository::new(pool.clone()));
    let webhook_repo = Arc::new(SqlxTenantWebhookRepository::new(pool.clone()));
    let deployment_repo = Arc::new(SqlxTenantDeploymentRepository::new(pool.clone()));

    let webhook_scheduler: Arc<dyn WebhookDelayScheduler> = match (
        cfg.qstash_token.clone(),
        cfg.qstash_current_signing_key.clone(),
        cfg.public_base_url.clone(),
    ) {
        (Some(token), Some(current_signing_key), Some(public_base_url)) => {
            let callback_url = build_webhook_callback_url(
                &public_base_url,
                &opts.mount_prefix,
                "/v1/internal/qstash/flush-webhooks",
            );
            tracing::info!(%callback_url, "Upstash QStash WebhookDelayScheduler enabled for identity-api.");
            let webhook_qstash_http = reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .map_err(|e| {
                    AppError::InternalServerError(format!(
                        "QStash webhook HTTP client init failed: {e}"
                    ))
                })?;
            Arc::new(QStashWebhookScheduler::new(
                webhook_qstash_http,
                QStashWebhookSchedulerConfig {
                    base_url: cfg.qstash_base_url.clone(),
                    token,
                    current_signing_key,
                    next_signing_key: cfg.qstash_next_signing_key.clone(),
                    callback_url,
                },
            ))
        }
        _ => {
            let repo_for_timer: Arc<dyn domain::repositories::TenantWebhookRepository> =
                webhook_repo.clone();
            Arc::new(InMemoryWebhookScheduler::new(
                Arc::new(move |payload| {
                    let repo = repo_for_timer.clone();
                    Box::pin(async move {
                        if let Err(err) =
                            application::use_cases::tenant_webhook_use_cases::execute_scheduled_flush(
                                repo.as_ref(),
                                payload,
                            )
                            .await
                        {
                            tracing::warn!(
                                error = %err,
                                "InMemoryWebhookScheduler tenant lifecycle flush failed"
                            );
                        }
                    })
                }),
                cfg.qstash_current_signing_key.clone(),
            ))
        }
    };

    let key_ring = RsaKeyRing::from_config(&cfg.key_ring)?;
    let jwk_set = key_ring.jwk_set();
    let token_issuer = Arc::new(Rs256TokenIssuer::new(key_ring, cfg.jwt_issuer.clone()));
    let hasher = Arc::new(Argon2PasswordHasher::new()?);
    let rate_limiter = Arc::new(InMemoryAuthRateLimiter::default());

    let effective_enc_key = resolve_encryption_key(cfg)?;
    let cipher = Arc::new(AesGcmSecretCipher::from_passphrase(
        effective_enc_key,
        "IDENTITY_ENCRYPTION_KEY",
    )?);
    let oauth_registry =
        build_default_oauth_registry(cfg.google_oauth.clone(), cfg.facebook_oauth.clone())?;
    let customer_auth_repo = Arc::new(SqlxCustomerAuthRepository::new(pool.clone()));
    let customer_auth = Arc::new(CustomerAuthService::new(
        customer_auth_repo,
        hasher.clone(),
        token_issuer.clone(),
        rate_limiter.clone(),
        cipher,
        oauth_registry,
        cfg.allow_insecure_http_urls,
    ));

    let idp = Arc::new(
        NativeIdentityProvider::new(
            cred_repo,
            refresh_repo,
            user_repo.clone(),
            tenant_repo.clone(),
            hasher,
            token_issuer,
            rate_limiter,
        )
        .with_password_reset_repo(password_reset_repo),
    );

    let api_key_validator: Arc<dyn ApiKeyValidator> = match auth.as_ref() {
        Some(shared) => shared.api_key_validator.clone(),
        None => Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(
            pool.clone(),
        ))),
    };

    // Build in-process static JWKS validator so identity-api validates its own RS256 tokens
    // without HTTP loopback, and ikeda-monolith can share this exact instance across all modules.
    let mut jwks_cfg = JwksConfig::new("", cfg.jwt_issuer.issuer.clone());
    if let Some(ref aud) = cfg.jwt_issuer.audience {
        jwks_cfg = jwks_cfg.with_audience(aud.clone());
    }
    let local_jwt_validator: Arc<dyn JwtValidator> =
        Arc::new(JwksJwtValidator::with_static_jwks(jwks_cfg, jwk_set)?);

    let jwt_validator = auth
        .and_then(|s| s.jwt_validator)
        .unwrap_or(local_jwt_validator);

    let state = AppState::new(
        tenant_repo,
        user_repo,
        api_key_repo,
        idp,
        api_key_validator.clone(),
    )
    .with_customer_auth(customer_auth)
    .with_webhooks(webhook_repo, webhook_scheduler)
    .with_deployments(deployment_repo)
    .with_jwt_validator(jwt_validator.clone())
    .with_trust_forwarded_for(cfg.trust_forwarded_for);

    let router = build_router(state, opts);

    Ok(Module {
        router,
        pool,
        api_key_validator,
        jwt_validator,
    })
}

/// Connects to PostgreSQL and builds the `identity-api` module.
pub async fn build(
    cfg: Config,
    auth: Option<SharedAuth>,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let db_config = DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    };
    let pool = infrastructure::create_pool(&db_config).await?;
    build_with_pool(pool, &cfg, auth, opts)
}
