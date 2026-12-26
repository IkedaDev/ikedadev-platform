use crate::application::use_cases::invoice_use_cases::CreateInvoiceCommand;
use crate::domain::models::{BillingSummary, Invoice};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::{ApiResponse, AppError, Criteria, PaginatedApiResponse, TenantContext};
use serde::Deserialize;
use utoipa::IntoParams;
use uuid::Uuid;

#[derive(Debug, Deserialize, IntoParams)]
pub struct BillingSummaryQuery {
    /// Optional calendar month in `YYYY-MM` format (defaults to current UTC month).
    pub month: Option<String>,
}

fn extract_idempotency_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

#[utoipa::path(
    post,
    path = "/v1/invoices",
    tag = "Invoices",
    request_body = CreateInvoiceCommand,
    responses(
        (status = 201, description = "Invoice created with frozen snapshots", body = ApiResponse<Invoice>)
    )
)]
pub async fn create_invoice(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<CreateInvoiceCommand>,
) -> Result<(StatusCode, ApiResponse<Invoice>), AppError> {
    let created = state
        .invoice_uc
        .create(&ctx, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    get,
    path = "/v1/invoices/{id}",
    tag = "Invoices",
    params(("id" = Uuid, Path, description = "Invoice ID")),
    responses(
        (status = 200, description = "Invoice found", body = ApiResponse<Invoice>)
    )
)]
pub async fn get_invoice(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Invoice>, AppError> {
    let inv = state.invoice_uc.get_by_id(&ctx, id).await?;
    Ok(ApiResponse::ok(inv))
}

#[utoipa::path(
    post,
    path = "/v1/invoices/search",
    tag = "Invoices",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated invoices search", body = PaginatedApiResponse<Invoice>)
    )
)]
pub async fn search_invoices(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<PaginatedApiResponse<Invoice>, AppError> {
    let pagination = criteria.pagination.unwrap_or_default();
    let (items, total) = state.invoice_uc.search(&ctx, criteria).await?;
    Ok(PaginatedApiResponse::new(
        items,
        pagination.page.max(1),
        pagination.sql_limit(),
        total,
    ))
}

#[utoipa::path(
    post,
    path = "/v1/invoices/{id}/void",
    tag = "Invoices",
    params(("id" = Uuid, Path, description = "Invoice ID")),
    responses(
        (status = 200, description = "Invoice voided", body = ApiResponse<Invoice>)
    )
)]
pub async fn void_invoice(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Invoice>, AppError> {
    let inv = state.invoice_uc.void_invoice(&ctx, id).await?;
    Ok(ApiResponse::ok(inv))
}

#[utoipa::path(
    get,
    path = "/v1/billing/summary",
    tag = "Invoices",
    params(BillingSummaryQuery),
    responses(
        (status = 200, description = "Multi-currency financial KPI summary for end-customer billing", body = ApiResponse<BillingSummary>)
    )
)]
pub async fn get_billing_summary(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<BillingSummaryQuery>,
) -> Result<ApiResponse<BillingSummary>, AppError> {
    let summary = state
        .invoice_uc
        .get_summary(&ctx, query.month.as_deref())
        .await?;
    Ok(ApiResponse::ok(summary))
}
