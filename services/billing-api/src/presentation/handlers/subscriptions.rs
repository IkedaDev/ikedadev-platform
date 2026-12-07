use crate::application::use_cases::subscription_use_cases::{
    CancelSubscriptionCommand, CreateSubscriptionCommand, ProcessDueCommand, ProcessDueResult,
};
use crate::domain::models::{Subscription, SubscriptionLifecycleEvent};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::{ApiResponse, AppError, Criteria, PaginatedApiResponse, TenantContext};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct ExpiringSoonQuery {
    pub within_days: Option<i64>,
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
    path = "/v1/subscriptions",
    tag = "Subscriptions",
    request_body = CreateSubscriptionCommand,
    responses(
        (status = 201, description = "Customer subscription created", body = ApiResponse<Subscription>)
    )
)]
pub async fn create_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<CreateSubscriptionCommand>,
) -> Result<(StatusCode, ApiResponse<Subscription>), AppError> {
    let created = state
        .subscription_uc
        .create(&ctx, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    get,
    path = "/v1/subscriptions/{id}",
    tag = "Subscriptions",
    params(("id" = Uuid, Path, description = "Subscription ID")),
    responses(
        (status = 200, description = "Subscription found", body = ApiResponse<Subscription>)
    )
)]
pub async fn get_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Subscription>, AppError> {
    let sub = state.subscription_uc.get_by_id(&ctx, id).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    post,
    path = "/v1/subscriptions/search",
    tag = "Subscriptions",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated subscriptions search", body = PaginatedApiResponse<Subscription>)
    )
)]
pub async fn search_subscriptions(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<PaginatedApiResponse<Subscription>, AppError> {
    let pagination = criteria.pagination.unwrap_or_default();
    let (items, total) = state.subscription_uc.search(&ctx, criteria).await?;
    Ok(PaginatedApiResponse::new(
        items,
        pagination.page.max(1),
        pagination.sql_limit(),
        total,
    ))
}

#[utoipa::path(
    post,
    path = "/v1/subscriptions/{id}/pause",
    tag = "Subscriptions",
    params(("id" = Uuid, Path, description = "Subscription ID")),
    responses(
        (status = 200, description = "Subscription paused", body = ApiResponse<Subscription>)
    )
)]
pub async fn pause_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Subscription>, AppError> {
    let sub = state.subscription_uc.pause(&ctx, id).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    post,
    path = "/v1/subscriptions/{id}/resume",
    tag = "Subscriptions",
    params(("id" = Uuid, Path, description = "Subscription ID")),
    responses(
        (status = 200, description = "Subscription resumed", body = ApiResponse<Subscription>)
    )
)]
pub async fn resume_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Subscription>, AppError> {
    let sub = state.subscription_uc.resume(&ctx, id).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    post,
    path = "/v1/subscriptions/{id}/cancel",
    tag = "Subscriptions",
    params(("id" = Uuid, Path, description = "Subscription ID")),
    request_body = CancelSubscriptionCommand,
    responses(
        (status = 200, description = "Subscription canceled", body = ApiResponse<Subscription>)
    )
)]
pub async fn cancel_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<CancelSubscriptionCommand>,
) -> Result<ApiResponse<Subscription>, AppError> {
    let sub = state.subscription_uc.cancel(&ctx, id, cmd).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    post,
    path = "/v1/subscriptions/process-due",
    tag = "Subscriptions",
    request_body = ProcessDueCommand,
    responses(
        (status = 200, description = "Due subscriptions evaluated", body = ApiResponse<ProcessDueResult>)
    )
)]
pub async fn process_due_subscriptions(
    State(state): State<AppState>,
    ctx: TenantContext,
    payload: Option<Json<ProcessDueCommand>>,
) -> Result<ApiResponse<ProcessDueResult>, AppError> {
    let cmd = payload
        .map(|j| j.0)
        .unwrap_or(ProcessDueCommand { as_of: None });
    let res = state.subscription_uc.process_due(&ctx, cmd).await?;
    Ok(ApiResponse::ok(res))
}

#[utoipa::path(
    get,
    path = "/v1/subscriptions/expiring-soon",
    tag = "Subscriptions",
    params(("within_days" = Option<i64>, Query, description = "Lookahead window in days (1..=90, default 7)")),
    responses(
        (status = 200, description = "Subscriptions expiring soon ready for decoupled notifications", body = ApiResponse<Vec<SubscriptionLifecycleEvent>>)
    )
)]
pub async fn list_expiring_subscriptions(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<ExpiringSoonQuery>,
) -> Result<ApiResponse<Vec<SubscriptionLifecycleEvent>>, AppError> {
    let days = query.within_days.unwrap_or(7);
    let events = state.subscription_uc.list_expiring_soon(&ctx, days).await?;
    Ok(ApiResponse::ok(events))
}
