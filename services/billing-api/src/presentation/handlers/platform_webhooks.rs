use crate::application::use_cases::platform_webhook_use_cases::{
    CreatePlatformBillingWebhookCommand, UpdatePlatformBillingWebhookCommand,
};
use crate::domain::models::{PlatformBillingWebhookPublicView, PlatformBillingWebhookTestResult};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use ikeda_core::{ApiResponse, AppError, TenantContext};
use uuid::Uuid;

/// Lists all platform suspension/status billing webhooks for a target tenant (`platform:admin` only).
#[utoipa::path(
    get,
    path = "/v1/platform/tenants/{tenant_id}/billing-webhooks",
    tag = "Platform Webhooks",
    params(("tenant_id" = Uuid, Path, description = "Target tenant UUID")),
    responses(
        (status = 200, description = "Platform billing webhooks", body = ApiResponse<Vec<PlatformBillingWebhookPublicView>>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn list_platform_billing_webhooks(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<ApiResponse<Vec<PlatformBillingWebhookPublicView>>, AppError> {
    let hooks = state
        .platform_webhook_uc
        .list_for_tenant(&ctx, tenant_id)
        .await?;
    Ok(ApiResponse::ok(hooks))
}

/// Creates a signed platform suspension/status billing webhook for a target tenant (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/platform/tenants/{tenant_id}/billing-webhooks",
    tag = "Platform Webhooks",
    params(("tenant_id" = Uuid, Path, description = "Target tenant UUID")),
    request_body = CreatePlatformBillingWebhookCommand,
    responses(
        (status = 201, description = "Platform billing webhook created", body = ApiResponse<PlatformBillingWebhookPublicView>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn create_platform_billing_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(cmd): Json<CreatePlatformBillingWebhookCommand>,
) -> Result<(StatusCode, ApiResponse<PlatformBillingWebhookPublicView>), AppError> {
    let created = state
        .platform_webhook_uc
        .create_for_tenant(&ctx, tenant_id, cmd)
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

/// Updates a platform suspension/status billing webhook (`platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}",
    tag = "Platform Webhooks",
    params(
        ("tenant_id" = Uuid, Path, description = "Target tenant UUID"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    request_body = UpdatePlatformBillingWebhookCommand,
    responses(
        (status = 200, description = "Platform billing webhook updated", body = ApiResponse<PlatformBillingWebhookPublicView>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn update_platform_billing_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
    Json(cmd): Json<UpdatePlatformBillingWebhookCommand>,
) -> Result<ApiResponse<PlatformBillingWebhookPublicView>, AppError> {
    let updated = state
        .platform_webhook_uc
        .update_for_tenant(&ctx, tenant_id, webhook_id, cmd)
        .await?;
    Ok(ApiResponse::ok(updated))
}

/// Soft-deletes a platform suspension/status billing webhook (`platform:admin` only).
#[utoipa::path(
    delete,
    path = "/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}",
    tag = "Platform Webhooks",
    params(
        ("tenant_id" = Uuid, Path, description = "Target tenant UUID"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    responses(
        (status = 204, description = "Platform billing webhook deleted"),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn delete_platform_billing_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    state
        .platform_webhook_uc
        .delete_for_tenant(&ctx, tenant_id, webhook_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sends a signed test delivery to a platform suspension/status billing webhook (`platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}/test",
    tag = "Platform Webhooks",
    params(
        ("tenant_id" = Uuid, Path, description = "Target tenant UUID"),
        ("webhook_id" = Uuid, Path, description = "Webhook UUID")
    ),
    responses(
        (status = 200, description = "Test delivery result", body = ApiResponse<PlatformBillingWebhookTestResult>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn test_platform_billing_webhook(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, webhook_id)): Path<(Uuid, Uuid)>,
) -> Result<ApiResponse<PlatformBillingWebhookTestResult>, AppError> {
    let result = state
        .platform_webhook_uc
        .test_for_tenant(&ctx, tenant_id, webhook_id)
        .await?;
    Ok(ApiResponse::ok(result))
}
