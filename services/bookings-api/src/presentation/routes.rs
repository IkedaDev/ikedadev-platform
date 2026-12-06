use super::booking_handlers::{self, *};
use super::state::AppState;
use crate::application::use_cases::{
    CreateBookingCommand, TransitionBookingStatusCommand, UpdateBookingCommand,
};
use crate::domain::models::{Booking, BookingItem, BookingStatus};
use crate::domain::services::BookingItemInput;
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use serde::{Deserialize, Serialize};
use utoipa::{OpenApi, ToSchema};
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Health status response payload.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: String,
    pub service: String,
    pub version: String,
}

/// OpenAPI documentation schema definition for Bookings API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        booking_handlers::create_booking,
        booking_handlers::get_booking,
        booking_handlers::patch_booking,
        booking_handlers::transition_booking_status,
        booking_handlers::delete_booking,
        booking_handlers::search_bookings
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Booking>,
            PaginatedApiResponse<Booking>,
            Booking,
            BookingItem,
            BookingStatus,
            BookingItemInput,
            CreateBookingCommand,
            UpdateBookingCommand,
            TransitionBookingStatusCommand,
            Criteria,
            FilterCondition,
            FilterGroup,
            FilterRule,
            FilterOperator,
            OrderBy,
            OrderDirection,
            Pagination,
            PaginationMeta
        )
    ),
    tags(
        (name = "Health", description = "Service lifecycle and readiness endpoints"),
        (name = "Bookings", description = "Multi-tenant domain-agnostic bookings with frozen snapshots, state machine, idempotency and Criteria search")
    ),
    info(
        title = "IkedaDev Bookings API",
        version = "0.1.0",
        description = "Multi-tenant commercial bookings service with frozen line-item snapshots, strict lifecycle state machine, transactional idempotency, PostgreSQL RLS, and dynamic Criteria search."
    )
)]
pub struct ApiDoc;

/// Health check endpoint.
#[utoipa::path(
    get,
    path = "/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service is operational", body = ApiResponse<HealthStatus>)
    )
)]
pub async fn health_check() -> ApiResponse<HealthStatus> {
    ApiResponse::ok(HealthStatus {
        status: "healthy".to_string(),
        service: "bookings-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds and configures the Bookings presentation router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds and configures the Bookings presentation router with explicit mounting options.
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
        .route("/v1/bookings", post(create_booking))
        .route("/v1/bookings/search", post(search_bookings))
        .route(
            "/v1/bookings/{id}",
            get(get_booking).patch(patch_booking).delete(delete_booking),
        )
        .route("/v1/bookings/{id}/status", patch(transition_booking_status))
        .layer(require_feature_layer(&state, "bookings"));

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
