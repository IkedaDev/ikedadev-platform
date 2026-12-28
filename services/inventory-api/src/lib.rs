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

/// Embedded SQLx migrations for `inventory-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

/// Runtime configuration for `inventory-api` (usable standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/inventory_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);

        Self {
            database_url,
            db_max_connections,
        }
    }
}

/// Constructed `inventory-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

/// Builds the `inventory-api` router from an existing `PgPool` and shared auth validators.
#[must_use]
pub fn build_with_pool(pool: PgPool, auth: SharedAuth, opts: RouterOptions) -> Module {
    let warehouse_repo = Arc::new(infrastructure::SqlxWarehouseRepository::new(pool.clone()));
    let stock_repo = Arc::new(infrastructure::SqlxStockRepository::new(pool.clone()));
    let movement_repo = Arc::new(infrastructure::SqlxMovementRepository::new(pool.clone()));
    let reservation_repo = Arc::new(infrastructure::SqlxReservationRepository::new(pool.clone()));

    let mut state = presentation::AppState::new(
        warehouse_repo,
        stock_repo,
        movement_repo,
        reservation_repo,
        auth.api_key_validator,
    )
    .with_readiness_pool(pool.clone());

    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }

    Module {
        router: build_router(state, opts),
        pool,
    }
}

/// Connects to PostgreSQL and constructs the `inventory-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    Ok(build_with_pool(pool, auth, opts))
}
