use identity_api::Config;
use ikeda_core::observability::{http_trace_layer, init_tracing, request_id_layer};
use ikeda_core::runtime::shutdown_signal;
use ikeda_core::RouterOptions;
use std::net::SocketAddr;
use tower_http::cors::{Any, CorsLayer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    init_tracing("identity-api");

    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8082);
    let addr: SocketAddr = format!("{host}:{port}").parse()?;

    tracing::info!(%addr, "Initializing IkedaDev Identity API (Native Auth RS256/JWKS)...");

    let cfg = Config::from_env();
    let module = identity_api::build(cfg, None, RouterOptions::standalone()).await?;

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = module
        .router
        .layer(cors)
        .layer(http_trace_layer("identity-api"))
        .layer(request_id_layer());

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "Identity API listening. Swagger UI at http://{addr}/swagger-ui");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;

    module.pool.close().await;
    tracing::info!("Identity API shut down gracefully.");
    Ok(())
}
