use super::handlers::{
    movement_handlers, reservation_handlers, stock_handlers, warehouse_handlers,
};
use super::state::AppState;
use crate::application::use_cases::{
    BatchStockQueryCommand, CreateReservationCommand, CreateWarehouseCommand,
    RecordMovementCommand, RecordTransferCommand, ReleaseReservationCommand, SearchStockCommand,
    UpdateStockSettingsCommand, UpdateWarehouseCommand,
};
use crate::domain::models::{
    ExpireReservationsResult, MovementType, ReservationStatus, StockBatchItemQuery,
    StockBatchItemResult, StockLevel, StockMovement, StockReservation, StockSummary,
    TransferMovementsResult, Warehouse,
};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::{get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use utoipa::{OpenApi, ToSchema};
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Health status response payload.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: String,
    pub service: String,
    pub version: String,
}

/// OpenAPI documentation schema for Inventory API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        readiness_check,
        warehouse_handlers::list_warehouses,
        warehouse_handlers::create_warehouse,
        warehouse_handlers::update_warehouse,
        warehouse_handlers::delete_warehouse,
        stock_handlers::list_stock,
        stock_handlers::search_stock,
        stock_handlers::update_stock_settings,
        stock_handlers::batch_stock,
        stock_handlers::stock_summary,
        movement_handlers::record_movement,
        movement_handlers::record_transfer,
        movement_handlers::list_movements,
        movement_handlers::search_movements,
        reservation_handlers::list_reservations,
        reservation_handlers::create_reservation,
        reservation_handlers::commit_reservation,
        reservation_handlers::release_reservation,
        reservation_handlers::expire_reservations
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Warehouse>,
            ApiResponse<Vec<Warehouse>>,
            ApiResponse<StockLevel>,
            ApiResponse<Vec<StockBatchItemResult>>,
            ApiResponse<StockSummary>,
            ApiResponse<StockMovement>,
            ApiResponse<TransferMovementsResult>,
            ApiResponse<StockReservation>,
            ApiResponse<ExpireReservationsResult>,
            PaginatedApiResponse<StockLevel>,
            PaginatedApiResponse<StockMovement>,
            PaginatedApiResponse<StockReservation>,
            Warehouse,
            CreateWarehouseCommand,
            UpdateWarehouseCommand,
            StockLevel,
            StockBatchItemQuery,
            StockBatchItemResult,
            BatchStockQueryCommand,
            StockSummary,
            SearchStockCommand,
            UpdateStockSettingsCommand,
            MovementType,
            StockMovement,
            TransferMovementsResult,
            RecordMovementCommand,
            RecordTransferCommand,
            ReservationStatus,
            StockReservation,
            CreateReservationCommand,
            ReleaseReservationCommand,
            ExpireReservationsResult,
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
        (name = "Health", description = "Service liveness and readiness endpoints"),
        (name = "Warehouses", description = "Multi-warehouse catalog per tenant"),
        (name = "Stock", description = "Stock balances, batch availability, KPIs, and threshold settings"),
        (name = "Movements", description = "Append-only Kardex movements and atomic inter-warehouse transfers"),
        (name = "Reservations", description = "Temporary TTL stock reservations with commit, release, and lazy expiration")
    ),
    info(
        title = "IkedaDev Inventory API",
        version = "0.1.0",
        description = "Multi-tenant multi-warehouse stock management microservice with exact BIGINT balances, pessimistic FOR UPDATE locking, append-only Kardex ledger, TTL reservations, and batch availability lookups."
    )
)]
pub struct ApiDoc;

/// Liveness endpoint (outside feature flag guard).
#[utoipa::path(
    get,
    path = "/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service is alive", body = ApiResponse<HealthStatus>)
    )
)]
pub async fn health_check() -> ApiResponse<HealthStatus> {
    ApiResponse::ok(HealthStatus {
        status: "healthy".to_string(),
        service: "inventory-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Readiness endpoint checking PostgreSQL connectivity (outside feature flag guard).
#[utoipa::path(
    get,
    path = "/ready",
    tag = "Health",
    responses(
        (status = 200, description = "Database connection is ready", body = ApiResponse<HealthStatus>),
        (status = 503, description = "Database is unavailable")
    )
)]
pub async fn readiness_check(
    State(state): State<AppState>,
) -> (StatusCode, Json<ApiResponse<HealthStatus>>) {
    let db_ok = match &state.readiness_pool {
        Some(pool) => tokio::time::timeout(
            Duration::from_secs(2),
            sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(pool),
        )
        .await
        .is_ok_and(|res| res.is_ok()),
        None => true,
    };

    let status = if db_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        Json(ApiResponse::ok(HealthStatus {
            status: if db_ok { "ready" } else { "degraded" }.to_string(),
            service: "inventory-api".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
        })),
    )
}

/// Builds the Inventory router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds the Inventory router with explicit mounting options (standalone or nested in `ikeda-monolith`).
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
        // Warehouses
        .route(
            "/v1/warehouses",
            get(warehouse_handlers::list_warehouses).post(warehouse_handlers::create_warehouse),
        )
        .route(
            "/v1/warehouses/{id}",
            patch(warehouse_handlers::update_warehouse)
                .delete(warehouse_handlers::delete_warehouse),
        )
        // Stock
        .route("/v1/stock", get(stock_handlers::list_stock))
        .route("/v1/stock/search", post(stock_handlers::search_stock))
        .route(
            "/v1/stock/batch",
            post(stock_handlers::batch_stock).layer(DefaultBodyLimit::max(512 * 1024)),
        )
        .route("/v1/stock/summary", get(stock_handlers::stock_summary))
        .route(
            "/v1/stock/{id}/settings",
            patch(stock_handlers::update_stock_settings),
        )
        // Movements (Append-Only Kardex + Atomic Transfers)
        .route(
            "/v1/movements",
            get(movement_handlers::list_movements).post(movement_handlers::record_movement),
        )
        .route(
            "/v1/movements/transfer",
            post(movement_handlers::record_transfer),
        )
        .route(
            "/v1/movements/search",
            post(movement_handlers::search_movements),
        )
        // Reservations (TTL + Lazy Expiration)
        .route(
            "/v1/reservations",
            get(reservation_handlers::list_reservations)
                .post(reservation_handlers::create_reservation),
        )
        .route(
            "/v1/reservations/expire",
            post(reservation_handlers::expire_reservations),
        )
        .route(
            "/v1/reservations/{id}/commit",
            post(reservation_handlers::commit_reservation),
        )
        .route(
            "/v1/reservations/{id}/release",
            post(reservation_handlers::release_reservation),
        )
        .layer(require_feature_layer(&state, "inventory"));

    Router::new()
        .route("/health", get(health_check))
        .route("/ready", get(readiness_check))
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
