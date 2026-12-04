use super::client_handlers::require_crm_read;
use super::state::AppState;
use crate::application::use_cases::{
    CreateCustomFieldCommand, CreateCustomFieldUseCase, DeleteCustomFieldUseCase,
    ListCustomFieldsUseCase, UpdateCustomFieldCommand, UpdateCustomFieldUseCase,
};
use crate::domain::models::ClientCustomField;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::TenantContext;
use uuid::Uuid;

pub(crate) fn require_custom_fields_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope("tenant:admin") || ctx.has_scope("platform:admin") {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Only 'tenant:admin' or 'platform:admin' can manage client custom fields".to_string(),
        ))
    }
}

/// Lists all tenant-scoped client custom field definitions ordered by `sort_order ASC, created_at ASC`.
#[utoipa::path(
    get,
    path = "/v1/custom-fields",
    tag = "CustomFields",
    responses(
        (status = 200, description = "Tenant custom field definitions", body = ApiResponse<Vec<ClientCustomField>>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_custom_fields(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_crm_read(&tenant)?;
    let use_case = ListCustomFieldsUseCase::new(state.custom_field_repo.clone());
    let items = use_case.execute(tenant.tenant_id).await?;
    Ok(Json(ApiResponse::ok(items)))
}

/// Creates a new custom field definition for all clients in the tenant (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/custom-fields",
    tag = "CustomFields",
    request_body = CreateCustomFieldCommand,
    responses(
        (status = 201, description = "Custom field created", body = ApiResponse<ClientCustomField>),
        (status = 400, description = "Invalid payload or limit reached", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Duplicate custom field key", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_custom_field(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<CreateCustomFieldCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = CreateCustomFieldUseCase::new(state.custom_field_repo.clone());
    let created = use_case.execute(tenant.tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "Custom field created successfully",
        )),
    ))
}

/// Updates an existing custom field definition (`key` is immutable; `tenant:admin` or `platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/custom-fields/{id}",
    tag = "CustomFields",
    params(
        ("id" = Uuid, Path, description = "Custom field definition ID")
    ),
    request_body = UpdateCustomFieldCommand,
    responses(
        (status = 200, description = "Custom field updated", body = ApiResponse<ClientCustomField>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Custom field not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_custom_field(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateCustomFieldCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = UpdateCustomFieldUseCase::new(state.custom_field_repo.clone());
    let updated = use_case.execute(tenant.tenant_id, id, cmd).await?;
    Ok(Json(ApiResponse::ok(updated)))
}

/// Deletes a custom field definition while preserving historical values in `clients.metadata` (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    delete,
    path = "/v1/custom-fields/{id}",
    tag = "CustomFields",
    params(
        ("id" = Uuid, Path, description = "Custom field definition ID")
    ),
    responses(
        (status = 200, description = "Custom field deleted", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Custom field not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_custom_field(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = DeleteCustomFieldUseCase::new(state.custom_field_repo.clone());
    use_case.execute(tenant.tenant_id, id).await?;
    Ok(Json(ApiResponse::message(
        "Custom field deleted successfully",
    )))
}
