use crate::application::use_cases::{
    send_email, send_test_email, SendEmailCommand, SendEmailDeps, SendTestEmailCommand,
};
use crate::domain::models::{EmailDelivery, NotificationScope};
use crate::presentation::state::AppState;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::ApiResponse;

fn extract_idempotency_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn build_deps(state: &AppState) -> SendEmailDeps<'_> {
    SendEmailDeps {
        config_repo: &state.config_repo,
        template_repo: &state.template_repo,
        delivery_repo: &state.delivery_repo,
        idempotency_repo: &state.idempotency_repo,
        providers: &state.providers,
        cipher: &state.cipher,
        platform_fallback: state.platform_fallback.as_ref(),
    }
}

#[utoipa::path(
    post,
    path = "/v1/email/send",
    tag = "Tenant Email",
    request_body = SendEmailCommand,
    responses(
        (status = 201, description = "Tenant email dispatched and recorded", body = ApiResponse<EmailDelivery>)
    )
)]
pub async fn send_tenant_email(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<SendEmailCommand>,
) -> Result<(StatusCode, ApiResponse<EmailDelivery>), AppError> {
    let delivery = send_email(
        &ctx,
        NotificationScope::Tenant,
        cmd,
        extract_idempotency_key(&headers),
        build_deps(&state),
    )
    .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(delivery)))
}

#[utoipa::path(
    post,
    path = "/v1/email/test",
    tag = "Tenant Email",
    request_body = SendTestEmailCommand,
    responses(
        (status = 201, description = "Tenant test email sent", body = ApiResponse<EmailDelivery>)
    )
)]
pub async fn send_tenant_test_email(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<SendTestEmailCommand>,
) -> Result<(StatusCode, ApiResponse<EmailDelivery>), AppError> {
    let delivery =
        send_test_email(&ctx, NotificationScope::Tenant, cmd, build_deps(&state)).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(delivery)))
}

#[utoipa::path(
    post,
    path = "/v1/platform/email/send",
    tag = "Platform Email",
    request_body = SendEmailCommand,
    responses(
        (status = 201, description = "Platform email dispatched and recorded", body = ApiResponse<EmailDelivery>)
    )
)]
pub async fn send_platform_email(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<SendEmailCommand>,
) -> Result<(StatusCode, ApiResponse<EmailDelivery>), AppError> {
    let delivery = send_email(
        &ctx,
        NotificationScope::Platform,
        cmd,
        extract_idempotency_key(&headers),
        build_deps(&state),
    )
    .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(delivery)))
}

#[utoipa::path(
    post,
    path = "/v1/platform/email/test",
    tag = "Platform Email",
    request_body = SendTestEmailCommand,
    responses(
        (status = 201, description = "Platform test email sent", body = ApiResponse<EmailDelivery>)
    )
)]
pub async fn send_platform_test_email(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<SendTestEmailCommand>,
) -> Result<(StatusCode, ApiResponse<EmailDelivery>), AppError> {
    let delivery =
        send_test_email(&ctx, NotificationScope::Platform, cmd, build_deps(&state)).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(delivery)))
}
