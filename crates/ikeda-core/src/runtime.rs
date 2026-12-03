use crate::tenant::{ApiKeyValidator, JwtValidator};
use std::sync::Arc;

/// Shared authentication validators injected into every microservice module.
///
/// In standalone mode, each microservice builds its own `SharedAuth` from environment variables.
/// In `ikeda-monolith` mode, a single `CachedApiKeyValidator` and a single `JwksJwtValidator`
/// are constructed once and cloned across all mounted service routers.
#[derive(Clone)]
pub struct SharedAuth {
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
}

impl SharedAuth {
    /// Creates a `SharedAuth` bundle with API key validation and optional JWT validation.
    #[must_use]
    pub fn new(
        api_key_validator: Arc<dyn ApiKeyValidator>,
        jwt_validator: Option<Arc<dyn JwtValidator>>,
    ) -> Self {
        Self {
            api_key_validator,
            jwt_validator,
        }
    }
}

/// Mounting options passed to a microservice's router builder.
///
/// Allows services to remain prefix-agnostic while configuring Swagger UI's
/// OpenAPI specification URL cleanly whether running standalone (`""`) or
/// nested inside `ikeda-monolith` (e.g. `"/crm"`).
#[derive(Debug, Clone, Default)]
pub struct RouterOptions {
    /// Public mount prefix (e.g. `""` for standalone, `"/crm"` for monolith).
    pub mount_prefix: String,
}

impl RouterOptions {
    /// Creates default standalone router options (empty mount prefix).
    #[must_use]
    pub fn standalone() -> Self {
        Self {
            mount_prefix: String::new(),
        }
    }

    /// Creates router options for a service mounted under `prefix` (e.g. `"/crm"`).
    #[must_use]
    pub fn nested(prefix: impl Into<String>) -> Self {
        let raw = prefix.into();
        let normalized = raw.trim_end_matches('/').to_string();
        Self {
            mount_prefix: normalized,
        }
    }

    /// Returns the public path to the service's `/openapi.json` document.
    #[must_use]
    pub fn openapi_url(&self) -> String {
        if self.mount_prefix.is_empty() {
            "/openapi.json".to_string()
        } else {
            format!("{}/openapi.json", self.mount_prefix)
        }
    }

    /// Returns the public path to the service's `/swagger-ui/` directory (used for
    /// prefix-preserving redirects from `/swagger-ui` when nested in `ikeda-monolith`).
    #[must_use]
    pub fn swagger_ui_redirect_url(&self) -> String {
        if self.mount_prefix.is_empty() {
            "/swagger-ui/".to_string()
        } else {
            format!("{}/swagger-ui/", self.mount_prefix)
        }
    }
}

/// Waits for `Ctrl+C` or `SIGTERM` (on Unix) to trigger Axum graceful shutdown.
pub async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "Failed to install Ctrl+C signal handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "Failed to install SIGTERM signal handler");
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}

/// Builds a `SharedAuth` bundle from standard environment variables for standalone services.
///
/// - Opens a lightweight `identity_db` pool when `IDENTITY_DATABASE_URL` is set (otherwise falls
///   back to `fallback_pool`) and wraps `SqlxApiKeyValidator` in `CachedApiKeyValidator`.
/// - Enables `JwksJwtValidator` when `JWKS_URI` (or `JWKS_URL`) and `JWT_ISSUER` are set.
#[cfg(feature = "sqlx")]
pub async fn shared_auth_from_env(
    fallback_pool: sqlx::PgPool,
    service_name: &str,
) -> Result<SharedAuth, crate::error::AppError> {
    use crate::tenant::{CachedApiKeyValidator, JwksConfig, JwksJwtValidator, SqlxApiKeyValidator};
    use sqlx::postgres::PgPoolOptions;
    use std::time::Duration;

    let identity_pool = match std::env::var("IDENTITY_DATABASE_URL") {
        Ok(url) if !url.trim().is_empty() => {
            let id_pool = PgPoolOptions::new()
                .max_connections(3)
                .min_connections(1)
                .acquire_timeout(Duration::from_secs(10))
                .connect(&url)
                .await
                .map_err(|e| {
                    crate::error::AppError::DatabaseError(format!(
                        "Failed to connect to IDENTITY_DATABASE_URL: {e}"
                    ))
                })?;
            tracing::info!(
                service = service_name,
                "Dedicated identity_db pool established for API key validation."
            );
            id_pool
        }
        _ => {
            tracing::warn!(
                service = service_name,
                "IDENTITY_DATABASE_URL not set; falling back to primary DATABASE_URL for API key validation."
            );
            fallback_pool
        }
    };

    let api_key_validator: Arc<dyn ApiKeyValidator> = Arc::new(CachedApiKeyValidator::new(
        SqlxApiKeyValidator::new(identity_pool),
    ));

    let jwks_uri_env = std::env::var("JWKS_URI").or_else(|_| std::env::var("JWKS_URL"));
    let jwt_issuer = std::env::var("JWT_ISSUER")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "ikeda-identity".to_string());

    let jwt_validator: Option<Arc<dyn JwtValidator>> = if let Ok(jwks_uri) = jwks_uri_env {
        if !jwks_uri.trim().is_empty() {
            let mut jwks_config = JwksConfig::new(jwks_uri, jwt_issuer);
            if let Ok(aud) = std::env::var("JWT_AUDIENCE") {
                if !aud.trim().is_empty() {
                    jwks_config = jwks_config.with_audience(aud);
                }
            }
            let validator = JwksJwtValidator::new(jwks_config)?;
            tracing::info!(
                service = service_name,
                "Native RS256 JWKS JWT validator enabled."
            );
            Some(Arc::new(validator))
        } else {
            None
        }
    } else {
        None
    };

    Ok(SharedAuth::new(api_key_validator, jwt_validator))
}
