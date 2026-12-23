pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use application::preview_token::PreviewTokenService;
use axum::Router;
use domain::ports::SchedulerPort;
use ikeda_core::error::AppError;
use ikeda_core::webhooks::{
    build_webhook_callback_url, InMemoryWebhookScheduler, QStashWebhookScheduler,
    QStashWebhookSchedulerConfig, WebhookDelayScheduler,
};
use ikeda_core::{RouterOptions, SharedAuth};
use sqlx::PgPool;
use std::sync::Arc;

pub use presentation::routes::{build_router, create_router};

/// Embedded SQLx migrations for `content-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

/// Runtime configuration for `content-api` (usable standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub preview_token_secret: String,
    pub allow_http_urls: bool,
    pub qstash_token: Option<String>,
    pub qstash_current_signing_key: Option<String>,
    pub qstash_next_signing_key: Option<String>,
    pub qstash_base_url: String,
    pub public_base_url: Option<String>,
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let preview_token_secret = std::env::var("PREVIEW_TOKEN_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_default();
        let allow_http_urls = std::env::var("ALLOW_INSECURE_HTTP_URLS")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);

        Self {
            database_url,
            db_max_connections,
            preview_token_secret,
            allow_http_urls,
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

/// Constructed `content-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

/// Builds the `content-api` router from an existing `PgPool` and shared auth validators.
pub fn build_with_pool(
    pool: PgPool,
    cfg: &Config,
    auth: SharedAuth,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let preview_secret = if cfg.preview_token_secret.len() >= 32 {
        cfg.preview_token_secret.clone()
    } else if cfg!(feature = "dev-auth") {
        tracing::warn!(
            "PREVIEW_TOKEN_SECRET is missing or < 32 bytes; using dev-auth fallback secret"
        );
        "dev-preview-token-secret-at-least-32-bytes-long".to_string()
    } else {
        return Err(AppError::InternalServerError(
            "PREVIEW_TOKEN_SECRET must be configured with at least 32 bytes".to_string(),
        ));
    };

    let article_repo = Arc::new(infrastructure::SqlxArticleRepository::new(pool.clone()));
    let section_repo = Arc::new(infrastructure::SqlxSectionRepository::new(pool.clone()));
    let site_settings_repo = Arc::new(infrastructure::SqlxSiteSettingsRepository::new(
        pool.clone(),
    ));
    let gallery_repo = Arc::new(infrastructure::SqlxGalleryRepository::new(pool.clone()));
    let taxonomy_repo = Arc::new(infrastructure::SqlxTaxonomyRepository::new(pool.clone()));
    let webhook_repo = Arc::new(infrastructure::SqlxWebhookRepository::new(pool.clone()));

    let scheduler: Arc<dyn SchedulerPort> = match (
        cfg.qstash_token.clone(),
        cfg.qstash_current_signing_key.clone(),
        cfg.public_base_url.clone(),
    ) {
        (Some(token), Some(current_signing_key), Some(public_base_url)) => {
            let callback_url = build_webhook_callback_url(
                &public_base_url,
                &opts.mount_prefix,
                "/v1/internal/qstash/publish",
            );
            tracing::info!(%callback_url, "Upstash QStash SchedulerPort enabled.");
            let qstash_http = reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .map_err(|e| {
                    AppError::InternalServerError(format!("QStash HTTP client init failed: {e}"))
                })?;
            Arc::new(infrastructure::QStashScheduler::new(
                qstash_http,
                infrastructure::QStashConfig {
                    base_url: cfg.qstash_base_url.clone(),
                    token,
                    current_signing_key,
                    next_signing_key: cfg.qstash_next_signing_key.clone(),
                    callback_url,
                },
            ))
        }
        _ => {
            let explicit_key = cfg.qstash_current_signing_key.clone();
            if explicit_key.is_none() {
                tracing::info!(
                    "QStash not configured; NoopScheduler active with callback endpoint disabled."
                );
            }
            Arc::new(infrastructure::NoopScheduler::with_optional_key(
                explicit_key,
            ))
        }
    };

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
            tracing::info!(%callback_url, "Upstash QStash WebhookDelayScheduler enabled for content-api.");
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
            let repo_for_timer: Arc<dyn domain::ports::WebhookRepository> = webhook_repo.clone();
            let signing_key = cfg.qstash_current_signing_key.clone();
            Arc::new_cyclic(|weak_sched: &std::sync::Weak<InMemoryWebhookScheduler>| {
                let weak_sched = weak_sched.clone();
                InMemoryWebhookScheduler::new(
                    Arc::new(move |payload| {
                        let repo = repo_for_timer.clone();
                        let weak = weak_sched.clone();
                        Box::pin(async move {
                            if let Some(sched) = weak.upgrade() {
                                if let Err(err) =
                                    application::use_cases::webhook_use_cases::execute_scheduled_flush(
                                        repo.as_ref(),
                                        sched.as_ref(),
                                        payload,
                                    )
                                    .await
                                {
                                    tracing::warn!(
                                        error = %err,
                                        "Local debounced content webhook flush failed"
                                    );
                                }
                            }
                        })
                    }),
                    signing_key,
                )
            })
        }
    };

    let mut state = presentation::AppState::new(
        article_repo,
        section_repo,
        site_settings_repo,
        gallery_repo,
        taxonomy_repo,
        webhook_repo,
        scheduler,
        PreviewTokenService::new(preview_secret),
        auth.api_key_validator,
    )
    .with_webhook_scheduler(webhook_scheduler)
    .with_allow_http_urls(cfg.allow_http_urls);

    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }

    Ok(Module {
        router: build_router(state, opts),
        pool,
    })
}

/// Connects to PostgreSQL and constructs the `content-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    build_with_pool(pool, &cfg, auth, opts)
}
