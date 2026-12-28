use ikeda_core::observability::{http_trace_layer, init_tracing, request_id_layer};
use ikeda_core::runtime::{shared_auth_from_env, shutdown_signal};
use ikeda_core::RouterOptions;
use inventory_api::{infrastructure, Config};
use std::net::SocketAddr;
use tower_http::cors::{Any, CorsLayer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    init_tracing("inventory-api");

    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8091);
    let addr: SocketAddr = format!("{host}:{port}").parse()?;

    tracing::info!(%addr, "Initializing IkedaDev Inventory API...");

    let cfg = Config::from_env();
    let pool = infrastructure::create_pool(&infrastructure::DatabaseConfig {
        url: cfg.database_url.clone(),
        max_connections: cfg.db_max_connections,
        ..Default::default()
    })
    .await?;
    let auth = shared_auth_from_env(pool.clone(), "inventory-api").await?;
    let module = inventory_api::build_with_pool(pool, auth, RouterOptions::standalone());

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = module
        .router
        .layer(cors)
        .layer(http_trace_layer("inventory-api"))
        .layer(request_id_layer());

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "Inventory API listening. Swagger UI at http://{addr}/swagger-ui");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    module.pool.close().await;
    tracing::info!("Inventory API shut down gracefully.");
    Ok(())
}
