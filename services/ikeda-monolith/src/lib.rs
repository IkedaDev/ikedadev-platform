//! # IkedaDev Modular Monolith (`ikeda-monolith`)
//!
//! Thin router-assembly binary mounting any subset of the domain-agnostic
//! microservices via Cargo features (`lite` | `full`) under `/<module>` prefixes.
//! Contains ZERO business logic, ZERO repositories, and ZERO SQL migrations.

pub mod migrate;

use axum::{extract::State, http::StatusCode, routing::get, Json, Router};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{
    ApiKeyValidator, CachedApiKeyValidator, JwksConfig, JwksJwtValidator, JwtValidator,
    SqlxApiKeyValidator,
};
#[allow(unused_imports)]
use ikeda_core::RouterOptions;
use ikeda_core::{ApiResponse, SharedAuth};
use serde::Serialize;
use sqlx::{postgres::PgPoolOptions, PgPool};
use std::sync::Arc;
use std::time::Duration;

/// Default maximum PostgreSQL connections per logical database in monolith mode.
pub const DEFAULT_MONOLITH_DB_MAX_CONNECTIONS: u32 = 4;

#[derive(Clone)]
struct ReadinessState {
    pools: Arc<Vec<(&'static str, PgPool)>>,
    modules: Arc<Vec<&'static str>>,
}

#[derive(Debug, Serialize)]
pub struct MonolithHealth {
    pub status: &'static str,
    pub service: &'static str,
    pub version: &'static str,
    pub modules: Vec<&'static str>,
}

/// Constructed monolith router + all managed database pools for graceful shutdown.
pub struct MonolithApp {
    pub router: Router,
    pub pools: Vec<(&'static str, PgPool)>,
    pub modules: Vec<&'static str>,
}

/// Returns the list of service modules compiled into this binary via Cargo features.
#[must_use]
pub fn compiled_modules() -> Vec<&'static str> {
    vec![
        #[cfg(feature = "identity")]
        "identity",
        #[cfg(feature = "crm")]
        "crm",
        #[cfg(feature = "events")]
        "events",
        #[cfg(feature = "catalog")]
        "catalog",
        #[cfg(feature = "bookings")]
        "bookings",
        #[cfg(feature = "content")]
        "content",
        #[cfg(feature = "media")]
        "media",
        #[cfg(feature = "telemetry")]
        "telemetry",
        #[cfg(feature = "billing")]
        "billing",
        #[cfg(feature = "notifications")]
        "notifications",
        #[cfg(feature = "offers")]
        "offers",
        #[cfg(feature = "inventory")]
        "inventory",
    ]
}

async fn liveness_handler() -> Json<ApiResponse<MonolithHealth>> {
    Json(ApiResponse::ok(MonolithHealth {
        status: "healthy",
        service: "ikeda-monolith",
        version: env!("CARGO_PKG_VERSION"),
        modules: compiled_modules(),
    }))
}

async fn readiness_handler(
    State(state): State<ReadinessState>,
) -> (StatusCode, Json<serde_json::Value>) {
    let mut join_set = tokio::task::JoinSet::new();

    for (name, pool) in state.pools.iter() {
        let name = *name;
        let pool = pool.clone();
        join_set.spawn(async move {
            let ok = tokio::time::timeout(
                Duration::from_secs(2),
                sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&pool),
            )
            .await
            .is_ok_and(|res| res.is_ok());
            (name, ok)
        });
    }

    let mut db_checks = serde_json::Map::new();
    let mut all_ok = true;

    while let Some(res) = join_set.join_next().await {
        match res {
            Ok((name, ok)) => {
                if !ok {
                    all_ok = false;
                }
                db_checks.insert(name.to_string(), serde_json::Value::Bool(ok));
            }
            Err(_) => {
                all_ok = false;
            }
        }
    }

    let status = if all_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        Json(serde_json::json!({
            "success": all_ok,
            "data": {
                "status": if all_ok { "ready" } else { "degraded" },
                "service": "ikeda-monolith",
                "modules": *state.modules,
                "databases": db_checks,
            }
        })),
    )
}

fn is_production_env() -> bool {
    std::env::var("APP_ENV").ok().is_some_and(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "production" | "prod"
        )
    })
}

fn connect_pool_lazy(url: &str, max_connections: u32) -> Result<PgPool, AppError> {
    PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        .connect_lazy(url)
        .map_err(|e| AppError::DatabaseError(format!("Invalid PostgreSQL URL: {e}")))
}

async fn connect_pool_eager(url: &str, max_connections: u32) -> Result<PgPool, AppError> {
    PgPoolOptions::new()
        .max_connections(max_connections.max(1))
        .min_connections(1)
        .acquire_timeout(Duration::from_secs(10))
        .connect(url)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to connect to PostgreSQL: {e}")))
}

fn module_db_url(env_var: &str, default_db: &str) -> Result<String, AppError> {
    if let Some(url) = std::env::var(env_var)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Ok(url);
    }
    if is_production_env() {
        return Err(AppError::InternalServerError(format!(
            "{env_var} is mandatory when APP_ENV=production"
        )));
    }
    Ok(format!(
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/{default_db}?sslmode=disable"
    ))
}

async fn make_pool(url: &str, max_connections: u32, lazy: bool) -> Result<PgPool, AppError> {
    if lazy {
        connect_pool_lazy(url, max_connections)
    } else {
        connect_pool_eager(url, max_connections).await
    }
}

/// Assembles the modular monolith router from environment variables.
///
/// When `lazy_pools` is `true`, SQLx creates lazy pools without immediate TCP connections
/// (used by route-mounting tests).
pub async fn build_from_env(lazy_pools: bool) -> Result<MonolithApp, AppError> {
    let max_conns: u32 = std::env::var("MONOLITH_DB_MAX_CONNECTIONS")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_MONOLITH_DB_MAX_CONNECTIONS);

    let identity_url = module_db_url("IDENTITY_DATABASE_URL", "identity_db")?;
    let identity_pool = make_pool(&identity_url, max_conns, lazy_pools).await?;

    // Single shared CachedApiKeyValidator across all mounted modules
    let shared_api_key_validator: Arc<dyn ApiKeyValidator> = Arc::new(CachedApiKeyValidator::new(
        SqlxApiKeyValidator::new(identity_pool.clone()),
    ));

    // Optional remote JWKS override; otherwise reuse identity-api's in-process JWKS validator
    #[allow(unused_mut)]
    let mut shared_jwt_validator: Option<Arc<dyn JwtValidator>> = None;
    if let Ok(jwks_uri) = std::env::var("JWKS_URI").or_else(|_| std::env::var("JWKS_URL")) {
        if !jwks_uri.trim().is_empty() {
            let issuer = std::env::var("JWT_ISSUER")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "ikeda-identity".to_string());
            let mut cfg = JwksConfig::new(jwks_uri, issuer);
            if let Ok(aud) = std::env::var("JWT_AUDIENCE") {
                if !aud.trim().is_empty() {
                    cfg = cfg.with_audience(aud);
                }
            }
            shared_jwt_validator = Some(Arc::new(JwksJwtValidator::new(cfg)?));
        }
    }

    #[allow(unused_mut)]
    let mut router = Router::new();
    let mut pools: Vec<(&'static str, PgPool)> = Vec::new();
    let modules = compiled_modules();

    #[cfg(feature = "identity")]
    {
        let mut cfg = identity_api::Config::from_env();
        cfg.database_url = identity_url;
        cfg.db_max_connections = max_conns;
        let auth_override = SharedAuth::new(
            shared_api_key_validator.clone(),
            shared_jwt_validator.clone(),
        );
        let module = identity_api::build_with_pool(
            identity_pool.clone(),
            &cfg,
            Some(auth_override),
            RouterOptions::nested("/identity"),
        )?;
        if shared_jwt_validator.is_none() {
            shared_jwt_validator = Some(module.jwt_validator.clone());
        }
        pools.push(("identity", module.pool));
        router = router.nest("/identity", module.router);
    }

    #[cfg(not(feature = "identity"))]
    {
        let _ = identity_url;
        pools.push(("identity_auth", identity_pool));
    }

    #[allow(unused_variables)]
    let shared_auth = SharedAuth::new(shared_api_key_validator, shared_jwt_validator);

    #[cfg(feature = "crm")]
    {
        let pool = make_pool(
            &module_db_url("CRM_DATABASE_URL", "crm_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module =
            crm_api::build_with_pool(pool, shared_auth.clone(), RouterOptions::nested("/crm"));
        pools.push(("crm", module.pool));
        router = router.nest("/crm", module.router);
    }

    #[cfg(feature = "events")]
    {
        let pool = make_pool(
            &module_db_url("EVENTS_DATABASE_URL", "events_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = events_api::build_with_pool(
            pool,
            shared_auth.clone(),
            RouterOptions::nested("/events"),
        );
        pools.push(("events", module.pool));
        router = router.nest("/events", module.router);
    }

    #[cfg(feature = "catalog")]
    {
        let mut cfg = catalog_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("CATALOG_DATABASE_URL", "catalog_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = catalog_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/catalog"),
        );
        pools.push(("catalog", module.pool));
        router = router.nest("/catalog", module.router);
    }

    #[cfg(feature = "bookings")]
    {
        let pool = make_pool(
            &module_db_url("BOOKINGS_DATABASE_URL", "bookings_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = bookings_api::build_with_pool(
            pool,
            shared_auth.clone(),
            RouterOptions::nested("/bookings"),
        );
        pools.push(("bookings", module.pool));
        router = router.nest("/bookings", module.router);
    }

    #[cfg(feature = "content")]
    {
        let mut cfg = content_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("CONTENT_DATABASE_URL", "content_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = content_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/content"),
        )?;
        pools.push(("content", module.pool));
        router = router.nest("/content", module.router);
    }

    #[cfg(feature = "media")]
    {
        let mut cfg = media_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("MEDIA_DATABASE_URL", "media_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = media_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/media"),
        )?;
        pools.push(("media", module.pool));
        router = router.nest("/media", module.router);
    }

    #[cfg(feature = "telemetry")]
    {
        let pool = make_pool(
            &module_db_url("TELEMETRY_DATABASE_URL", "telemetry_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = telemetry_api::build_with_pool(
            pool,
            shared_auth.clone(),
            RouterOptions::nested("/telemetry"),
        );
        pools.push(("telemetry", module.pool));
        router = router.nest("/telemetry", module.router);
    }

    #[cfg(feature = "billing")]
    {
        let mut cfg = billing_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("BILLING_DATABASE_URL", "billing_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = billing_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/billing"),
        )?;
        pools.push(("billing", module.pool));
        router = router.nest("/billing", module.router);
    }

    #[cfg(feature = "notifications")]
    {
        let mut cfg = notifications_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("NOTIFICATIONS_DATABASE_URL", "notifications_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = notifications_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/notifications"),
        )?;
        pools.push(("notifications", module.pool));
        router = router.nest("/notifications", module.router);
    }

    #[cfg(feature = "offers")]
    {
        let mut cfg = offers_api::Config::from_env();
        cfg.db_max_connections = max_conns;
        let pool = make_pool(
            &module_db_url("OFFERS_DATABASE_URL", "offers_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = offers_api::build_with_pool(
            pool,
            &cfg,
            shared_auth.clone(),
            RouterOptions::nested("/offers"),
        );
        pools.push(("offers", module.pool));
        router = router.nest("/offers", module.router);
    }

    #[cfg(feature = "inventory")]
    {
        let pool = make_pool(
            &module_db_url("INVENTORY_DATABASE_URL", "inventory_db")?,
            max_conns,
            lazy_pools,
        )
        .await?;
        let module = inventory_api::build_with_pool(
            pool,
            shared_auth.clone(),
            RouterOptions::nested("/inventory"),
        );
        pools.push(("inventory", module.pool));
        router = router.nest("/inventory", module.router);
    }

    let readiness_state = ReadinessState {
        pools: Arc::new(pools.clone()),
        modules: Arc::new(modules.clone()),
    };

    let health_routes = Router::new()
        .route("/health", get(liveness_handler))
        .route("/ready", get(readiness_handler))
        .with_state(readiness_state);

    Ok(MonolithApp {
        router: router.merge(health_routes),
        pools,
        modules,
    })
}
