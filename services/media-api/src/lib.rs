pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod presentation;

use axum::Router;
use domain::models::TenantQuotaLimits;
use domain::ports::ObjectStoragePort;
use domain::services::{DEFAULT_MAX_FILE_SIZE_BYTES, DEFAULT_MAX_STORAGE_BYTES};
use ikeda_core::error::AppError;
use ikeda_core::{RouterOptions, SharedAuth};
use sqlx::PgPool;
use std::path::PathBuf;
use std::sync::Arc;

pub use presentation::routes::{build_router, create_router};

/// Embedded SQLx migrations for `media-api`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Runs pending embedded SQLx migrations against the provided PostgreSQL pool.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

/// Runtime configuration for `media-api` (usable standalone or in `ikeda-monolith`).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub db_max_connections: u32,
    pub default_quotas: TenantQuotaLimits,
    pub allow_local_storage: bool,
    pub local_media_base_url: Option<String>,
    pub local_media_dir: PathBuf,
    pub local_media_signing_secret: String,
    pub local_cors_origin: String,
    pub r2: Option<infrastructure::R2Config>,
}

impl Config {
    #[must_use]
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://ikeda_app:ikeda_app_password@localhost:5432/media_db?sslmode=disable"
                .to_string()
        });
        let db_max_connections = std::env::var("DB_MAX_CONNECTIONS")
            .or_else(|_| std::env::var("DATABASE_MAX_CONNECTIONS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10);
        let default_quotas = TenantQuotaLimits {
            max_storage_bytes: std::env::var("DEFAULT_MAX_STORAGE_BYTES")
                .ok()
                .and_then(|v| v.parse().ok())
                .filter(|&v| v > 0)
                .unwrap_or(DEFAULT_MAX_STORAGE_BYTES),
            max_file_size_bytes: std::env::var("DEFAULT_MAX_FILE_SIZE_BYTES")
                .ok()
                .and_then(|v| v.parse().ok())
                .filter(|&v| v > 0)
                .unwrap_or(DEFAULT_MAX_FILE_SIZE_BYTES),
        };
        let allow_local_storage = std::env::var("ALLOW_LOCAL_MEDIA_STORAGE")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);
        let local_media_base_url = std::env::var("LOCAL_MEDIA_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let local_media_dir = PathBuf::from(
            std::env::var("LOCAL_MEDIA_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "/tmp/ikeda-media-local".to_string()),
        );
        let local_media_signing_secret = std::env::var("LOCAL_MEDIA_SIGNING_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "dev-local-media-hmac-secret-change-me".to_string());
        let local_cors_origin = std::env::var("LOCAL_CORS_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "http://localhost:5173".to_string());

        let r2 = match (
            std::env::var("R2_ACCOUNT_ID")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            std::env::var("R2_BUCKET_NAME")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            std::env::var("R2_ACCESS_KEY_ID")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            std::env::var("R2_SECRET_ACCESS_KEY")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            std::env::var("R2_PUBLIC_BASE_URL")
                .ok()
                .filter(|s| !s.trim().is_empty()),
        ) {
            (
                Some(account_id),
                Some(bucket_name),
                Some(access_key_id),
                Some(secret_access_key),
                Some(public_base_url),
            ) => Some(infrastructure::R2Config {
                account_id,
                bucket_name,
                access_key_id,
                secret_access_key,
                public_base_url,
                endpoint_url: std::env::var("R2_ENDPOINT_URL").ok(),
            }),
            _ => None,
        };

        Self {
            database_url,
            db_max_connections,
            default_quotas,
            allow_local_storage,
            local_media_base_url,
            local_media_dir,
            local_media_signing_secret,
            local_cors_origin,
            r2,
        }
    }
}

/// Constructed `media-api` module ready to be served standalone or nested in `ikeda-monolith`.
pub struct Module {
    pub router: Router,
    pub pool: PgPool,
}

/// Builds the `media-api` router from an existing `PgPool` and shared auth validators.
pub fn build_with_pool(
    pool: PgPool,
    cfg: &Config,
    auth: SharedAuth,
    opts: RouterOptions,
) -> Result<Module, AppError> {
    let media_repo = Arc::new(infrastructure::SqlxMediaRepository::new(pool.clone()));

    let (object_storage, local_storage): (
        Arc<dyn ObjectStoragePort>,
        Option<Arc<infrastructure::LocalDevObjectStorage>>,
    ) = if let Some(r2_cfg) = cfg.r2.clone() {
        tracing::info!(bucket = %r2_cfg.bucket_name, "Cloudflare R2 ObjectStoragePort enabled.");
        (
            Arc::new(infrastructure::R2S3ObjectStorage::new(r2_cfg)),
            None,
        )
    } else if cfg.allow_local_storage {
        let is_prod = std::env::var("APP_ENV")
            .ok()
            .map(|v| {
                let lower = v.trim().to_ascii_lowercase();
                lower == "production" || lower == "prod"
            })
            .unwrap_or(false);
        if cfg.local_media_signing_secret.len() < 32
            || (is_prod
                && cfg.local_media_signing_secret == "dev-local-media-hmac-secret-change-me")
        {
            return Err(AppError::InternalServerError(
                "LOCAL_MEDIA_SIGNING_SECRET must be at least 32 characters and non-default in production"
                    .to_string(),
            ));
        }
        let default_port = if opts.mount_prefix.is_empty() {
            "8087"
        } else {
            "8080"
        };
        let port = std::env::var("PORT")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_port.to_string());
        let base_url = cfg.local_media_base_url.clone().unwrap_or_else(|| {
            format!(
                "http://localhost:{port}{}/v1/media/local",
                opts.mount_prefix
            )
        });
        let local = Arc::new(infrastructure::LocalDevObjectStorage::new(
            infrastructure::LocalMediaConfig {
                base_url,
                storage_dir: cfg.local_media_dir.clone(),
                signing_secret: cfg.local_media_signing_secret.clone(),
            },
        ));
        (local.clone(), Some(local))
    } else {
        return Err(AppError::InternalServerError(
            "Object storage is not configured: set R2_* credentials or explicitly set ALLOW_LOCAL_MEDIA_STORAGE=true in local dev".to_string(),
        ));
    };

    let mut state = presentation::AppState::new(media_repo, object_storage, auth.api_key_validator)
        .with_default_quotas(cfg.default_quotas);

    if let Some(local) = local_storage {
        state = state.with_local_storage(local, cfg.local_cors_origin.clone());
    }
    if let Some(jwt) = auth.jwt_validator {
        state = state.with_jwt_validator(jwt);
    }

    Ok(Module {
        router: build_router(state, opts),
        pool,
    })
}

/// Connects to PostgreSQL and constructs the `media-api` module.
pub async fn build(cfg: Config, auth: SharedAuth, opts: RouterOptions) -> Result<Module, AppError> {
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    build_with_pool(pool, &cfg, auth, opts)
}
