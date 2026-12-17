use super::state::AppState;
use crate::application::use_cases::{
    webhook_use_cases, CreateWebhookCommand, UpdateWebhookCommand,
};
use crate::domain::models::PublishWebhook;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::prelude::*;
use ikeda_core::webhooks::{WebhookFlushSummary, WebhookTestResult};
use uuid::Uuid;

#[utoipa::path(
    post,
    path = "/v1/webhooks",
    tag = "Deploy Hooks",
    request_body = CreateWebhookCommand,
    responses(
        (status = 201, description = "Deploy hook created", body = ApiResponse<PublishWebhook>),
        (status = 400, description = "Invalid or SSRF-blocked target URL"),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)")
    )
)]
pub async fn create_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateWebhookCommand>,
) -> Result<(StatusCode, ApiResponse<PublishWebhook>), AppError> {
    let hook = webhook_use_cases::create_webhook(state.webhook_repo.as_ref(), &ctx, cmd).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(hook)))
}

#[utoipa::path(
    get,
    path = "/v1/webhooks",
    tag = "Deploy Hooks",
    responses(
        (status = 200, description = "Tenant deploy hooks", body = ApiResponse<Vec<PublishWebhook>>),
        (status = 403, description = "Forbidden: missing content:webhooks:read scope or blog/site_sections/gallery modules disabled (MODULE_DISABLED)")
    )
)]
pub async fn list_webhooks(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PublishWebhook>>, AppError> {
    let hooks = webhook_use_cases::list_webhooks(state.webhook_repo.as_ref(), &ctx).await?;
    Ok(ApiResponse::ok(hooks))
}

#[utoipa::path(
    patch,
    path = "/v1/webhooks/{id}",
    tag = "Deploy Hooks",
    params(("id" = Uuid, Path, description = "Webhook UUID")),
    request_body = UpdateWebhookCommand,
    responses(
        (status = 200, description = "Deploy hook updated", body = ApiResponse<PublishWebhook>),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Deploy hook not found")
    )
)]
pub async fn update_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateWebhookCommand>,
) -> Result<ApiResponse<PublishWebhook>, AppError> {
    let hook =
        webhook_use_cases::update_webhook(state.webhook_repo.as_ref(), &ctx, id, cmd).await?;
    Ok(ApiResponse::ok(hook))
}

#[utoipa::path(
    delete,
    path = "/v1/webhooks/{id}",
    tag = "Deploy Hooks",
    params(("id" = Uuid, Path, description = "Webhook UUID")),
    responses(
        (status = 204, description = "Deploy hook soft-deleted"),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Deploy hook not found")
    )
)]
pub async fn delete_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    webhook_use_cases::delete_webhook(state.webhook_repo.as_ref(), &ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/v1/webhooks/{id}/test",
    tag = "Deploy Hooks",
    params(("id" = Uuid, Path, description = "Webhook UUID")),
    responses(
        (status = 200, description = "Deploy hook test result", body = ApiResponse<WebhookTestResult>),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Deploy hook not found")
    )
)]
pub async fn test_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<WebhookTestResult>, AppError> {
    let res = webhook_use_cases::test_webhook(state.webhook_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(res))
}

#[utoipa::path(
    post,
    path = "/v1/webhooks/flush",
    tag = "Deploy Hooks",
    responses(
        (status = 200, description = "All pending deploy hooks flushed", body = ApiResponse<WebhookFlushSummary>),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)")
    )
)]
pub async fn flush_all_webhooks(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<WebhookFlushSummary>, AppError> {
    let summary = webhook_use_cases::flush_all_webhooks(state.webhook_repo.as_ref(), &ctx).await?;
    Ok(ApiResponse::ok(summary))
}

#[utoipa::path(
    post,
    path = "/v1/webhooks/{id}/flush",
    tag = "Deploy Hooks",
    params(("id" = Uuid, Path, description = "Webhook UUID")),
    responses(
        (status = 200, description = "Pending deploy hook flushed (or no-op if already clean)", body = ApiResponse<WebhookFlushSummary>),
        (status = 403, description = "Forbidden: missing content:webhooks:write scope or required module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Deploy hook not found")
    )
)]
pub async fn flush_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<WebhookFlushSummary>, AppError> {
    let summary =
        webhook_use_cases::flush_webhook_by_id(state.webhook_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(summary))
}

/// Internal Upstash QStash callback endpoint for debounced Deploy Hook flushes.
#[utoipa::path(
    post,
    path = "/v1/internal/qstash/flush-webhooks",
    tag = "Internal",
    request_body(content = serde_json::Value, description = "Delayed webhook flush payload signed by Upstash QStash"),
    responses(
        (status = 200, description = "Pending deploy hook flushed or no-op if already published", body = ApiResponse<WebhookFlushSummary>),
        (status = 401, description = "Invalid Upstash-Signature")
    )
)]
pub async fn qstash_flush_webhooks_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<ApiResponse<WebhookFlushSummary>, AppError> {
    let signature = headers
        .get("Upstash-Signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let summary = webhook_use_cases::handle_qstash_flush_callback(
        state.webhook_repo.as_ref(),
        state.webhook_scheduler.as_ref(),
        signature,
        &body,
    )
    .await?;

    Ok(ApiResponse::ok(summary))
}
