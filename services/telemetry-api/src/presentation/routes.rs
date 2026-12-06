use super::handlers::{
    get_client_timeline, get_metrics_summary, health_check, ingest_batch_events, ingest_event,
    search_events,
};
use super::openapi::ApiDoc;
use super::state::AppState;
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use utoipa::OpenApi;
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Builds and configures the Telemetry presentation router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds and configures the Telemetry presentation router with explicit mounting options.
pub fn build_router(state: AppState, opts: RouterOptions) -> Router {
    let mut openapi = ApiDoc::openapi();
    if !opts.mount_prefix.is_empty() {
        openapi.servers = Some(vec![utoipa::openapi::Server::new(
            opts.mount_prefix.clone(),
        )]);
    }
    let openapi_url = opts.openapi_url();
    let swagger_redirect = opts.swagger_ui_redirect_url();

    let protected = Router::new()
        .route("/v1/events", post(ingest_event))
        .route(
            "/v1/events/batch",
            post(ingest_batch_events).layer(DefaultBodyLimit::max(512 * 1024)),
        )
        .route("/v1/events/search", post(search_events))
        .route("/v1/clients/{client_id}/timeline", get(get_client_timeline))
        .route("/v1/metrics/summary", post(get_metrics_summary))
        .layer(require_feature_layer(&state, "telemetry"));

    Router::new()
        .route("/health", get(health_check))
        .merge(protected)
        .route("/openapi.json", get(move || async move { Json(openapi) }))
        .route(
            "/swagger-ui",
            get(move || async move { axum::response::Redirect::to(&swagger_redirect) }),
        )
        .nest(
            "/swagger-ui/",
            Router::from(SwaggerUi::new("/").config(SwaggerConfig::from(openapi_url))),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(state)
}
