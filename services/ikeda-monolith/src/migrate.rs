//! Embedded SQLx migration runner for `ikeda-monolith --migrate-only`.
//!
//! Invokes each compiled microservice's own `MIGRATOR` in deterministic order
//! (starting with `identity_db`) without launching the HTTP server or loading
//! runtime-only secrets (`JWT_PRIVATE_KEY_PEM`, `R2_*`, `QSTASH_*`).

use ikeda_core::error::AppError;
use sqlx::migrate::Migrator;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::fmt;
use std::str::FromStr;
use std::time::Duration;

/// Default PostgreSQL port when `MIGRATE_PG_PORT` is omitted.
pub const DEFAULT_MIGRATE_PG_PORT: u16 = 5432;

/// Default PostgreSQL SSL mode for in-cluster K3s migrations.
pub const DEFAULT_MIGRATE_PG_SSLMODE: &str = "disable";

/// Bounded timeout when acquiring the single migration connection per database.
pub const MIGRATION_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);

/// CLI execution mode for the `ikeda-monolith` binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliMode {
    Serve,
    MigrateOnly,
}

/// Parses process arguments (including `argv[0]`) into a [`CliMode`].
pub fn parse_cli_mode<I, S>(args: I) -> Result<CliMode, AppError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let extra: Vec<String> = args
        .into_iter()
        .skip(1)
        .map(|a| a.as_ref().to_string())
        .collect();

    match extra.as_slice() {
        [] => Ok(CliMode::Serve),
        [flag] if flag == "--migrate-only" => Ok(CliMode::MigrateOnly),
        _ => Err(AppError::BadRequest(format!(
            "Unsupported CLI argument(s): {}. Expected no arguments or '--migrate-only'.",
            extra.join(" ")
        ))),
    }
}

/// A compiled service module paired with its logical database and embedded migrator.
pub struct MigrationTarget {
    pub module: &'static str,
    pub database: &'static str,
    pub env_url_var: &'static str,
    pub migrator: &'static Migrator,
}

/// Returns all migration targets compiled into this binary via Cargo features,
/// in deterministic execution order starting with `identity_db`.
#[must_use]
pub fn compiled_migration_targets() -> Vec<MigrationTarget> {
    vec![
        #[cfg(feature = "identity")]
        MigrationTarget {
            module: "identity",
            database: "identity_db",
            env_url_var: "IDENTITY_DATABASE_URL",
            migrator: &identity_api::MIGRATOR,
        },
        #[cfg(feature = "crm")]
        MigrationTarget {
            module: "crm",
            database: "crm_db",
            env_url_var: "CRM_DATABASE_URL",
            migrator: &crm_api::MIGRATOR,
        },
        #[cfg(feature = "events")]
        MigrationTarget {
            module: "events",
            database: "events_db",
            env_url_var: "EVENTS_DATABASE_URL",
            migrator: &events_api::MIGRATOR,
        },
        #[cfg(feature = "catalog")]
        MigrationTarget {
            module: "catalog",
            database: "catalog_db",
            env_url_var: "CATALOG_DATABASE_URL",
            migrator: &catalog_api::MIGRATOR,
        },
        #[cfg(feature = "bookings")]
        MigrationTarget {
            module: "bookings",
            database: "bookings_db",
            env_url_var: "BOOKINGS_DATABASE_URL",
            migrator: &bookings_api::MIGRATOR,
        },
        #[cfg(feature = "content")]
        MigrationTarget {
            module: "content",
            database: "content_db",
            env_url_var: "CONTENT_DATABASE_URL",
            migrator: &content_api::MIGRATOR,
        },
        #[cfg(feature = "media")]
        MigrationTarget {
            module: "media",
            database: "media_db",
            env_url_var: "MEDIA_DATABASE_URL",
            migrator: &media_api::MIGRATOR,
        },
        #[cfg(feature = "billing")]
        MigrationTarget {
            module: "billing",
            database: "billing_db",
            env_url_var: "BILLING_DATABASE_URL",
            migrator: &billing_api::MIGRATOR,
        },
        #[cfg(feature = "notifications")]
        MigrationTarget {
            module: "notifications",
            database: "notifications_db",
            env_url_var: "NOTIFICATIONS_DATABASE_URL",
            migrator: &notifications_api::MIGRATOR,
        },
        #[cfg(feature = "offers")]
        MigrationTarget {
            module: "offers",
            database: "offers_db",
            env_url_var: "OFFERS_DATABASE_URL",
            migrator: &offers_api::MIGRATOR,
        },
        #[cfg(feature = "inventory")]
        MigrationTarget {
            module: "inventory",
            database: "inventory_db",
            env_url_var: "INVENTORY_DATABASE_URL",
            migrator: &inventory_api::MIGRATOR,
        },
        #[cfg(feature = "telemetry")]
        MigrationTarget {
            module: "telemetry",
            database: "telemetry_db",
            env_url_var: "TELEMETRY_DATABASE_URL",
            migrator: &telemetry_api::MIGRATOR,
        },
    ]
}

/// Admin PostgreSQL parameters for K3s in-cluster migrations (`MIGRATE_PG_*`).
#[derive(Clone)]
pub struct MigratePgAdminConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    password: String,
    pub ssl_mode: PgSslMode,
    pub ssl_mode_label: &'static str,
}

impl fmt::Debug for MigratePgAdminConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MigratePgAdminConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("password", &"[REDACTED]")
            .field("ssl_mode", &self.ssl_mode_label)
            .finish()
    }
}

/// Source used to build [`PgConnectOptions`] for each module database.
#[derive(Debug, Clone)]
pub enum MigrationConnectionSource {
    /// Priority K3s mode: `MIGRATE_PG_HOST`, `MIGRATE_PG_USER`, `MIGRATE_PG_PASSWORD`.
    AdminParams(MigratePgAdminConfig),
    /// Fallback mode: per-module `*_DATABASE_URL` environment variables.
    PerModuleDatabaseUrl,
}

/// Parses and validates `MIGRATE_PG_SSLMODE`.
pub fn parse_ssl_mode(raw: &str) -> Result<(PgSslMode, &'static str), AppError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "disable" => Ok((PgSslMode::Disable, "disable")),
        "allow" => Ok((PgSslMode::Allow, "allow")),
        "prefer" => Ok((PgSslMode::Prefer, "prefer")),
        "require" => Ok((PgSslMode::Require, "require")),
        "verify-ca" => Ok((PgSslMode::VerifyCa, "verify-ca")),
        "verify-full" => Ok((PgSslMode::VerifyFull, "verify-full")),
        other => Err(AppError::BadRequest(format!(
            "Invalid MIGRATE_PG_SSLMODE '{other}'. Accepted values: disable, allow, prefer, require, verify-ca, verify-full."
        ))),
    }
}

fn non_empty_trimmed(val: Option<String>) -> Option<String> {
    val.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl MigrationConnectionSource {
    /// Resolves migration connection mode from environment variables.
    pub fn from_env() -> Result<Self, AppError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Pure lookup-based resolver (used by unit tests without mutating global env).
    pub fn from_lookup<F>(lookup: F) -> Result<Self, AppError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let host = non_empty_trimmed(lookup("MIGRATE_PG_HOST"));
        let user = non_empty_trimmed(lookup("MIGRATE_PG_USER"));
        // Preserve leading/trailing spaces in passwords if intentionally set,
        // only treating completely empty values as unset.
        let password = lookup("MIGRATE_PG_PASSWORD").filter(|v| !v.is_empty());

        let any_admin_set = host.is_some() || user.is_some() || password.is_some();
        if !any_admin_set {
            return Ok(Self::PerModuleDatabaseUrl);
        }

        let host = host.ok_or_else(|| {
            AppError::BadRequest(
                "MIGRATE_PG_HOST is required when MIGRATE_PG_* variables are set.".to_string(),
            )
        })?;
        let user = user.ok_or_else(|| {
            AppError::BadRequest(
                "MIGRATE_PG_USER is required when MIGRATE_PG_* variables are set.".to_string(),
            )
        })?;
        let password = password.ok_or_else(|| {
            AppError::BadRequest(
                "MIGRATE_PG_PASSWORD is required when MIGRATE_PG_* variables are set.".to_string(),
            )
        })?;

        let port = match non_empty_trimmed(lookup("MIGRATE_PG_PORT")) {
            Some(raw_port) => {
                let parsed: u16 = raw_port.parse().map_err(|_| {
                    AppError::BadRequest(format!(
                        "Invalid MIGRATE_PG_PORT '{raw_port}'. Expected a port number between 1 and 65535."
                    ))
                })?;
                if parsed == 0 {
                    return Err(AppError::BadRequest(
                        "Invalid MIGRATE_PG_PORT '0'. Expected a port number between 1 and 65535."
                            .to_string(),
                    ));
                }
                parsed
            }
            None => DEFAULT_MIGRATE_PG_PORT,
        };

        let raw_ssl_mode = non_empty_trimmed(lookup("MIGRATE_PG_SSLMODE"))
            .unwrap_or_else(|| DEFAULT_MIGRATE_PG_SSLMODE.to_string());
        let (ssl_mode, ssl_mode_label) = parse_ssl_mode(&raw_ssl_mode)?;

        Ok(Self::AdminParams(MigratePgAdminConfig {
            host,
            port,
            user,
            password,
            ssl_mode,
            ssl_mode_label,
        }))
    }

    /// Builds [`PgConnectOptions`] for a specific target database without leaking secrets on error.
    pub fn build_connect_options<F>(
        &self,
        database: &str,
        env_url_var: &str,
        lookup: F,
    ) -> Result<PgConnectOptions, AppError>
    where
        F: Fn(&str) -> Option<String>,
    {
        match self {
            Self::AdminParams(cfg) => Ok(PgConnectOptions::new()
                .host(&cfg.host)
                .port(cfg.port)
                .username(&cfg.user)
                .password(&cfg.password)
                .database(database)
                .ssl_mode(cfg.ssl_mode)),
            Self::PerModuleDatabaseUrl => {
                let raw_url = non_empty_trimmed(lookup(env_url_var)).ok_or_else(|| {
                    AppError::BadRequest(format!(
                        "Missing database connection for '{database}': set MIGRATE_PG_HOST/MIGRATE_PG_USER/MIGRATE_PG_PASSWORD or {env_url_var}."
                    ))
                })?;
                PgConnectOptions::from_str(&raw_url).map_err(|_| {
                    AppError::BadRequest(format!(
                        "Invalid PostgreSQL connection URL in {env_url_var} for database '{database}'."
                    ))
                })
            }
        }
    }
}

/// Runs all pending embedded SQLx migrations for every compiled module in deterministic order.
pub async fn run_all_migrations() -> Result<(), AppError> {
    let source = MigrationConnectionSource::from_env()?;
    let targets = compiled_migration_targets();

    match &source {
        MigrationConnectionSource::AdminParams(cfg) => {
            tracing::info!(
                mode = "k3s_pg_env",
                host = %cfg.host,
                port = cfg.port,
                user = %cfg.user,
                sslmode = cfg.ssl_mode_label,
                databases = targets.len(),
                "Starting embedded SQLx migrations."
            );
        }
        MigrationConnectionSource::PerModuleDatabaseUrl => {
            tracing::info!(
                mode = "database_url_fallback",
                databases = targets.len(),
                "Starting embedded SQLx migrations."
            );
        }
    }

    for target in &targets {
        let connect_options =
            source.build_connect_options(target.database, target.env_url_var, |k| {
                std::env::var(k).ok()
            })?;

        tracing::info!(
            module = target.module,
            database = target.database,
            "Running SQLx migrations."
        );

        let pool = PgPoolOptions::new()
            .max_connections(1)
            .min_connections(0)
            .acquire_timeout(MIGRATION_ACQUIRE_TIMEOUT)
            .connect_with(connect_options)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to connect to database '{}' for module '{}': {e}",
                    target.database, target.module
                ))
            })?;

        let result = target.migrator.run(&pool).await;
        pool.close().await;

        result.map_err(|e| {
            AppError::DatabaseError(format!(
                "SQLx migration failed for database '{}' (module '{}'): {e}",
                target.database, target.module
            ))
        })?;

        tracing::info!(
            module = target.module,
            database = target.database,
            "SQLx migrations up to date."
        );
    }

    tracing::info!(
        migrated_databases = targets.len(),
        "All embedded SQLx migrations completed successfully."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn map_lookup(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        move |key: &str| map.get(key).cloned()
    }

    #[test]
    fn parse_cli_mode_handles_serve_migrate_only_and_invalid_args() {
        assert_eq!(parse_cli_mode(["ikeda-monolith"]).unwrap(), CliMode::Serve);
        assert_eq!(
            parse_cli_mode(["ikeda-monolith", "--migrate-only"]).unwrap(),
            CliMode::MigrateOnly
        );
        assert!(parse_cli_mode(["ikeda-monolith", "--unknown"]).is_err());
        assert!(parse_cli_mode(["ikeda-monolith", "--migrate-only", "--extra"]).is_err());
    }

    #[test]
    fn k3s_mode_builds_connect_options_with_special_password_chars_and_defaults() {
        let secret_pwd = "p@ss:w0rd/with?special#chars%20!&=";
        let env = map_lookup(&[
            ("MIGRATE_PG_HOST", "postgres.ikedadev.svc.cluster.local"),
            ("MIGRATE_PG_USER", "postgres"),
            ("MIGRATE_PG_PASSWORD", secret_pwd),
        ]);

        let source = MigrationConnectionSource::from_lookup(&env).unwrap();
        let debug_output = format!("{source:?}");
        assert!(
            !debug_output.contains(secret_pwd),
            "Debug output must never leak MIGRATE_PG_PASSWORD"
        );
        assert!(debug_output.contains("[REDACTED]"));

        let opts = source
            .build_connect_options("identity_db", "IDENTITY_DATABASE_URL", &env)
            .unwrap();
        assert_eq!(opts.get_host(), "postgres.ikedadev.svc.cluster.local");
        assert_eq!(opts.get_port(), DEFAULT_MIGRATE_PG_PORT);
        assert_eq!(opts.get_username(), "postgres");
        assert_eq!(opts.get_database(), Some("identity_db"));
    }

    #[test]
    fn k3s_mode_validates_sslmode_and_port_fail_fast() {
        let valid_env = map_lookup(&[
            ("MIGRATE_PG_HOST", "pg.internal"),
            ("MIGRATE_PG_USER", "postgres"),
            ("MIGRATE_PG_PASSWORD", "secret"),
            ("MIGRATE_PG_PORT", "5433"),
            ("MIGRATE_PG_SSLMODE", "Verify-Full"),
        ]);
        let source = MigrationConnectionSource::from_lookup(&valid_env).unwrap();
        match source {
            MigrationConnectionSource::AdminParams(cfg) => {
                assert_eq!(cfg.port, 5433);
                assert_eq!(cfg.ssl_mode_label, "verify-full");
            }
            MigrationConnectionSource::PerModuleDatabaseUrl => panic!("expected AdminParams"),
        }

        let invalid_ssl = map_lookup(&[
            ("MIGRATE_PG_HOST", "pg.internal"),
            ("MIGRATE_PG_USER", "postgres"),
            ("MIGRATE_PG_PASSWORD", "secret"),
            ("MIGRATE_PG_SSLMODE", "invalid-mode"),
        ]);
        assert!(MigrationConnectionSource::from_lookup(&invalid_ssl).is_err());

        let invalid_port = map_lookup(&[
            ("MIGRATE_PG_HOST", "pg.internal"),
            ("MIGRATE_PG_USER", "postgres"),
            ("MIGRATE_PG_PASSWORD", "secret"),
            ("MIGRATE_PG_PORT", "0"),
        ]);
        assert!(MigrationConnectionSource::from_lookup(&invalid_port).is_err());

        let partial_admin = map_lookup(&[
            ("MIGRATE_PG_HOST", "pg.internal"),
            ("MIGRATE_PG_USER", "postgres"),
        ]);
        assert!(MigrationConnectionSource::from_lookup(&partial_admin).is_err());
    }

    #[test]
    fn fallback_mode_parses_database_url_and_sanitizes_invalid_url_errors() {
        let env = map_lookup(&[(
            "IDENTITY_DATABASE_URL",
            "postgres://admin:super_secret_pw@db.internal:5432/identity_db?sslmode=disable",
        )]);
        let source = MigrationConnectionSource::from_lookup(&env).unwrap();
        assert!(matches!(
            source,
            MigrationConnectionSource::PerModuleDatabaseUrl
        ));

        let opts = source
            .build_connect_options("identity_db", "IDENTITY_DATABASE_URL", &env)
            .unwrap();
        assert_eq!(opts.get_host(), "db.internal");
        assert_eq!(opts.get_port(), 5432);
        assert_eq!(opts.get_username(), "admin");
        assert_eq!(opts.get_database(), Some("identity_db"));

        let bad_env = map_lookup(&[(
            "CRM_DATABASE_URL",
            "postgres://user:leaked_secret_123@host:notaport/db",
        )]);
        let err = source
            .build_connect_options("crm_db", "CRM_DATABASE_URL", &bad_env)
            .unwrap_err();
        let err_msg = err.to_string();
        assert!(
            !err_msg.contains("leaked_secret_123"),
            "Error message must never leak credentials from *_DATABASE_URL"
        );
    }

    #[test]
    fn compiled_targets_start_with_identity_when_enabled() {
        let targets = compiled_migration_targets();
        #[cfg(feature = "identity")]
        {
            assert_eq!(targets[0].module, "identity");
            assert_eq!(targets[0].database, "identity_db");
        }
        #[cfg(feature = "telemetry")]
        {
            assert!(targets.iter().any(|t| t.module == "telemetry"));
        }
        #[cfg(not(feature = "telemetry"))]
        {
            assert!(!targets.iter().any(|t| t.module == "telemetry"));
        }
    }
}
