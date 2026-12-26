//! # IkedaDev Billing API
//!
//! Multi-tenant, multi-currency, multi-gateway billing microservice covering
//! one-off checkouts/invoices, tenant customer subscriptions, and SaaS platform
//! subscriptions with strict PostgreSQL Row-Level Security (RLS).

pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use application::use_cases::payment_use_cases::OutboundWebhookConfig;
use axum::Router;
use domain::ports::PaymentGatewayRegistry;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::AppError;
use ikeda_core::{RouterOptions, SharedAuth};
use infrastructure::{
    ManualGatewayAdapter, MercadoPagoGateway, SqlxGatewayConfigRepository,
    SqlxIdempotencyRepository, SqlxInvoiceRepository, SqlxPaymentRepository, SqlxPlanRepository,
    SqlxPlatformBillingWebhookRepository, SqlxPlatformSubscriptionRepository,
    SqlxSubscriptionRepository, SqlxWebhookEventRepository,
};
use sqlx::PgPool;
use std::sync::Arc;

pub use presentation::routes::{build_router, create_router};

/// Embedded SQLx migrations for `billing-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

#[cfg(feature = "dev-auth")]
const DEV_FALLBACK_ENCRYPTION_KEY: &str = "ikeda-dev-billing-encryption-key-change-in-prod";

/// Runtime configuration for `billing-api` (usable standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub encryption_key: Option<String>,
    pub mercadopago_api_base_url: Option<String>,
    pub public_webhook_base_url: Option<String>,
    pub outbound_webhook_url: Option<String>,
    pub outbound_webhook_secret: Option<String>,
    pub allow_insecure_http_urls: bool,
    pub platform_collector_tenant_id: Option<uuid::Uuid>,
    pub qstash_token: Option<String>,
    pub qstash_base_url: String,
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/billing_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let encryption_key = std::env::var("BILLING_ENCRYPTION_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let mercadopago_api_base_url = std::env::var("MERCADOPAGO_API_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let public_webhook_base_url = std::env::var("BILLING_PUBLIC_WEBHOOK_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let outbound_webhook_url = std::env::var("BILLING_OUTBOUND_WEBHOOK_URL")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let outbound_webhook_secret = std::env::var("BILLING_OUTBOUND_WEBHOOK_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let allow_insecure_http_urls =
            std::env::var("ALLOW_INSECURE_HTTP_URLS")
                .ok()
                .is_some_and(|v| {
                    matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
                });
        let platform_collector_tenant_id = std::env::var("PLATFORM_COLLECTOR_TENANT_ID")
            .ok()
            .and_then(|v| uuid::Uuid::parse_str(v.trim()).ok());
        let qstash_token = std::env::var("QSTASH_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let qstash_base_url = std::env::var("QSTASH_BASE_URL")
            .or_else(|_| std::env::var("QSTASH_URL"))
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.ends_with("/v2/publish") {
                    s
                } else {
                    format!("{s}/v2/publish")
                }
            })
            .unwrap_or_else(|| "https://qstash.upstash.io/v2/publish".to_string());

        Self {
            database_url,
            db_max_connections,
            encryption_key,
            mercadopago_api_base_url,
            public_webhook_base_url,
            outbound_webhook_url,
            outbound_webhook_secret,
            allow_insecure_http_urls,
            platform_collector_tenant_id,
            qstash_token,
            qstash_base_url,
        }
    }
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
            "BILLING_ENCRYPTION_KEY is not set; using dev-auth fallback key (disabled in production builds)"
        );
        return Ok(DEV_FALLBACK_ENCRYPTION_KEY);
    }

    #[cfg(not(feature = "dev-auth"))]
    {
        Err(AppError::InternalServerError(
            "BILLING_ENCRYPTION_KEY is mandatory and must be configured (min 16 characters)"
                .to_string(),
        ))
    }
}

/// Constructed `billing-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

/// Builds the `billing-api` router from an existing `PgPool`, config, and shared auth validators.
pub fn build_with_pool(
    pool: PgPool,
    cfg: &Config,
    auth: SharedAuth,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let effective_key = resolve_encryption_key(cfg)?;
    let cipher = Arc::new(AesGcmSecretCipher::from_passphrase(
        effective_key,
        "BILLING_ENCRYPTION_KEY",
    )?);

    let mut gateways = PaymentGatewayRegistry::new();
    gateways.register(Arc::new(MercadoPagoGateway::new(
        cfg.mercadopago_api_base_url.clone(),
    )?));
    gateways.register(Arc::new(ManualGatewayAdapter::new()));

    let mut state = presentation::AppState::new(
        Arc::new(SqlxGatewayConfigRepository::new(pool.clone())),
        Arc::new(SqlxPlanRepository::new(pool.clone())),
        Arc::new(SqlxSubscriptionRepository::new(pool.clone())),
        Arc::new(SqlxPlatformSubscriptionRepository::new(pool.clone())),
        Arc::new(SqlxPlatformBillingWebhookRepository::new(pool.clone())),
        Arc::new(SqlxInvoiceRepository::new(pool.clone())),
        Arc::new(SqlxPaymentRepository::new(pool.clone())),
        Arc::new(SqlxWebhookEventRepository::new(pool.clone())),
        Arc::new(SqlxIdempotencyRepository::new(pool.clone())),
        gateways,
        cipher,
        auth.api_key_validator,
        cfg.mercadopago_api_base_url.clone(),
        cfg.public_webhook_base_url.clone(),
        OutboundWebhookConfig {
            url: cfg.outbound_webhook_url.clone(),
            secret: cfg.outbound_webhook_secret.clone(),
            allow_insecure_http: cfg.allow_insecure_http_urls,
            qstash_token: cfg.qstash_token.clone(),
            qstash_base_url: Some(cfg.qstash_base_url.clone()),
        },
        cfg.platform_collector_tenant_id,
    );

    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }

    Ok(Module {
        router: build_router(state, opts),
        pool,
    })
}

/// Connects to PostgreSQL and constructs the `billing-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    build_with_pool(pool, &cfg, auth, opts)
}
