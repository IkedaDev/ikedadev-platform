use super::extract_idempotency_key;
use crate::application::rbac::{require_inventory_read, require_inventory_write};
use crate::application::use_cases::{
    CommitReservationUseCase, CreateReservationCommand, CreateReservationUseCase,
    ExpireReservationsUseCase, ListReservationsUseCase, ReleaseReservationCommand,
    ReleaseReservationUseCase,
};
use crate::domain::models::{ExpireReservationsResult, ReservationStatus, StockReservation};
use crate::domain::repositories::ListReservationsFilter;
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::{ApiResponse, PaginatedApiResponse};
use ikeda_core::tenant::TenantContext;
use serde::Deserialize;
use utoipa::IntoParams;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize, IntoParams)]
pub struct ListReservationsQuery {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub status: Option<ReservationStatus>,
    pub page: Option<u32>,
    pub limit: Option<u32>,
}

#[utoipa::path(
    get,
    path = "/v1/reservations",
    tag = "Reservations",
    params(ListReservationsQuery),
    responses(
        (status = 200, description = "Paginated stock reservations", body = PaginatedApiResponse<StockReservation>),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn list_reservations(
    State(state): State<AppState>,
    tenant: TenantContext,
    Query(query): Query<ListReservationsQuery>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = ListReservationsUseCase::new(state.reservation_repo.clone());
    let page = uc
        .execute(
            tenant.tenant_id,
            ListReservationsFilter {
                warehouse_id: query.warehouse_id,
                catalog_item_id: query.catalog_item_id,
                variant_id: query.variant_id,
                status: query.status,
                page: query.page.unwrap_or(1),
                limit: query.limit.unwrap_or(20),
            },
        )
        .await?;
    Ok(Json(page))
}

#[utoipa::path(
    post,
    path = "/v1/reservations",
    tag = "Reservations",
    request_body = CreateReservationCommand,
    responses(
        (status = 201, description = "Stock reservation created", body = ApiResponse<StockReservation>),
        (status = 200, description = "Idempotent replay of existing reservation", body = ApiResponse<StockReservation>),
        (status = 400, description = "Missing Idempotency-Key header"),
        (status = 403, description = "Requires inventory:write"),
        (status = 404, description = "Warehouse not found"),
        (status = 409, description = "Insufficient available stock or Idempotency-Key payload conflict"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn create_reservation(
    State(state): State<AppState>,
    tenant: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<CreateReservationCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_write(&tenant)?;
    let idempotency_key = extract_idempotency_key(&headers)?;
    let uc = CreateReservationUseCase::new(state.reservation_repo.clone());
    let (reservation, replayed) = uc
        .execute(tenant.tenant_id, tenant.user_id, &idempotency_key, cmd)
        .await?;

    let status = if replayed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(ApiResponse::ok(reservation))))
}

#[utoipa::path(
    post,
    path = "/v1/reservations/{id}/commit",
    tag = "Reservations",
    params(("id" = Uuid, Path, description = "Reservation ID")),
    responses(
        (status = 200, description = "Reservation committed (on_hand and reserved deducted)", body = ApiResponse<StockReservation>),
        (status = 403, description = "Requires inventory:write"),
        (status = 404, description = "Reservation not found"),
        (status = 409, description = "Reservation already committed, released, or expired")
    )
)]
pub async fn commit_reservation(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_write(&tenant)?;
    let uc = CommitReservationUseCase::new(state.reservation_repo.clone());
    let committed = uc.execute(tenant.tenant_id, id, tenant.user_id).await?;
    Ok(Json(ApiResponse::ok(committed)))
}

#[utoipa::path(
    post,
    path = "/v1/reservations/{id}/release",
    tag = "Reservations",
    params(("id" = Uuid, Path, description = "Reservation ID")),
    request_body(content = Option<ReleaseReservationCommand>, description = "Optional release reason"),
    responses(
        (status = 200, description = "Reservation released (available balance restored)", body = ApiResponse<StockReservation>),
        (status = 403, description = "Requires inventory:write"),
        (status = 404, description = "Reservation not found"),
        (status = 409, description = "Reservation already committed, released, or expired")
    )
)]
pub async fn release_reservation(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    body: Option<Json<ReleaseReservationCommand>>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_write(&tenant)?;
    let cmd = body.map(|Json(b)| b).unwrap_or_default();
    let uc = ReleaseReservationUseCase::new(state.reservation_repo.clone());
    let released = uc
        .execute(tenant.tenant_id, id, tenant.user_id, cmd)
        .await?;
    Ok(Json(ApiResponse::ok(released)))
}

#[utoipa::path(
    post,
    path = "/v1/reservations/expire",
    tag = "Reservations",
    responses(
        (status = 200, description = "Expired overdue reservations cleaned up", body = ApiResponse<ExpireReservationsResult>),
        (status = 403, description = "Requires inventory:write")
    )
)]
pub async fn expire_reservations(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_write(&tenant)?;
    let uc = ExpireReservationsUseCase::new(state.reservation_repo.clone());
    let summary = uc.execute(tenant.tenant_id).await?;
    Ok(Json(ApiResponse::ok(summary)))
}
