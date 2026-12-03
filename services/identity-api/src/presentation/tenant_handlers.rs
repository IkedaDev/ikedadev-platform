use super::api_key_handlers::validate_and_authorize_scopes;
use super::state::AppState;
use super::user_handlers::validate_and_authorize_roles;
use crate::application::use_cases::{
    CreateApiKeyCommand, CreateApiKeyUseCase, CreateTenantCommand, CreateTenantUseCase,
    CreateTenantUserCommand, CreateTenantUserUseCase, DeleteTenantUseCase, DeleteTenantUserUseCase,
    GetTenantUseCase, ListApiKeysUseCase, ListTenantUsersUseCase, ListTenantsQuery,
    ListTenantsUseCase, RevokeApiKeyUseCase, UpdateTenantCommand, UpdateTenantUseCase,
};
use crate::domain::models::{ApiKeySummary, CreatedApiKey, CreatedTenantUser, Tenant, TenantUser};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::{ApiResponse, PaginatedApiResponse};
use ikeda_core::tenant::TenantContext;
use uuid::Uuid;

/// Required scope for platform-level tenant administration.
pub const SCOPE_PLATFORM_ADMIN: &str = "platform:admin";

async fn ensure_target_tenant_exists(
    state: &AppState,
    tenant_id: Uuid,
) -> Result<Tenant, AppError> {
    state
        .tenant_repo
        .find_by_id(tenant_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))
}

/// Lists platform tenants with optional search, status filter, and pagination (`platform:admin`).
#[utoipa::path(
    get,
    path = "/v1/tenants",
    tag = "Tenants",
    params(ListTenantsQuery),
    responses(
        (status = 200, description = "Paginated list of platform tenants", body = PaginatedApiResponse<Tenant>),
        (status = 400, description = "Invalid query parameters", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_tenants(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<ListTenantsQuery>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    let use_case = ListTenantsUseCase::new(state.tenant_repo.clone());
    let (tenants, page, limit, total) = use_case.execute(query).await?;
    Ok(Json(PaginatedApiResponse::new(tenants, page, limit, total)))
}

/// Provisions a new platform tenant (requires `platform:admin` scope).
#[utoipa::path(
    post,
    path = "/v1/tenants",
    tag = "Tenants",
    request_body = CreateTenantCommand,
    responses(
        (status = 201, description = "Tenant provisioned successfully", body = ApiResponse<Tenant>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: slug already exists", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateTenantCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    let use_case = CreateTenantUseCase::new(state.tenant_repo.clone());
    let tenant = use_case.execute(cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(tenant, "Tenant created successfully")),
    ))
}

/// Retrieves a tenant by ID (requires `platform:admin` scope).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Tenant unique identifier")
    ),
    responses(
        (status = 200, description = "Tenant found", body = ApiResponse<Tenant>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    let use_case = GetTenantUseCase::new(state.tenant_repo.clone());
    let tenant = use_case.execute(id).await?;
    Ok(Json(ApiResponse::ok(tenant)))
}

/// Updates a tenant's slug, name, status, or config (requires `platform:admin` scope).
#[utoipa::path(
    patch,
    path = "/v1/tenants/{id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Tenant unique identifier")
    ),
    request_body = UpdateTenantCommand,
    responses(
        (status = 200, description = "Tenant updated successfully", body = ApiResponse<Tenant>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: slug already exists", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid update payload or self-suspension attempt", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateTenantCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    if ctx.tenant_id == id {
        if let Some(ref status) = cmd.status {
            if !status.trim().eq_ignore_ascii_case("ACTIVE") {
                return Err(AppError::BadRequest(
                    "You cannot suspend or deactivate your own active tenant".to_string(),
                ));
            }
        }
    }
    let use_case = UpdateTenantUseCase::new(state.tenant_repo.clone());
    let tenant = use_case.execute(id, cmd).await?;
    Ok(Json(ApiResponse::ok(tenant)))
}

/// Soft-deletes a platform tenant (`deleted_at = NOW()`, `status = 'SUSPENDED'`).
#[utoipa::path(
    delete,
    path = "/v1/tenants/{id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Tenant unique identifier")
    ),
    responses(
        (status = 200, description = "Tenant soft-deleted", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Cannot delete own active tenant", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    if ctx.tenant_id == id {
        return Err(AppError::BadRequest(
            "You cannot delete your own active tenant".to_string(),
        ));
    }
    let use_case = DeleteTenantUseCase::new(state.tenant_repo.clone());
    use_case.execute(id).await?;
    Ok(Json(ApiResponse::message("Tenant deleted successfully")))
}

/// Lists all active users belonging to a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}/users",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier")
    ),
    responses(
        (status = 200, description = "List of active users in target tenant", body = ApiResponse<Vec<TenantUser>>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_tenant_users(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let use_case = ListTenantUsersUseCase::new(state.user_repo.clone());
    let users = use_case.execute(tenant_id).await?;
    Ok(Json(ApiResponse::ok(users)))
}

/// Provisions a new user in a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/users",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier")
    ),
    request_body = CreateTenantUserCommand,
    responses(
        (status = 201, description = "User provisioned in target tenant", body = ApiResponse<CreatedTenantUser>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: email already exists in target tenant", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid user payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_tenant_user(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(mut cmd): Json<CreateTenantUserCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    cmd.roles = validate_and_authorize_roles(&ctx, &cmd.roles)?;
    let use_case = CreateTenantUserUseCase::new(state.user_repo.clone(), state.idp.clone());
    let created = use_case.execute(tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "User provisioned successfully",
        )),
    ))
}

/// Disables and soft-deletes a user in a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    delete,
    path = "/v1/tenants/{id}/users/{user_id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("user_id" = Uuid, Path, description = "Target user unique identifier")
    ),
    responses(
        (status = 200, description = "User disabled and soft-deleted", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Cannot delete own user account", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant or user not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_tenant_user(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, user_id)): Path<(Uuid, Uuid)>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    if ctx.user_id == Some(user_id) {
        return Err(AppError::BadRequest(
            "You cannot delete your own user account".to_string(),
        ));
    }
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let use_case = DeleteTenantUserUseCase::new(state.user_repo.clone(), state.idp.clone());
    use_case.execute(tenant_id, user_id, true).await?;
    Ok(Json(ApiResponse::message(
        "User disabled and deleted successfully",
    )))
}

/// Lists all API keys belonging to a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}/api-keys",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier")
    ),
    responses(
        (status = 200, description = "List of API key summaries in target tenant", body = ApiResponse<Vec<ApiKeySummary>>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_tenant_api_keys(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let use_case = ListApiKeysUseCase::new(state.api_key_repo.clone());
    let keys = use_case.execute(tenant_id).await?;
    Ok(Json(ApiResponse::ok(keys)))
}

/// Mints a new API key for a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    post,
    path = "/v1/tenants/{id}/api-keys",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier")
    ),
    request_body = CreateApiKeyCommand,
    responses(
        (status = 201, description = "API key minted for target tenant (plaintext returned once)", body = ApiResponse<CreatedApiKey>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_tenant_api_key(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(mut cmd): Json<CreateApiKeyCommand>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    cmd.scopes = validate_and_authorize_scopes(&ctx, &cmd.scopes)?;
    let use_case = CreateApiKeyUseCase::new(state.api_key_repo.clone());
    let created = use_case.execute(tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "API key created. Store the raw_key securely — it will not be shown again.",
        )),
    ))
}

/// Revokes an API key belonging to a target tenant (`platform:admin`, RLS-scoped).
#[utoipa::path(
    delete,
    path = "/v1/tenants/{id}/api-keys/{key_id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Target tenant unique identifier"),
        ("key_id" = Uuid, Path, description = "API key unique identifier")
    ),
    responses(
        (status = 200, description = "API key revoked successfully", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: missing platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant or API key not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn revoke_tenant_api_key(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((tenant_id, key_id)): Path<(Uuid, Uuid)>,
) -> Result<impl IntoResponse, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let use_case = RevokeApiKeyUseCase::new(state.api_key_repo.clone());
    use_case.execute(tenant_id, key_id).await?;
    Ok(Json(ApiResponse::message("API key revoked successfully")))
}
