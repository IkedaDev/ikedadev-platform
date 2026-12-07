use ikeda_core::error::AppError;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, Transaction};
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct DatabaseConfig {
    pub url: String,
    pub max_connections: u32,
    pub min_connections: u32,
    pub acquire_timeout_secs: u64,
}

impl Default for DatabaseConfig {
    fn default() -> Self {
        Self {
            url: "postgres://ikeda_app:ikeda_app_password@localhost:5432/notifications_db?sslmode=disable"
                .to_string(),
            max_connections: 10,
            min_connections: 1,
            acquire_timeout_secs: 10,
        }
    }
}

pub async fn create_pool(cfg: &DatabaseConfig) -> Result<PgPool, AppError> {
    PgPoolOptions::new()
        .max_connections(cfg.max_connections)
        .min_connections(cfg.min_connections)
        .acquire_timeout(Duration::from_secs(cfg.acquire_timeout_secs))
        .connect(&cfg.url)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to connect to notifications_db: {e}")))
}

/// Begins a PostgreSQL transaction and pins `app.current_tenant` locally (`is_local = true`)
/// so all subsequent queries execute under strict PostgreSQL RLS isolation (`ikeda_app` `NOBYPASSRLS`).
pub async fn begin_tenant_tx<'a>(
    pool: &'a PgPool,
    tenant_id: Uuid,
) -> Result<Transaction<'a, Postgres>, AppError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to begin transaction: {e}")))?;

    sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
        .bind(tenant_id.to_string())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to set app.current_tenant RLS context: {e}"))
        })?;

    Ok(tx)
}
