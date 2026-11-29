pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use axum::Router;
use ikeda_core::error::AppError;
use ikeda_core::{RouterOptions, SharedAuth};
use sqlx::PgPool;
use std::sync::Arc;

pub use presentation::routes::{build_router, create_router};

/// Runtime configuration for `catalog-api` (usable standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub allow_http_urls: bool,
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let allow_http_urls = std::env::var("ALLOW_INSECURE_HTTP_URLS")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);
        Self {
            database_url,
            db_max_connections,
            allow_http_urls,
        }
    }
}

/// Constructed `catalog-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

/// Builds the `catalog-api` router from an existing `PgPool` and shared auth validators.
#[must_use]
pub fn build_with_pool(
    pool: PgPool,
    allow_http_urls: bool,
    auth: SharedAuth,
    opts: RouterOptions,
) -> Module {
    let category_repo = Arc::new(infrastructure::SqlxCategoryRepository::new(pool.clone()));
    let item_repo = Arc::new(infrastructure::SqlxCatalogItemRepository::new(pool.clone()));
    let mut state = presentation::AppState::new(category_repo, item_repo, auth.api_key_validator)
        .with_allow_http_urls(allow_http_urls);
    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }
    Module {
        router: build_router(state, opts),
        pool,
    }
}

/// Connects to PostgreSQL and constructs the `catalog-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url,
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    Ok(build_with_pool(pool, cfg.allow_http_urls, auth, opts))
}
