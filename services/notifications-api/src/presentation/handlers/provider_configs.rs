use crate::application::use_cases::{
    delete_email_provider_config, get_email_provider_config, upsert_email_provider_config,
    UpsertEmailProviderConfigCommand,
};
use crate::domain::models::{EmailProviderConfigPublicView, NotificationScope};
use crate::presentation::state::AppState;
use axum::{extract::State, http::StatusCode, Json};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::ApiResponse;

#[utoipa::path(
    get,
    path = "/v1/email/config",
    tag = "Tenant Email Config",
    responses(
        (status = 200, description = "Current tenant email provider configuration (secrets redacted)", body = ApiResponse<Option<EmailProviderConfigPublicView>>)
    )
)]
pub async fn get_tenant_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Option<EmailProviderConfigPublicView>>, AppError> {
    let view = get_email_provider_config(&ctx, NotificationScope::Tenant, &state.config_repo, None)
        .await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    put,
    path = "/v1/email/config",
    tag = "Tenant Email Config",
    request_body = UpsertEmailProviderConfigCommand,
    responses(
        (status = 200, description = "Tenant email provider configuration saved", body = ApiResponse<EmailProviderConfigPublicView>)
    )
)]
pub async fn upsert_tenant_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<UpsertEmailProviderConfigCommand>,
) -> Result<ApiResponse<EmailProviderConfigPublicView>, AppError> {
    let view = upsert_email_provider_config(
        &ctx,
        NotificationScope::Tenant,
        cmd,
        state.allow_insecure_smtp,
        &state.config_repo,
        &state.cipher,
    )
    .await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    delete,
    path = "/v1/email/config",
    tag = "Tenant Email Config",
    responses(
        (status = 204, description = "Tenant email provider configuration deleted")
    )
)]
pub async fn delete_tenant_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<StatusCode, AppError> {
    delete_email_provider_config(&ctx, NotificationScope::Tenant, &state.config_repo).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/v1/platform/email/config",
    tag = "Platform Email",
    responses(
        (status = 200, description = "Platform email provider configuration (secrets redacted)", body = ApiResponse<Option<EmailProviderConfigPublicView>>)
    )
)]
pub async fn get_platform_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Option<EmailProviderConfigPublicView>>, AppError> {
    let view = get_email_provider_config(
        &ctx,
        NotificationScope::Platform,
        &state.config_repo,
        state.platform_fallback.as_ref(),
    )
    .await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    put,
    path = "/v1/platform/email/config",
    tag = "Platform Email",
    request_body = UpsertEmailProviderConfigCommand,
    responses(
        (status = 200, description = "Platform email provider configuration saved", body = ApiResponse<EmailProviderConfigPublicView>)
    )
)]
pub async fn upsert_platform_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<UpsertEmailProviderConfigCommand>,
) -> Result<ApiResponse<EmailProviderConfigPublicView>, AppError> {
    let view = upsert_email_provider_config(
        &ctx,
        NotificationScope::Platform,
        cmd,
        state.allow_insecure_smtp,
        &state.config_repo,
        &state.cipher,
    )
    .await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    delete,
    path = "/v1/platform/email/config",
    tag = "Platform Email",
    responses(
        (status = 204, description = "Platform email provider configuration deleted")
    )
)]
pub async fn delete_platform_email_config(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<StatusCode, AppError> {
    delete_email_provider_config(&ctx, NotificationScope::Platform, &state.config_repo).await?;
    Ok(StatusCode::NO_CONTENT)
}
