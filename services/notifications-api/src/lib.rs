//! # IkedaDev Notifications API
//!
//! 100% domain-agnostic multi-tenant notifications microservice starting with
//! the Email channel behind an interchangeable `EmailProviderPort` (`Resend`,
//! `Postmark`, `Smtp`), AES-256-GCM credential encryption, idempotency, and
//! strict PostgreSQL Row-Level Security (RLS).

pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use application::use_cases::PlatformEnvEmailFallback;
use axum::Router;
use domain::models::{
    build_credentials_hint, EmailProviderPublicSettings, EmailProviderSecrets, EmailProviderType,
    SmtpTlsMode,
};
use domain::ports::EmailProviderRegistry;
use ikeda_core::error::AppError;
use ikeda_core::{RouterOptions, SharedAuth};
use infrastructure::{
    AesGcmSecretCipher, PostmarkEmailProvider, ResendEmailProvider, SmtpEmailProvider,
    SqlxEmailDeliveryRepository, SqlxEmailProviderConfigRepository, SqlxEmailTemplateRepository,
    SqlxIdempotencyRepository,
};
use sqlx::PgPool;
use std::sync::Arc;

pub use presentation::routes::{build_router, create_router};

/// Embedded SQLx migrations for `notifications-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

const DEV_FALLBACK_ENCRYPTION_KEY: &str = "ikeda-dev-notifications-encryption-key-change-in-prod";

/// Runtime configuration for `notifications-api` (standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub app_env: String,
    pub encryption_key: Option<String>,
    pub resend_api_base_url: Option<String>,
    pub postmark_api_base_url: Option<String>,
    pub allow_insecure_smtp: bool,
    pub platform_fallback: Option<PlatformEnvEmailFallback>,
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_bool_env(name: &str) -> bool {
    env_non_empty(name)
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

fn load_platform_env_fallback() -> Option<PlatformEnvEmailFallback> {
    let provider_raw = env_non_empty("PLATFORM_EMAIL_PROVIDER")?;
    let provider = EmailProviderType::parse(&provider_raw)?;
    let from_email = env_non_empty("PLATFORM_EMAIL_FROM")?;
    let from_name = env_non_empty("PLATFORM_EMAIL_FROM_NAME");
    let reply_to = env_non_empty("PLATFORM_EMAIL_REPLY_TO");

    match provider {
        EmailProviderType::Resend => {
            let api_key = env_non_empty("RESEND_API_KEY")?;
            let hint = build_credentials_hint(provider, &api_key);
            Some(PlatformEnvEmailFallback {
                provider,
                from_email,
                from_name,
                reply_to,
                config_public: EmailProviderPublicSettings {
                    api_base_url: env_non_empty("RESEND_API_BASE_URL"),
                    ..Default::default()
                },
                secrets: EmailProviderSecrets {
                    api_key: Some(api_key),
                    ..Default::default()
                },
                credentials_hint: Some(hint),
            })
        }
        EmailProviderType::Postmark => {
            let token = env_non_empty("POSTMARK_SERVER_TOKEN")?;
            let hint = build_credentials_hint(provider, &token);
            Some(PlatformEnvEmailFallback {
                provider,
                from_email,
                from_name,
                reply_to,
                config_public: EmailProviderPublicSettings {
                    postmark_message_stream: env_non_empty("POSTMARK_MESSAGE_STREAM")
                        .or_else(|| Some("outbound".to_string())),
                    api_base_url: env_non_empty("POSTMARK_API_BASE_URL"),
                    ..Default::default()
                },
                secrets: EmailProviderSecrets {
                    server_token: Some(token),
                    ..Default::default()
                },
                credentials_hint: Some(hint),
            })
        }
        EmailProviderType::Smtp => {
            let host = env_non_empty("SMTP_HOST")?;
            let tls_mode = match env_non_empty("SMTP_TLS_MODE")
                .as_deref()
                .map(str::to_ascii_uppercase)
                .as_deref()
            {
                Some("TLS") => SmtpTlsMode::Tls,
                Some("NONE") => SmtpTlsMode::None,
                _ => SmtpTlsMode::Starttls,
            };
            let port = env_non_empty("SMTP_PORT")
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(match tls_mode {
                    SmtpTlsMode::Starttls => 587,
                    SmtpTlsMode::Tls => 465,
                    SmtpTlsMode::None => 1025,
                });
            let username = env_non_empty("SMTP_USERNAME");
            let password = env_non_empty("SMTP_PASSWORD");
            let hint = password
                .as_deref()
                .map(|p| build_credentials_hint(provider, p));
            Some(PlatformEnvEmailFallback {
                provider,
                from_email,
                from_name,
                reply_to,
                config_public: EmailProviderPublicSettings {
                    smtp_host: Some(host),
                    smtp_port: Some(port),
                    smtp_tls_mode: Some(tls_mode),
                    smtp_username: username,
                    ..Default::default()
                },
                secrets: EmailProviderSecrets {
                    smtp_password: password,
                    ..Default::default()
                },
                credentials_hint: hint,
            })
        }
    }
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = env_non_empty("DATABASE_URL").unwrap_or_else(|| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/notifications_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let app_env = env_non_empty("APP_ENV").unwrap_or_else(|| "development".to_string());
        let encryption_key = env_non_empty("NOTIFICATIONS_ENCRYPTION_KEY");
        let resend_api_base_url = env_non_empty("RESEND_API_BASE_URL");
        let postmark_api_base_url = env_non_empty("POSTMARK_API_BASE_URL");
        // Strictly false by default; must be explicitly opted in for local dev SMTP relays
        let allow_insecure_smtp = parse_bool_env("ALLOW_INSECURE_SMTP");
        let platform_fallback = load_platform_env_fallback();

        Self {
            database_url,
            db_max_connections,
            app_env,
            encryption_key,
            resend_api_base_url,
            postmark_api_base_url,
            allow_insecure_smtp,
            platform_fallback,
        }
    }
}

/// Constructed `notifications-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

fn is_production_env(app_env: &str) -> bool {
    matches!(
        app_env.trim().to_ascii_lowercase().as_str(),
        "production" | "prod"
    )
}

/// Builds the `notifications-api` router from an existing `PgPool`, config, and shared auth validators.
pub fn build_with_pool(
    pool: PgPool,
    cfg: &Config,
    auth: SharedAuth,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let effective_key = match cfg.encryption_key.as_deref() {
        Some(key) if !key.trim().is_empty() => key,
        _ if is_production_env(&cfg.app_env) => {
            return Err(AppError::InternalServerError(
                "NOTIFICATIONS_ENCRYPTION_KEY is mandatory in production environments".to_string(),
            ));
        }
        _ => {
            tracing::warn!(
                "NOTIFICATIONS_ENCRYPTION_KEY is not set; using development fallback key (forbidden in production)"
            );
            DEV_FALLBACK_ENCRYPTION_KEY
        }
    };

    let cipher = Arc::new(AesGcmSecretCipher::from_passphrase(effective_key)?);

    let mut providers = EmailProviderRegistry::new();
    providers.register(Arc::new(ResendEmailProvider::new(
        cfg.resend_api_base_url.clone(),
    )?));
    providers.register(Arc::new(PostmarkEmailProvider::new(
        cfg.postmark_api_base_url.clone(),
    )?));
    providers.register(Arc::new(SmtpEmailProvider::new(cfg.allow_insecure_smtp)));

    let mut state = presentation::AppState::new(
        Arc::new(SqlxEmailProviderConfigRepository::new(pool.clone())),
        Arc::new(SqlxEmailTemplateRepository::new(pool.clone())),
        Arc::new(SqlxEmailDeliveryRepository::new(pool.clone())),
        Arc::new(SqlxIdempotencyRepository::new(pool.clone())),
        providers,
        cipher,
        auth.api_key_validator,
        cfg.platform_fallback.clone(),
        cfg.allow_insecure_smtp,
    );

    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }

    Ok(Module {
        router: build_router(state, opts),
        pool,
    })
}

/// Connects to PostgreSQL and constructs the `notifications-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    build_with_pool(pool, &cfg, auth, opts)
}
