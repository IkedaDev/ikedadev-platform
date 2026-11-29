use ikeda_core::observability::{http_trace_layer, init_tracing, request_id_layer};
use ikeda_core::runtime::{shared_auth_from_env, shutdown_signal};
use ikeda_core::RouterOptions;
use std::net::SocketAddr;
use telemetry_api::{infrastructure, Config};
use tower_http::cors::{Any, CorsLayer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    init_tracing("telemetry-api");

    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8085);
    let addr: SocketAddr = format!("{host}:{port}").parse()?;

    tracing::info!(%addr, "Initializing IkedaDev Telemetry API...");

    let cfg = Config::from_env();
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    let auth = shared_auth_from_env(pool.clone(), "telemetry-api").await?;
    let module = telemetry_api::build_with_pool(pool, auth, RouterOptions::standalone());

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = module
        .router
        .layer(cors)
        .layer(http_trace_layer("telemetry-api"))
        .layer(request_id_layer());

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "Telemetry API listening. Swagger UI at http://{addr}/swagger-ui");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    module.pool.close().await;
    tracing::info!("Telemetry API shut down gracefully.");
    Ok(())
}
