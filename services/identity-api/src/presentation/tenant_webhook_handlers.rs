use super::state::AppState;
use super::tenant_handlers::SCOPE_PLATFORM_ADMIN;
use crate::application::use_cases::{
    tenant_webhook_use_cases, CreateTenantWebhookCommand, UpdateTenantWebhookCommand,
};
use crate::domain::models::TenantWebhook;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::{WebhookFlushSummary, WebhookTestResult};
use uuid::Uuid;

async fn ensure_target_tenant_exists(state: &AppState, tenant_id: Uuid) -> Result<(), AppError> {
    state
        .tenant_repo
        .find_by_id(tenant_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))?;
    Ok(())
}

/// Lists all lifecycle Deploy Hooks configured for a target tenant (`platform:admin` only).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}/webhooks",
    tag = "Tenant Webhooks",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    responses(
        (status = 200, description = "Tenant lifecycle deploy hooks", body = ApiResponse<Vec<TenantWebhook>>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant not found")
    )
)]
pub async fn list_tenant_webhooks(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let hooks =
        tenant_webhook_use_cases::list_tenant_webhooks(state.webhook_repo.as_ref(), tenant_id)
            .await?;
    Ok(Json(ApiResponse::ok(hooks)))
}

/// Creates a new lifecycle Deploy Hook for a target tenant (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/webhooks",
    tag = "Tenant Webhooks",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    request_body = CreateTenantWebhookCommand,
    responses(
        (status = 201, description = "Tenant lifecycle deploy hook created", body = ApiResponse<TenantWebhook>),
        (status = 400, description = "Invalid payload, SSRF-blocked URL, or invalid cooldown/trigger_mode"),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant not found")
    )
)]
pub async fn create_tenant_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(cmd): Json<CreateTenantWebhookCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let hook = tenant_webhook_use_cases::create_tenant_webhook(
        state.webhook_repo.as_ref(),
        tenant_id,
        cmd,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(ApiResponse::ok(hook))))
}

/// Updates a lifecycle Deploy Hook of a target tenant (`platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/tenants/{id}/webhooks/{webhook_id}",
    tag = "Tenant Webhooks",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    request_body = UpdateTenantWebhookCommand,
    responses(
        (status = 200, description = "Tenant lifecycle deploy hook updated", body = ApiResponse<TenantWebhook>),
        (status = 400, description = "Invalid payload"),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant or webhook not found")
    )
)]
pub async fn update_tenant_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
    Json(cmd): Json<UpdateTenantWebhookCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let hook = tenant_webhook_use_cases::update_tenant_webhook(
        state.webhook_repo.as_ref(),
        tenant_id,
        webhook_id,
        cmd,
    )
    .await?;
    Ok(Json(ApiResponse::ok(hook)))
}

/// Soft-deletes a lifecycle Deploy Hook of a target tenant (`platform:admin` only).
#[utoipa::path(
    delete,
    path = "/v1/tenants/{id}/webhooks/{webhook_id}",
    tag = "Tenant Webhooks",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    responses(
        (status = 204, description = "Tenant lifecycle deploy hook soft-deleted"),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant or webhook not found")
    )
)]
pub async fn delete_tenant_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    tenant_webhook_use_cases::delete_tenant_webhook(
        state.webhook_repo.as_ref(),
        tenant_id,
        webhook_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sends a test POST request to a tenant lifecycle Deploy Hook (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/webhooks/{webhook_id}/test",
    tag = "Tenant Webhooks",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    responses(
        (status = 200, description = "Deploy hook test result", body = ApiResponse<WebhookTestResult>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant or webhook not found")
    )
)]
pub async fn test_tenant_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let res = tenant_webhook_use_cases::test_tenant_webhook(
        state.webhook_repo.as_ref(),
        tenant_id,
        webhook_id,
    )
    .await?;
    Ok(Json(ApiResponse::ok(res)))
}

/// Manually flushes all pending lifecycle Deploy Hooks for a target tenant (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/webhooks/flush",
    tag = "Tenant Webhooks",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    responses(
        (status = 200, description = "All pending tenant lifecycle deploy hooks flushed", body = ApiResponse<WebhookFlushSummary>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant not found")
    )
)]
pub async fn flush_all_tenant_webhooks(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let summary =
        tenant_webhook_use_cases::flush_all_tenant_webhooks(state.webhook_repo.as_ref(), tenant_id)
            .await?;
    Ok(Json(ApiResponse::ok(summary)))
}

/// Manually flushes a single pending lifecycle Deploy Hook for a target tenant (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/webhooks/{webhook_id}/flush",
    tag = "Tenant Webhooks",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    responses(
        (status = 200, description = "Pending tenant lifecycle deploy hook flushed", body = ApiResponse<WebhookFlushSummary>),
        (status = 403, description = "Forbidden: requires platform:admin"),
        (status = 404, description = "Tenant or webhook not found")
    )
)]
pub async fn flush_tenant_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let summary = tenant_webhook_use_cases::flush_tenant_webhook_by_id(
        state.webhook_repo.as_ref(),
        tenant_id,
        webhook_id,
    )
    .await?;
    Ok(Json(ApiResponse::ok(summary)))
}

/// Internal Upstash QStash callback endpoint for debounced tenant lifecycle Deploy Hook flushes.
#[utoipa::path(
    post,
    path = "/v1/internal/qstash/flush-webhooks",
    tag = "Internal",
    request_body(content = serde_json::Value, description = "Delayed webhook flush payload signed by Upstash QStash"),
    responses(
        (status = 200, description = "Pending tenant deploy hook flushed or no-op if already published", body = ApiResponse<WebhookFlushSummary>),
        (status = 401, description = "Invalid Upstash-Signature")
    )
)]
pub async fn qstash_flush_webhooks_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<impl IntoResponse, AppError> {
    let signature = headers
        .get("Upstash-Signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let summary = tenant_webhook_use_cases::handle_qstash_flush_callback(
        state.webhook_repo.as_ref(),
        state.webhook_scheduler.as_ref(),
        signature,
        &body,
    )
    .await?;

    Ok(Json(ApiResponse::ok(summary)))
}
