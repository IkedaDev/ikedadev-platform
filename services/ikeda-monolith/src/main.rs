use ikeda_core::observability::{http_trace_layer, init_tracing, request_id_layer};
use ikeda_core::runtime::shutdown_signal;
use std::net::SocketAddr;
use tower_http::cors::{Any, CorsLayer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    init_tracing("ikeda-monolith");

    if ikeda_monolith::migrate::parse_cli_mode(std::env::args())?
        == ikeda_monolith::migrate::CliMode::MigrateOnly
    {
        ikeda_monolith::migrate::run_all_migrations().await?;
        return Ok(());
    }

    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let addr: SocketAddr = format!("{host}:{port}").parse()?;

    let monolith = ikeda_monolith::build_from_env(false).await?;
    tracing::info!(
        %addr,
        modules = ?monolith.modules,
        "IkedaDev Modular Monolith initialized."
    );

    let is_prod = std::env::var("APP_ENV").ok().is_some_and(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "production" | "prod"
        )
    });
    let cors = match std::env::var("CORS_ALLOWED_ORIGINS")
        .ok()
        .filter(|v| !v.trim().is_empty())
    {
        Some(raw) if raw.trim() != "*" => {
            let mut origins = Vec::new();
            for entry in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                match entry.parse::<axum::http::HeaderValue>() {
                    Ok(val) => origins.push(val),
                    Err(_) => {
                        tracing::warn!(origin = %entry, "Ignoring malformed CORS_ALLOWED_ORIGINS entry");
                    }
                }
            }
            if origins.is_empty() {
                tracing::warn!(
                    "CORS_ALLOWED_ORIGINS parsed to zero valid origins; all cross-origin browser requests will be denied"
                );
            }
            CorsLayer::new()
                .allow_origin(origins)
                .allow_methods(Any)
                .allow_headers(Any)
        }
        _ => {
            if is_prod {
                tracing::warn!(
                    "CORS_ALLOWED_ORIGINS is unset or '*' in production; allowing any origin"
                );
            }
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any)
        }
    };

    let app = monolith
        .router
        .layer(cors)
        .layer(http_trace_layer("ikeda-monolith"))
        .layer(request_id_layer());

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "ikeda-monolith listening.");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;

    for (name, pool) in monolith.pools {
        tracing::debug!(module = name, "Closing PostgreSQL pool.");
        pool.close().await;
    }

    tracing::info!("ikeda-monolith shut down gracefully.");
    Ok(())
}
