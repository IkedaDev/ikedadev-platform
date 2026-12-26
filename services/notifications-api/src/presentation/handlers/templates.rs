use crate::application::use_cases::{
    delete_email_template_by_key, list_email_templates, preview_email_template,
    upsert_email_template_by_key, PreviewEmailTemplateCommand, UpsertEmailTemplateCommand,
};
use crate::domain::models::{NotificationScope, ResolvedEmailTemplate, TemplatePreviewResult};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::ApiResponse;

#[utoipa::path(
    get,
    path = "/v1/templates",
    tag = "Email Templates",
    responses(
        (status = 200, description = "Resolved catalog of system email templates (Tenant Override -> Platform Default) plus tenant custom templates", body = ApiResponse<Vec<ResolvedEmailTemplate>>)
    )
)]
pub async fn list_templates(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<ResolvedEmailTemplate>>, AppError> {
    let items = list_email_templates(&ctx, NotificationScope::Tenant, &state.template_repo).await?;
    Ok(ApiResponse::ok(items))
}

#[utoipa::path(
    put,
    path = "/v1/templates/{template_key}",
    tag = "Email Templates",
    params(("template_key" = String, Path, description = "Template key (system key override or custom template key)")),
    request_body = UpsertEmailTemplateCommand,
    responses(
        (status = 200, description = "Email template created or updated", body = ApiResponse<ResolvedEmailTemplate>),
        (status = 422, description = "Validation error (invalid key, missing required variables for system template, or empty sanitized HTML)")
    )
)]
pub async fn upsert_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(template_key): Path<String>,
    Json(cmd): Json<UpsertEmailTemplateCommand>,
) -> Result<ApiResponse<ResolvedEmailTemplate>, AppError> {
    let saved = upsert_email_template_by_key(
        &ctx,
        NotificationScope::Tenant,
        &template_key,
        cmd,
        &state.template_repo,
    )
    .await?;
    Ok(ApiResponse::ok(saved))
}

#[utoipa::path(
    delete,
    path = "/v1/templates/{template_key}",
    tag = "Email Templates",
    params(("template_key" = String, Path, description = "Template key (restores platform default if system template, or deletes custom template)")),
    responses(
        (status = 204, description = "System template override restored to default, or custom template deleted"),
        (status = 404, description = "Custom template not found")
    )
)]
pub async fn delete_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(template_key): Path<String>,
) -> Result<StatusCode, AppError> {
    delete_email_template_by_key(
        &ctx,
        NotificationScope::Tenant,
        &template_key,
        &state.template_repo,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/v1/templates/preview",
    tag = "Email Templates",
    request_body = PreviewEmailTemplateCommand,
    responses(
        (status = 200, description = "Sanitized and rendered email template preview (no email sent)", body = ApiResponse<TemplatePreviewResult>)
    )
)]
pub async fn preview_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<PreviewEmailTemplateCommand>,
) -> Result<ApiResponse<TemplatePreviewResult>, AppError> {
    let preview =
        preview_email_template(&ctx, NotificationScope::Tenant, cmd, &state.template_repo).await?;
    Ok(ApiResponse::ok(preview))
}
