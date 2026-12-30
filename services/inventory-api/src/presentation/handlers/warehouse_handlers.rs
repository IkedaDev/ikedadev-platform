use crate::application::rbac::{require_inventory_manage, require_inventory_read};
use crate::application::use_cases::{
    CreateWarehouseCommand, CreateWarehouseUseCase, DeleteWarehouseUseCase, ListWarehousesUseCase,
    UpdateWarehouseCommand, UpdateWarehouseUseCase,
};
use crate::domain::models::Warehouse;
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::TenantContext;
use uuid::Uuid;

#[utoipa::path(
    get,
    path = "/v1/warehouses",
    tag = "Warehouses",
    responses(
        (status = 200, description = "List of tenant warehouses", body = ApiResponse<Vec<Warehouse>>),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn list_warehouses(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = ListWarehousesUseCase::new(state.warehouse_repo.clone());
    let rows = uc.execute(tenant.tenant_id).await?;
    Ok(Json(ApiResponse::ok(rows)))
}

#[utoipa::path(
    post,
    path = "/v1/warehouses",
    tag = "Warehouses",
    request_body = CreateWarehouseCommand,
    responses(
        (status = 201, description = "Warehouse created", body = ApiResponse<Warehouse>),
        (status = 403, description = "Requires inventory:manage or tenant:admin"),
        (status = 409, description = "Duplicate warehouse code"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn create_warehouse(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<CreateWarehouseCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_manage(&tenant)?;
    let uc = CreateWarehouseUseCase::new(state.warehouse_repo.clone());
    let created = uc.execute(tenant.tenant_id, cmd).await?;
    Ok((StatusCode::CREATED, Json(ApiResponse::ok(created))))
}

#[utoipa::path(
    patch,
    path = "/v1/warehouses/{id}",
    tag = "Warehouses",
    params(("id" = Uuid, Path, description = "Warehouse ID")),
    request_body = UpdateWarehouseCommand,
    responses(
        (status = 200, description = "Warehouse updated", body = ApiResponse<Warehouse>),
        (status = 403, description = "Requires inventory:manage or tenant:admin"),
        (status = 404, description = "Warehouse not found"),
        (status = 409, description = "Duplicate warehouse code")
    )
)]
pub async fn update_warehouse(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateWarehouseCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_manage(&tenant)?;
    let uc = UpdateWarehouseUseCase::new(state.warehouse_repo.clone());
    let updated = uc.execute(tenant.tenant_id, id, cmd).await?;
    Ok(Json(ApiResponse::ok(updated)))
}

#[utoipa::path(
    delete,
    path = "/v1/warehouses/{id}",
    tag = "Warehouses",
    params(("id" = Uuid, Path, description = "Warehouse ID")),
    responses(
        (status = 204, description = "Warehouse soft-deleted"),
        (status = 403, description = "Requires inventory:manage or tenant:admin"),
        (status = 404, description = "Warehouse not found"),
        (status = 409, description = "Warehouse has non-zero stock or active reservations")
    )
)]
pub async fn delete_warehouse(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_manage(&tenant)?;
    let uc = DeleteWarehouseUseCase::new(state.warehouse_repo.clone());
    uc.execute(tenant.tenant_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
