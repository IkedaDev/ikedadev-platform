use super::api_key_handlers::{
    validate_and_authorize_scopes, validate_scopes_against_enabled_features,
};
use super::state::AppState;
use super::user_handlers::validate_and_authorize_roles;
use crate::application::use_cases::{
    tenant_webhook_use_cases, CreateApiKeyCommand, CreateApiKeyUseCase, CreateTenantCommand,
    CreateTenantUseCase, CreateTenantUserCommand, CreateTenantUserUseCase, DeleteTenantUseCase,
    DeleteTenantUserUseCase, GetTenantUseCase, ListApiKeysUseCase, ListTenantUsersUseCase,
    ListTenantsQuery, ListTenantsUseCase, RevokeApiKeyUseCase, UpdateTenantCommand,
    UpdateTenantUseCase,
};
use crate::domain::models::{
    ApiKeySummary, CreatedApiKey, CreatedTenantUser, Tenant, TenantSiteStatus, TenantUser,
    TenantWebhookEvent,
};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::{ApiResponse, PaginatedApiResponse};
use ikeda_core::tenant::{
    hash_api_key, resolve_enabled_features_from_json, TenantContext, HEADER_API_KEY,
};
use uuid::Uuid;

/// Required scope for platform-level tenant administration.
pub const SCOPE_PLATFORM_ADMIN: &str = "platform:admin";
/// Required scope for tenant-level self-service administration.
pub const SCOPE_TENANT_ADMIN: &str = "tenant:admin";

fn authorize_get_tenant(ctx: &TenantContext, target_id: Uuid) -> Result<(), AppError> {
    if ctx.has_scope(SCOPE_PLATFORM_ADMIN) || ctx.tenant_id == target_id {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Insufficient scope: 'platform:admin' required to access other tenants".to_string(),
    ))
}

fn authorize_patch_tenant(
    ctx: &TenantContext,
    target_id: Uuid,
    cmd: &UpdateTenantCommand,
) -> Result<bool, AppError> {
    if ctx.has_scope(SCOPE_PLATFORM_ADMIN) {
        return Ok(true);
    }

    if ctx.tenant_id != target_id || !ctx.has_scope(SCOPE_TENANT_ADMIN) {
        return Err(AppError::Forbidden(
            "Insufficient scope: requires 'platform:admin' or 'tenant:admin' on your own tenant"
                .to_string(),
        ));
    }

    if cmd.slug.is_some()
        || cmd.name.is_some()
        || cmd.status.is_some()
        || cmd.add_suspension_reason.is_some()
        || cmd.remove_suspension_reason.is_some()
        || cmd.suspension_reasons.is_some()
    {
        return Err(AppError::Forbidden(
            "Only 'platform:admin' can update tenant slug, name, status, or suspension reasons"
                .to_string(),
        ));
    }

    let config = cmd.config.as_ref().ok_or_else(|| {
        AppError::BadRequest("Tenant 'config' is required for self-service updates".to_string())
    })?;

    let config_obj = config
        .as_object()
        .ok_or_else(|| AppError::BadRequest("Tenant 'config' must be a JSON object".to_string()))?;

    if config_obj.contains_key("features") {
        return Err(AppError::Forbidden(
            "Only 'platform:admin' can modify tenant features".to_string(),
        ));
    }

    Ok(false)
}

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

/// Returns sanitized site availability status (`ACTIVE` or `SUSPENDED` + active suspension reasons)
/// for the tenant owning the presented `X-Api-Key`.
///
/// Authenticates the key via `resolve_tenant_status_by_api_key` (which checks hash, active flag,
/// revocation, expiry, and `deleted_at IS NULL`, allowing `ACTIVE` and `SUSPENDED` tenants) while
/// leaving `authenticate_api_key` strictly restricted to `ACTIVE` tenants for all domain APIs.
#[utoipa::path(
    get,
    path = "/v1/tenants/me/status",
    tag = "Tenants",
    responses(
        (status = 200, description = "Sanitized tenant site availability status", body = ApiResponse<TenantSiteStatus>),
        (status = 401, description = "Unauthorized: missing, invalid, revoked, or expired API key", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_my_tenant_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let raw_key = headers
        .get(HEADER_API_KEY)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Missing or invalid X-Api-Key header".to_string()))?;

    let key_hash = hash_api_key(raw_key);
    let site_status = state
        .tenant_repo
        .resolve_status_by_api_key_hash(&key_hash)
        .await?
        .ok_or_else(|| AppError::Unauthorized("Invalid or revoked API key".to_string()))?;

    Ok(Json(ApiResponse::ok(site_status)))
}

/// Retrieves a tenant by ID (`platform:admin` for any tenant, or any authenticated user for their own tenant).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}",
    tag = "Tenants",
    params(
        ("id" = Uuid, Path, description = "Tenant unique identifier")
    ),
    responses(
        (status = 200, description = "Tenant found", body = ApiResponse<Tenant>),
        (status = 403, description = "Forbidden: cannot access another tenant without platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    authorize_get_tenant(&ctx, id)?;
    let use_case = GetTenantUseCase::new(state.tenant_repo.clone());
    let tenant = use_case.execute(id).await?;
    Ok(Json(ApiResponse::ok(tenant)))
}

/// Updates a tenant (`platform:admin` for full updates, or `tenant:admin` for own branding/locale config without modifying features).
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
        (status = 403, description = "Forbidden: insufficient scope or restricted field modification", body = ApiResponse<serde_json::Value>),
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
    let is_platform_admin = authorize_patch_tenant(&ctx, id, &cmd)?;
    let use_case = UpdateTenantUseCase::new(state.tenant_repo.clone());

    if is_platform_admin {
        if ctx.tenant_id == id {
            let attempts_self_suspension = cmd
                .status
                .as_ref()
                .is_some_and(|s| !s.trim().eq_ignore_ascii_case("ACTIVE"))
                || cmd.add_suspension_reason.is_some()
                || cmd
                    .suspension_reasons
                    .as_ref()
                    .is_some_and(|reasons| !reasons.is_empty());
            if attempts_self_suspension {
                return Err(AppError::BadRequest(
                    "You cannot suspend or deactivate your own active tenant".to_string(),
                ));
            }
        }
        let previous = state.tenant_repo.find_by_id(id).await?;
        let prev_features = previous.as_ref().map(Tenant::enabled_feature_keys);
        let prev_status = previous.as_ref().map(|t| t.status.clone());
        let prev_reasons = previous.as_ref().map(|t| t.suspension_reasons.clone());

        let tenant = use_case.execute(id, cmd).await?;

        let features_changed = prev_features
            .as_ref()
            .is_some_and(|before| *before != tenant.enabled_feature_keys());
        let status_changed = prev_status
            .as_ref()
            .is_some_and(|before| !before.eq_ignore_ascii_case(&tenant.status));
        let reasons_changed = prev_reasons
            .as_ref()
            .is_some_and(|before| *before != tenant.suspension_reasons);

        // Idempotent no-op guard: only invalidate API key cache and dispatch webhooks
        // when features, status, or suspension_reasons actually changed.
        if features_changed || status_changed || reasons_changed {
            // Immediately purge cached API keys for this tenant in shared monolith / local validator
            state.api_key_validator.invalidate_tenant(id).await;
        }
        if features_changed {
            tenant_webhook_use_cases::dispatch_tenant_lifecycle_event_async(
                state.webhook_repo.clone(),
                state.webhook_scheduler.clone(),
                id,
                TenantWebhookEvent::FeaturesUpdated,
            );
        }
        if status_changed || reasons_changed {
            tenant_webhook_use_cases::dispatch_tenant_lifecycle_event_async(
                state.webhook_repo.clone(),
                state.webhook_scheduler.clone(),
                id,
                TenantWebhookEvent::StatusUpdated,
            );
        }

        return Ok(Json(ApiResponse::ok(tenant)));
    }

    let patch_config = cmd.config.ok_or_else(|| {
        AppError::BadRequest("Tenant 'config' is required for self-service updates".to_string())
    })?;
    let tenant = use_case.execute_self_config_patch(id, patch_config).await?;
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
    // Strictly scoped to target tenant `id`: purge only this tenant's cached API keys
    // and dispatch non-blocking `tenant.status.updated` webhooks under target tenant RLS.
    state.api_key_validator.invalidate_tenant(id).await;
    tenant_webhook_use_cases::dispatch_tenant_lifecycle_event_async(
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        id,
        TenantWebhookEvent::StatusUpdated,
    );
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
    let tenant = ensure_target_tenant_exists(&state, tenant_id).await?;
    cmd.scopes = validate_and_authorize_scopes(&ctx, &cmd.scopes)?;
    let raw_features = tenant
        .config
        .get("features")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let enabled = resolve_enabled_features_from_json(&raw_features);
    validate_scopes_against_enabled_features(&cmd.scopes, &enabled)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use ikeda_core::tenant::AuthSource;

    fn make_ctx(tenant_id: Uuid, scopes: &[&str]) -> TenantContext {
        TenantContext {
            tenant_id,
            user_id: Some(Uuid::new_v4()),
            scopes: scopes.iter().map(|s| s.to_string()).collect(),
            auth_source: AuthSource::Jwt,
            enabled_features: None,
        }
    }

    #[test]
    fn get_tenant_allows_own_tenant_or_platform_admin_and_blocks_cross_tenant() {
        let own_id = Uuid::new_v4();
        let other_id = Uuid::new_v4();

        let member_ctx = make_ctx(own_id, &["tenant:member"]);
        assert!(authorize_get_tenant(&member_ctx, own_id).is_ok());
        assert!(matches!(
            authorize_get_tenant(&member_ctx, other_id),
            Err(AppError::Forbidden(_))
        ));

        let tenant_admin_ctx = make_ctx(own_id, &["tenant:admin"]);
        assert!(authorize_get_tenant(&tenant_admin_ctx, own_id).is_ok());
        assert!(matches!(
            authorize_get_tenant(&tenant_admin_ctx, other_id),
            Err(AppError::Forbidden(_))
        ));

        let platform_admin_ctx = make_ctx(own_id, &["platform:admin"]);
        assert!(authorize_get_tenant(&platform_admin_ctx, other_id).is_ok());
    }

    #[test]
    fn patch_tenant_allows_tenant_admin_only_for_own_branding_and_locale() {
        let own_id = Uuid::new_v4();
        let other_id = Uuid::new_v4();
        let tenant_admin_ctx = make_ctx(own_id, &["tenant:admin"]);
        let member_ctx = make_ctx(own_id, &["tenant:member"]);
        let platform_admin_ctx = make_ctx(own_id, &["platform:admin"]);

        let valid_self_cmd = UpdateTenantCommand {
            config: Some(serde_json::json!({
                "branding": { "displayName": "Mi Marca" },
                "locale": { "currency": "CLP" }
            })),
            ..Default::default()
        };

        assert!(!authorize_patch_tenant(&tenant_admin_ctx, own_id, &valid_self_cmd).unwrap());

        // Cross-tenant blocked for tenant:admin
        assert!(matches!(
            authorize_patch_tenant(&tenant_admin_ctx, other_id, &valid_self_cmd),
            Err(AppError::Forbidden(_))
        ));

        // Non-admin member blocked even on own tenant
        assert!(matches!(
            authorize_patch_tenant(&member_ctx, own_id, &valid_self_cmd),
            Err(AppError::Forbidden(_))
        ));

        // Modifying features blocked for tenant:admin
        let features_cmd = UpdateTenantCommand {
            config: Some(serde_json::json!({
                "branding": { "displayName": "Mi Marca" },
                "features": { "telemetry": true }
            })),
            ..Default::default()
        };
        assert!(matches!(
            authorize_patch_tenant(&tenant_admin_ctx, own_id, &features_cmd),
            Err(AppError::Forbidden(_))
        ));

        // Modifying slug, name, status, or suspension reasons blocked for tenant:admin
        for restricted in [
            UpdateTenantCommand {
                slug: Some("hacked".to_string()),
                ..valid_self_cmd.clone()
            },
            UpdateTenantCommand {
                name: Some("Hacked".to_string()),
                ..valid_self_cmd.clone()
            },
            UpdateTenantCommand {
                status: Some("SUSPENDED".to_string()),
                ..valid_self_cmd.clone()
            },
            UpdateTenantCommand {
                add_suspension_reason: Some("BILLING".to_string()),
                ..valid_self_cmd.clone()
            },
            UpdateTenantCommand {
                remove_suspension_reason: Some("BILLING".to_string()),
                ..valid_self_cmd.clone()
            },
            UpdateTenantCommand {
                suspension_reasons: Some(vec![]),
                ..valid_self_cmd.clone()
            },
        ] {
            assert!(matches!(
                authorize_patch_tenant(&tenant_admin_ctx, own_id, &restricted),
                Err(AppError::Forbidden(_))
            ));
        }

        // platform:admin allowed on any tenant including features
        assert!(authorize_patch_tenant(&platform_admin_ctx, other_id, &features_cmd).unwrap());
    }
}
