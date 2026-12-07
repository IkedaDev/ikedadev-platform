use crate::application::use_cases::{
    create_email_template, delete_email_template, list_email_templates, update_email_template,
    CreateEmailTemplateCommand, UpdateEmailTemplateCommand,
};
use crate::domain::models::{EmailTemplate, NotificationScope};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::ApiResponse;
use uuid::Uuid;

#[utoipa::path(
    get,
    path = "/v1/templates",
    tag = "Email Templates",
    responses(
        (status = 200, description = "List of active tenant email templates", body = ApiResponse<Vec<EmailTemplate>>)
    )
)]
pub async fn list_templates(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<EmailTemplate>>, AppError> {
    let items = list_email_templates(&ctx, NotificationScope::Tenant, &state.template_repo).await?;
    Ok(ApiResponse::ok(items))
}

#[utoipa::path(
    post,
    path = "/v1/templates",
    tag = "Email Templates",
    request_body = CreateEmailTemplateCommand,
    responses(
        (status = 201, description = "Email template created", body = ApiResponse<EmailTemplate>)
    )
)]
pub async fn create_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateEmailTemplateCommand>,
) -> Result<(StatusCode, ApiResponse<EmailTemplate>), AppError> {
    let created =
        create_email_template(&ctx, NotificationScope::Tenant, cmd, &state.template_repo).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    patch,
    path = "/v1/templates/{id}",
    tag = "Email Templates",
    params(("id" = Uuid, Path, description = "Template UUID")),
    request_body = UpdateEmailTemplateCommand,
    responses(
        (status = 200, description = "Email template updated", body = ApiResponse<EmailTemplate>)
    )
)]
pub async fn update_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateEmailTemplateCommand>,
) -> Result<ApiResponse<EmailTemplate>, AppError> {
    let updated = update_email_template(
        &ctx,
        NotificationScope::Tenant,
        id,
        cmd,
        &state.template_repo,
    )
    .await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    delete,
    path = "/v1/templates/{id}",
    tag = "Email Templates",
    params(("id" = Uuid, Path, description = "Template UUID")),
    responses(
        (status = 204, description = "Email template deleted")
    )
)]
pub async fn delete_template(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    delete_email_template(&ctx, NotificationScope::Tenant, id, &state.template_repo).await?;
    Ok(StatusCode::NO_CONTENT)
}
