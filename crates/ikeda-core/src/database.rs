//! # PostgreSQL Pool & Multi-Tenant RLS Transaction Helpers
//!
//! Shared database pool configuration and transaction starter enforcing
//! `SELECT set_config('app.current_tenant', $1, true)` on every tenant-scoped query.

use crate::error::AppError;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, Transaction};
use std::fmt;
use std::time::Duration;
use uuid::Uuid;

/// Configuration for a PostgreSQL connection pool.
#[derive(Clone)]
pub struct DatabaseConfig {
    /// PostgreSQL connection URI.
    pub url: String,
    /// Maximum active connections in the pool.
    pub max_connections: u32,
    /// Minimum idle connections kept open (clamped to `<= max_connections`).
    pub min_connections: u32,
    /// Timeout when acquiring a connection from the pool.
    pub acquire_timeout_secs: u64,
}

impl fmt::Debug for DatabaseConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DatabaseConfig")
            .field("url", &"[REDACTED]")
            .field("max_connections", &self.max_connections)
            .field("min_connections", &self.min_connections)
            .field("acquire_timeout_secs", &self.acquire_timeout_secs)
            .finish()
    }
}

impl Default for DatabaseConfig {
    fn default() -> Self {
        Self {
            url: String::new(),
            max_connections: 10,
            min_connections: 1,
            acquire_timeout_secs: 10,
        }
    }
}

impl DatabaseConfig {
    /// Computes the effective `min_connections` clamped to `<= max_connections` (with at least 1 max).
    #[must_use]
    pub fn effective_bounds(&self) -> (u32, u32) {
        let max_conns = self.max_connections.max(1);
        let min_conns = self.min_connections.min(max_conns);
        (min_conns, max_conns)
    }
}

/// Initializes a verified PostgreSQL connection pool with safe `min_connections <= max_connections` bounds.
pub async fn create_pool(config: &DatabaseConfig) -> Result<PgPool, AppError> {
    let (min_conns, max_conns) = config.effective_bounds();
    PgPoolOptions::new()
        .max_connections(max_conns)
        .min_connections(min_conns)
        .acquire_timeout(Duration::from_secs(config.acquire_timeout_secs))
        .connect(&config.url)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to connect to PostgreSQL: {e}")))
}

/// Begins a PostgreSQL transaction and enforces multi-tenant Row-Level Security (RLS)
/// by binding `app.current_tenant` locally to the transaction (`is_local = true`).
pub async fn begin_tenant_tx(
    pool: &PgPool,
    tenant_id: Uuid,
) -> Result<Transaction<'_, Postgres>, AppError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to begin transaction: {e}")))?;

    sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
        .bind(tenant_id.to_string())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to set tenant RLS context on tx: {e}"))
        })?;

    Ok(tx)
}

/// Maps common SQLx PostgreSQL constraint and data errors (`23505` unique, `23503` foreign key,
/// `22021` invalid byte sequence/NUL byte, `22001` string data right truncation)
/// into semantic [`AppError`] variants.
#[must_use]
pub fn map_sqlx_error(err: sqlx::Error, context: &str) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if let Some(code) = db_err.code() {
            if code == "23505" {
                return AppError::Conflict(format!("{context}: duplicate unique value"));
            }
            if code == "23503" {
                return AppError::BadRequest(format!(
                    "{context}: referenced resource does not exist"
                ));
            }
            if code == "22021" {
                return AppError::BadRequest(format!(
                    "{context}: invalid character encoding or NUL byte"
                ));
            }
            if code == "22001" {
                return AppError::UnprocessableEntity {
                    message: format!("{context}: value exceeds maximum allowed length"),
                    errors: Vec::new(),
                };
            }
        }
    }
    AppError::DatabaseError(format!("{context}: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_min_connections_to_max_connections() {
        let cfg = DatabaseConfig {
            url: "postgres://user:secret@localhost/db".to_string(),
            max_connections: 4,
            min_connections: 10,
            acquire_timeout_secs: 10,
        };
        assert_eq!(cfg.effective_bounds(), (4, 4));
        let dbg = format!("{cfg:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains("secret"));
    }

    #[test]
    fn default_uses_single_min_connection() {
        let cfg = DatabaseConfig::default();
        assert_eq!(cfg.min_connections, 1);
        assert_eq!(cfg.max_connections, 10);
    }

    #[test]
    fn map_sqlx_error_maps_22021_to_bad_request() {
        use axum::http::StatusCode;
        use sqlx::error::{DatabaseError, ErrorKind};
        use std::borrow::Cow;

        #[derive(Debug)]
        struct FakePgErr(&'static str, &'static str);
        impl fmt::Display for FakePgErr {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.1)
            }
        }
        impl std::error::Error for FakePgErr {}
        impl DatabaseError for FakePgErr {
            fn message(&self) -> &str {
                self.1
            }
            fn code(&self) -> Option<Cow<'_, str>> {
                Some(Cow::Borrowed(self.0))
            }
            fn as_error(&self) -> &(dyn std::error::Error + Send + Sync + 'static) {
                self
            }
            fn as_error_mut(&mut self) -> &mut (dyn std::error::Error + Send + Sync + 'static) {
                self
            }
            fn into_error(self: Box<Self>) -> Box<dyn std::error::Error + Send + Sync + 'static> {
                self
            }
            fn kind(&self) -> ErrorKind {
                ErrorKind::Other
            }
        }

        let err = sqlx::Error::Database(Box::new(FakePgErr(
            "22021",
            "invalid byte sequence for encoding \"UTF8\": 0x00",
        )));
        let mapped = map_sqlx_error(err, "Failed to persist record");
        assert_eq!(mapped.status_code(), StatusCode::BAD_REQUEST);
        assert!(matches!(mapped, AppError::BadRequest(_)));
        assert!(!mapped.client_message().contains("0x00"));
    }
}
