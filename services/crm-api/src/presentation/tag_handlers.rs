use super::client_handlers::require_crm_read;
use super::custom_field_handlers::require_custom_fields_admin;
use super::state::AppState;
use crate::application::use_cases::{
    CreateClientTagCommand, CreateClientTagUseCase, DeleteClientTagUseCase, ListClientTagsUseCase,
    UpdateClientTagCommand, UpdateClientTagUseCase,
};
use crate::domain::models::ClientTag;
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

/// Lists all tenant-scoped client tag catalog definitions ordered alphabetically.
#[utoipa::path(
    get,
    path = "/v1/tags",
    tag = "Tags",
    responses(
        (status = 200, description = "Tenant client tag catalog", body = ApiResponse<Vec<ClientTag>>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_tags(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_crm_read(&tenant)?;
    let use_case = ListClientTagsUseCase::new(state.tag_repo.clone());
    let items = use_case.execute(tenant.tenant_id).await?;
    Ok(Json(ApiResponse::ok(items)))
}

/// Creates a new client tag in the tenant catalog (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    post,
    path = "/v1/tags",
    tag = "Tags",
    request_body = CreateClientTagCommand,
    responses(
        (status = 201, description = "Client tag created", body = ApiResponse<ClientTag>),
        (status = 400, description = "Invalid payload or limit reached", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Duplicate tag name", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_tag(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<CreateClientTagCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = CreateClientTagUseCase::new(state.tag_repo.clone());
    let created = use_case.execute(tenant.tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "Client tag created successfully",
        )),
    ))
}

/// Updates a client tag and atomically propagates name changes to `clients.tags` (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/tags/{id}",
    tag = "Tags",
    params(
        ("id" = Uuid, Path, description = "Client tag ID")
    ),
    request_body = UpdateClientTagCommand,
    responses(
        (status = 200, description = "Client tag updated", body = ApiResponse<ClientTag>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Client tag not found", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Duplicate tag name", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_tag(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateClientTagCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = UpdateClientTagUseCase::new(state.tag_repo.clone());
    let updated = use_case.execute(tenant.tenant_id, id, cmd).await?;
    Ok(Json(ApiResponse::ok(updated)))
}

/// Deletes a client tag from the catalog while preserving historical tags on existing clients (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    delete,
    path = "/v1/tags/{id}",
    tag = "Tags",
    params(
        ("id" = Uuid, Path, description = "Client tag ID")
    ),
    responses(
        (status = 200, description = "Client tag deleted", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Client tag not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_tag(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_custom_fields_admin(&tenant)?;
    let use_case = DeleteClientTagUseCase::new(state.tag_repo.clone());
    use_case.execute(tenant.tenant_id, id).await?;
    Ok(Json(ApiResponse::message(
        "Client tag deleted successfully",
    )))
}
