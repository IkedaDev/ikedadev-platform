use crate::application::rbac::{require_inventory_manage, require_inventory_read};
use crate::application::use_cases::{
    BatchStockQueryCommand, GetStockBatchUseCase, GetStockSummaryUseCase, ListStockUseCase,
    SearchStockCommand, SearchStockUseCase, UpdateStockSettingsCommand, UpdateStockSettingsUseCase,
};
use crate::domain::models::{StockBatchItemResult, StockLevel, StockSummary};
use crate::domain::repositories::ListStockFilter;
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, Query, State},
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
pub struct ListStockQuery {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    #[serde(default)]
    pub low_stock_only: bool,
    #[serde(default)]
    pub out_of_stock_only: bool,
    pub page: Option<u32>,
    pub limit: Option<u32>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
pub struct StockSummaryQuery {
    pub warehouse_id: Option<Uuid>,
}

#[utoipa::path(
    get,
    path = "/v1/stock",
    tag = "Stock",
    params(ListStockQuery),
    responses(
        (status = 200, description = "Paginated stock levels", body = PaginatedApiResponse<StockLevel>),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn list_stock(
    State(state): State<AppState>,
    tenant: TenantContext,
    Query(query): Query<ListStockQuery>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = ListStockUseCase::new(state.stock_repo.clone());
    let page = uc
        .execute(
            tenant.tenant_id,
            ListStockFilter {
                warehouse_id: query.warehouse_id,
                catalog_item_id: query.catalog_item_id,
                variant_id: query.variant_id,
                low_stock_only: query.low_stock_only,
                out_of_stock_only: query.out_of_stock_only,
                page: query.page.unwrap_or(1),
                limit: query.limit.unwrap_or(20),
            },
        )
        .await?;
    Ok(Json(page))
}

#[utoipa::path(
    post,
    path = "/v1/stock/search",
    tag = "Stock",
    request_body = SearchStockCommand,
    responses(
        (status = 200, description = "Paginated stock search results", body = PaginatedApiResponse<StockLevel>),
        (status = 400, description = "Invalid Criteria"),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn search_stock(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<SearchStockCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = SearchStockUseCase::new(state.stock_repo.clone());
    let page = uc.execute(tenant.tenant_id, cmd).await?;
    Ok(Json(page))
}

#[utoipa::path(
    patch,
    path = "/v1/stock/{id}/settings",
    tag = "Stock",
    params(("id" = Uuid, Path, description = "Stock level ID")),
    request_body = UpdateStockSettingsCommand,
    responses(
        (status = 200, description = "Updated stock level settings", body = ApiResponse<StockLevel>),
        (status = 403, description = "Requires inventory:manage or tenant:admin"),
        (status = 404, description = "Stock level not found"),
        (status = 409, description = "Cannot disable backorder while on_hand < reserved")
    )
)]
pub async fn update_stock_settings(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateStockSettingsCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_manage(&tenant)?;
    let uc = UpdateStockSettingsUseCase::new(state.stock_repo.clone());
    let updated = uc.execute(tenant.tenant_id, id, cmd).await?;
    Ok(Json(ApiResponse::ok(updated)))
}

#[utoipa::path(
    post,
    path = "/v1/stock/batch",
    tag = "Stock",
    request_body = BatchStockQueryCommand,
    responses(
        (status = 200, description = "Batch stock availability for up to 200 items", body = ApiResponse<Vec<StockBatchItemResult>>),
        (status = 403, description = "Forbidden or module disabled"),
        (status = 404, description = "Specified warehouse not found"),
        (status = 422, description = "Invalid batch size (> 200) or UUID")
    )
)]
pub async fn batch_stock(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<BatchStockQueryCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = GetStockBatchUseCase::new(state.stock_repo.clone());
    let results = uc.execute(tenant.tenant_id, cmd).await?;
    Ok(Json(ApiResponse::ok(results)))
}

#[utoipa::path(
    get,
    path = "/v1/stock/summary",
    tag = "Stock",
    params(StockSummaryQuery),
    responses(
        (status = 200, description = "Aggregated inventory KPIs", body = ApiResponse<StockSummary>),
        (status = 403, description = "Forbidden or module disabled")
    )
)]
pub async fn stock_summary(
    State(state): State<AppState>,
    tenant: TenantContext,
    Query(query): Query<StockSummaryQuery>,
) -> Result<impl IntoResponse, AppError> {
    require_inventory_read(&tenant)?;
    let uc = GetStockSummaryUseCase::new(state.stock_repo.clone());
    let summary = uc.execute(tenant.tenant_id, query.warehouse_id).await?;
    Ok(Json(ApiResponse::ok(summary)))
}
