use crate::application::use_cases::{get_email_delivery, search_email_deliveries};
use crate::domain::models::{EmailDelivery, NotificationScope};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    Json,
};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::{ApiResponse, PaginatedApiResponse, PaginationMeta};
use uuid::Uuid;

#[utoipa::path(
    post,
    path = "/v1/deliveries/search",
    tag = "Tenant Deliveries",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated tenant email deliveries", body = PaginatedApiResponse<EmailDelivery>)
    )
)]
pub async fn search_tenant_deliveries(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<PaginatedApiResponse<EmailDelivery>, AppError> {
    let pagination = criteria.pagination.unwrap_or_default();
    let page = pagination.page;
    let limit = pagination.limit;
    let (items, total) = search_email_deliveries(
        &ctx,
        NotificationScope::Tenant,
        criteria,
        &state.delivery_repo,
    )
    .await?;
    Ok(PaginatedApiResponse::with_pagination(
        items,
        PaginationMeta::new(page, limit, total.max(0) as u64),
    ))
}

#[utoipa::path(
    get,
    path = "/v1/deliveries/{id}",
    tag = "Tenant Deliveries",
    params(("id" = Uuid, Path, description = "Delivery UUID")),
    responses(
        (status = 200, description = "Tenant email delivery details", body = ApiResponse<EmailDelivery>)
    )
)]
pub async fn get_tenant_delivery(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<EmailDelivery>, AppError> {
    let delivery =
        get_email_delivery(&ctx, NotificationScope::Tenant, id, &state.delivery_repo).await?;
    Ok(ApiResponse::ok(delivery))
}

#[utoipa::path(
    post,
    path = "/v1/platform/deliveries/search",
    tag = "Platform Email",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated platform email deliveries", body = PaginatedApiResponse<EmailDelivery>)
    )
)]
pub async fn search_platform_deliveries(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<PaginatedApiResponse<EmailDelivery>, AppError> {
    let pagination = criteria.pagination.unwrap_or_default();
    let page = pagination.page;
    let limit = pagination.limit;
    let (items, total) = search_email_deliveries(
        &ctx,
        NotificationScope::Platform,
        criteria,
        &state.delivery_repo,
    )
    .await?;
    Ok(PaginatedApiResponse::with_pagination(
        items,
        PaginationMeta::new(page, limit, total.max(0) as u64),
    ))
}
