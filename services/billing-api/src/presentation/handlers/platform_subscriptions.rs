use crate::application::use_cases::payment_use_cases::{
    CreatePlatformSubscriptionCheckoutCommand, PlatformCheckoutGatewayOption,
    PlatformRecurringSetupResult, PlatformSubscriptionCheckoutResult,
    SelfServicePlatformCheckoutCommand, SelfServicePlatformRecurringCommand,
    SetupPlatformRecurringCommand,
};
use crate::application::use_cases::platform_subscription_use_cases::{
    CreatePlatformSubscriptionCommand, ProcessDuePlatformSubscriptionsCommand,
    ProcessDuePlatformSubscriptionsResult, UpdatePlatformSubscriptionCommand,
};
use crate::domain::models::{Invoice, PlatformSubscription};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::{ApiResponse, AppError, TenantContext};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize)]
pub struct PlatformInvoicesQuery {
    pub platform_subscription_id: Option<Uuid>,
    pub limit: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct TargetTenantQuery {
    pub target_tenant_id: Option<Uuid>,
}

fn extract_idempotency_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscription",
    tag = "Platform Subscriptions",
    responses(
        (status = 200, description = "Current tenant SaaS subscription", body = ApiResponse<PlatformSubscription>)
    )
)]
pub async fn get_platform_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<PlatformSubscription>, AppError> {
    let sub = state.platform_sub_uc.get_current(&ctx).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscriptions/tenant/{tenant_id}",
    tag = "Platform Subscriptions",
    params(("tenant_id" = Uuid, Path, description = "Target tenant UUID")),
    responses(
        (status = 200, description = "Target tenant SaaS subscription (platform:admin)", body = ApiResponse<PlatformSubscription>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "No platform subscription found for this tenant")
    )
)]
pub async fn get_platform_subscription_by_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<ApiResponse<PlatformSubscription>, AppError> {
    let sub = state.platform_sub_uc.get_by_tenant(&ctx, tenant_id).await?;
    Ok(ApiResponse::ok(sub))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscriptions/process-due",
    tag = "Platform Subscriptions",
    request_body = Option<ProcessDuePlatformSubscriptionsCommand>,
    responses(
        (status = 200, description = "Evaluated expired SaaS platform subscriptions (ACTIVE/TRIALING -> PAST_DUE, PAST_DUE -> SUSPENDED)", body = ApiResponse<ProcessDuePlatformSubscriptionsResult>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn process_due_platform_subscriptions(
    State(state): State<AppState>,
    ctx: TenantContext,
    payload: Option<Json<ProcessDuePlatformSubscriptionsCommand>>,
) -> Result<ApiResponse<ProcessDuePlatformSubscriptionsResult>, AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or_default();
    let result = state.platform_sub_uc.process_due(&ctx, cmd).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscriptions",
    tag = "Platform Subscriptions",
    request_body = CreatePlatformSubscriptionCommand,
    responses(
        (status = 201, description = "Platform SaaS subscription created (platform:admin)", body = ApiResponse<PlatformSubscription>)
    )
)]
pub async fn create_platform_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreatePlatformSubscriptionCommand>,
) -> Result<(StatusCode, ApiResponse<PlatformSubscription>), AppError> {
    let created = state.platform_sub_uc.create(&ctx, cmd).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    patch,
    path = "/v1/platform-subscriptions/{id}",
    tag = "Platform Subscriptions",
    params(("id" = Uuid, Path, description = "Platform subscription ID")),
    request_body = UpdatePlatformSubscriptionCommand,
    responses(
        (status = 200, description = "Platform SaaS subscription updated (platform:admin)", body = ApiResponse<PlatformSubscription>)
    )
)]
pub async fn update_platform_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdatePlatformSubscriptionCommand>,
) -> Result<ApiResponse<PlatformSubscription>, AppError> {
    let updated = state.platform_sub_uc.update(&ctx, id, cmd).await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscriptions/gateways",
    tag = "Platform Subscriptions",
    responses(
        (status = 200, description = "Available dynamic payment gateways for platform SaaS billing (platform:admin)", body = ApiResponse<Vec<PlatformCheckoutGatewayOption>>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn list_platform_checkout_gateways(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PlatformCheckoutGatewayOption>>, AppError> {
    let gateways = state
        .payment_uc
        .list_platform_checkout_gateways(&ctx)
        .await?;
    Ok(ApiResponse::ok(gateways))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscriptions/{id}/checkout",
    tag = "Platform Subscriptions",
    params(("id" = Uuid, Path, description = "Platform subscription ID")),
    request_body = CreatePlatformSubscriptionCheckoutCommand,
    responses(
        (status = 201, description = "Platform SaaS subscription invoice and checkout session created (platform:admin)", body = ApiResponse<PlatformSubscriptionCheckoutResult>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Platform subscription or active gateway configuration not found"),
        (status = 409, description = "Canceled subscription or Idempotency-Key payload conflict"),
        (status = 422, description = "Validation error or unregistered gateway provider")
    )
)]
pub async fn checkout_platform_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    payload: Option<Json<CreatePlatformSubscriptionCheckoutCommand>>,
) -> Result<(StatusCode, ApiResponse<PlatformSubscriptionCheckoutResult>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or_default();
    let result = state
        .payment_uc
        .create_platform_subscription_checkout(&ctx, id, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(result)))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscriptions",
    tag = "Platform Subscriptions",
    responses(
        (status = 200, description = "All tenants' current SaaS platform subscriptions (platform:admin)", body = ApiResponse<Vec<PlatformSubscription>>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn list_all_platform_subscriptions(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PlatformSubscription>>, AppError> {
    let subs = state.platform_sub_uc.list_all(&ctx).await?;
    Ok(ApiResponse::ok(subs))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscriptions/invoices",
    tag = "Platform Subscriptions",
    params(
        ("platform_subscription_id" = Option<Uuid>, Query, description = "Optional filter by platform subscription ID"),
        ("limit" = Option<i64>, Query, description = "Max invoices to return (1..=200, default 50)")
    ),
    responses(
        (status = 200, description = "SaaS platform subscription invoices (platform:admin)", body = ApiResponse<Vec<Invoice>>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn list_platform_subscription_invoices(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<PlatformInvoicesQuery>,
) -> Result<ApiResponse<Vec<Invoice>>, AppError> {
    let invoices = state
        .payment_uc
        .list_platform_subscription_invoices(
            &ctx,
            query.platform_subscription_id,
            query.limit.unwrap_or(50),
        )
        .await?;
    Ok(ApiResponse::ok(invoices))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscription/invoices",
    tag = "Platform Subscriptions",
    params(("limit" = Option<i64>, Query, description = "Max invoices to return (1..=200, default 50)")),
    responses(
        (status = 200, description = "Current tenant's own SaaS subscription invoices (tenant:admin)", body = ApiResponse<Vec<Invoice>>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin")
    )
)]
pub async fn list_self_service_platform_invoices(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<PlatformInvoicesQuery>,
) -> Result<ApiResponse<Vec<Invoice>>, AppError> {
    let invoices = state
        .payment_uc
        .list_self_service_platform_invoices(&ctx, query.limit.unwrap_or(50))
        .await?;
    Ok(ApiResponse::ok(invoices))
}

#[utoipa::path(
    get,
    path = "/v1/platform-subscription/gateways",
    tag = "Platform Subscriptions",
    responses(
        (status = 200, description = "Online payment gateways available for self-service SaaS renewal (tenant:admin)", body = ApiResponse<Vec<PlatformCheckoutGatewayOption>>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin")
    )
)]
pub async fn list_self_service_platform_gateways(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PlatformCheckoutGatewayOption>>, AppError> {
    let gateways = state
        .payment_uc
        .list_self_service_platform_gateways(&ctx)
        .await?;
    Ok(ApiResponse::ok(gateways))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscription/checkout",
    tag = "Platform Subscriptions",
    request_body = SelfServicePlatformCheckoutCommand,
    responses(
        (status = 201, description = "Self-service SaaS renewal checkout created (tenant:admin)", body = ApiResponse<PlatformSubscriptionCheckoutResult>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin"),
        (status = 404, description = "No platform subscription or active online gateway found"),
        (status = 409, description = "Canceled subscription or Idempotency-Key conflict"),
        (status = 422, description = "Validation error (e.g. MANUAL not allowed in self-service)")
    )
)]
pub async fn checkout_self_service_platform_subscription(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    payload: Option<Json<SelfServicePlatformCheckoutCommand>>,
) -> Result<(StatusCode, ApiResponse<PlatformSubscriptionCheckoutResult>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or_default();
    let result = state
        .payment_uc
        .create_self_service_platform_checkout(&ctx, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(result)))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscription/recurring",
    tag = "Platform Subscriptions",
    request_body = SelfServicePlatformRecurringCommand,
    responses(
        (status = 201, description = "Self-service auto-recurring subscription authorization created (tenant:admin)", body = ApiResponse<PlatformRecurringSetupResult>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin"),
        (status = 409, description = "Canceled subscription or Idempotency-Key conflict"),
        (status = 422, description = "Provider does not support auto-recurring")
    )
)]
pub async fn setup_self_service_platform_recurring(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    payload: Option<Json<SelfServicePlatformRecurringCommand>>,
) -> Result<(StatusCode, ApiResponse<PlatformRecurringSetupResult>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or_default();
    let result = state
        .payment_uc
        .setup_self_service_platform_recurring(&ctx, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(result)))
}

#[utoipa::path(
    delete,
    path = "/v1/platform-subscription/recurring",
    tag = "Platform Subscriptions",
    responses(
        (status = 200, description = "Self-service auto-recurring canceled; reverted to INVOICE mode preserving paid period (tenant:admin)", body = ApiResponse<PlatformSubscription>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin")
    )
)]
pub async fn cancel_self_service_platform_recurring(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<PlatformSubscription>, AppError> {
    let updated = state
        .payment_uc
        .cancel_self_service_platform_recurring(&ctx)
        .await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    post,
    path = "/v1/platform-subscriptions/{id}/recurring",
    tag = "Platform Subscriptions",
    params(("id" = Uuid, Path, description = "Platform subscription ID")),
    request_body = SetupPlatformRecurringCommand,
    responses(
        (status = 201, description = "Auto-recurring subscription authorization created for target tenant (platform:admin)", body = ApiResponse<PlatformRecurringSetupResult>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 409, description = "Canceled subscription or Idempotency-Key conflict"),
        (status = 422, description = "Provider does not support auto-recurring")
    )
)]
pub async fn setup_platform_recurring(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    payload: Option<Json<SetupPlatformRecurringCommand>>,
) -> Result<(StatusCode, ApiResponse<PlatformRecurringSetupResult>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or_default();
    let result = state
        .payment_uc
        .setup_platform_recurring(&ctx, id, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(result)))
}

#[utoipa::path(
    delete,
    path = "/v1/platform-subscriptions/{id}/recurring",
    tag = "Platform Subscriptions",
    params(
        ("id" = Uuid, Path, description = "Platform subscription ID"),
        ("target_tenant_id" = Option<Uuid>, Query, description = "Target tenant UUID owning the subscription")
    ),
    responses(
        (status = 200, description = "Auto-recurring canceled for target tenant; reverted to INVOICE preserving paid period (platform:admin)", body = ApiResponse<PlatformSubscription>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn cancel_platform_recurring(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Query(query): Query<TargetTenantQuery>,
) -> Result<ApiResponse<PlatformSubscription>, AppError> {
    let updated = state
        .payment_uc
        .cancel_platform_recurring(&ctx, id, query.target_tenant_id)
        .await?;
    Ok(ApiResponse::ok(updated))
}
