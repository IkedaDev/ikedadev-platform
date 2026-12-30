use super::extract_idempotency_key;
use crate::application::rbac::{
    require_inventory_manage, require_inventory_read, require_inventory_write,
};
use crate::application::use_cases::{
    ListMovementsUseCase, RecordMovementCommand, RecordMovementUseCase, RecordTransferCommand,
    RecordTransferUseCase, SearchMovementsUseCase,
};
use crate::domain::models::{MovementType, StockMovement, TransferMovementsResult};
use crate::domain::repositories::ListMovementsFilter;
use crate::presentation::state::AppState;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::response::{ApiResponse, PaginatedApiResponse};
use ikeda_core::tenant::TenantContext;
use serde::Deserialize;
use utoipa::IntoParams;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize, IntoParams)]
pub struct ListMovementsQuery {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub movement_type: Option<MovementType>,
    pub page: Option<u32>,
    pub limit: Option<u32>,
}

#[utoipa::path(
    post,
    path = "/v1/movements",
    tag = "Movements",
    request_body = RecordMovementCommand,
    responses(
        (status = 201, description = "Stock movement recorded", body = ApiResponse<StockMovement>),
        (status = 200, description = "Idempotent replay of existing movement", body = ApiResponse<StockMovement>),
        (status = 400, description = "Missing Idempotency-Key header"),
        (status = 403, description = "Insufficient scope (IN/OUT need inventory:write; ADJUSTMENT needs inventory:manage)"),
        (status = 404, description = "Warehouse not found"),
        (status = 409, description = "Insufficient available stock or Idempotency-Key payload conflict"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn record_movement(
    State(state): State<AppState>,
    tenant: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<RecordMovementCommand>,
) -> Result<impl IntoResponse, AppError> {
    if cmd.movement_type == MovementType::Adjustment {
        require_inventory_manage(&tenant)?;
    } else {
        require_inventory_write(&tenant)?;
    }

    let idempotency_key = extract_idempotency_key(&headers)?;
    let uc = RecordMovementUseCase::new(state.movement_repo.clone());
    let (movement, replayed) = uc
        .execute(tenant.tenant_id, tenant.user_id, &idempotency_key, cmd)
        .await?;

    let status = if replayed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(ApiResponse::ok(movement))))
}

#[utoipa::path(
    post,
    path = "/v1/movements/transfer",
    tag = "Movements",
    request_body = RecordTransferCommand,
    responses(
        (status = 201, description = "Atomic warehouse transfer recorded", body = ApiResponse<TransferMovementsResult>),
        (status = 200, description = "Idempotent replay of existing transfer", body = ApiResponse<TransferMovementsResult>),
        (status = 400, description = "Missing Idempotency-Key header"),
        (status = 403, description = "Requires inventory:manage or tenant:admin"),
        (status = 404, description = "Source or destination warehouse not found"),
        (status = 409, description = "Insufficient available stock in source warehouse or Idempotency-Key payload conflict"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn record_transfer(
    State(state): State<AppState>,
    tenant: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<RecordTransferCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_manage(&tenant)?;
    let idempotency_key = extract_idempotency_key(&headers)?;
    let uc = RecordTransferUseCase::new(state.movement_repo.clone());
    let (result, replayed) = uc
        .execute(tenant.tenant_id, tenant.user_id, &idempotency_key, cmd)
        .await?;

    let status = if replayed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(ApiResponse::ok(result))))
}

#[utoipa::path(
    get,
    path = "/v1/movements",
    tag = "Movements",
    params(ListMovementsQuery),
    responses(
        (status = 200, description = "Paginated Kardex ledger", body = PaginatedApiResponse<StockMovement>),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn list_movements(
    State(state): State<AppState>,
    tenant: TenantContext,
    Query(query): Query<ListMovementsQuery>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = ListMovementsUseCase::new(state.movement_repo.clone());
    let page = uc
        .execute(
            tenant.tenant_id,
            ListMovementsFilter {
                warehouse_id: query.warehouse_id,
                catalog_item_id: query.catalog_item_id,
                variant_id: query.variant_id,
                movement_type: query.movement_type,
                page: query.page.unwrap_or(1),
                limit: query.limit.unwrap_or(20),
            },
        )
        .await?;
    Ok(Json(page))
}

#[utoipa::path(
    post,
    path = "/v1/movements/search",
    tag = "Movements",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated Kardex search results", body = PaginatedApiResponse<StockMovement>),
        (status = 400, description = "Invalid Criteria"),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn search_movements(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = SearchMovementsUseCase::new(state.movement_repo.clone());
    let page = uc.execute(tenant.tenant_id, criteria).await?;
    Ok(Json(page))
}
