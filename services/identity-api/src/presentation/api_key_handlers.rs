use super::state::AppState;
use super::tenant_handlers::SCOPE_PLATFORM_ADMIN;
use crate::application::use_cases::{
    CreateApiKeyCommand, CreateApiKeyUseCase, ListApiKeysUseCase, RevokeApiKeyUseCase,
};
use crate::domain::models::{ApiKeySummary, CreatedApiKey};
use crate::domain::scopes::{
    api_key_scope_catalog, is_allowed_api_key_scope, is_privileged_escalation_scope,
    is_valid_scope_identifier, required_any_feature_for_scope, ApiKeyScopeCatalog,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::{resolve_enabled_features_from_json, TenantContext};
use std::collections::HashSet;
use uuid::Uuid;

/// Required scope for tenant-level administration.
pub const SCOPE_TENANT_ADMIN: &str = "tenant:admin";

/// Granular scope for reading tenant users and API keys.
pub const SCOPE_IDENTITY_READ: &str = "identity:read";

/// Granular scope for managing tenant users and API keys (never platform:admin).
pub const SCOPE_IDENTITY_WRITE: &str = "identity:write";

fn require_identity_read(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope(SCOPE_IDENTITY_READ)
        || ctx.has_scope(SCOPE_IDENTITY_WRITE)
        || ctx.has_scope(SCOPE_TENANT_ADMIN)
        || ctx.has_scope(SCOPE_PLATFORM_ADMIN)
    {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'identity:read', 'identity:write', 'tenant:admin', or 'platform:admin'"
                .to_string(),
        ))
    }
}

fn require_identity_write(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope(SCOPE_IDENTITY_WRITE)
        || ctx.has_scope(SCOPE_TENANT_ADMIN)
        || ctx.has_scope(SCOPE_PLATFORM_ADMIN)
    {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'identity:write', 'tenant:admin', or 'platform:admin'"
                .to_string(),
        ))
    }
}

const MAX_SCOPES_PER_KEY: usize = 64;

pub(crate) fn validate_and_authorize_scopes(
    _ctx: &TenantContext,
    scopes: &[String],
) -> Result<Vec<String>, AppError> {
    if scopes.is_empty() {
        return Err(AppError::UnprocessableEntity {
            message: "At least one scope must be selected for an API key".to_string(),
            errors: vec![
                ValidationErrorDetail::new("scopes", "scopes cannot be empty")
                    .with_code("scopes_required"),
            ],
        });
    }
    if scopes.len() > MAX_SCOPES_PER_KEY {
        return Err(AppError::UnprocessableEntity {
            message: format!("Too many scopes: maximum {MAX_SCOPES_PER_KEY} allowed"),
            errors: vec![ValidationErrorDetail::new(
                "scopes",
                format!("Maximum {MAX_SCOPES_PER_KEY} scopes allowed per API key"),
            )
            .with_code("max_items")],
        });
    }

    let mut normalized = Vec::with_capacity(scopes.len());
    for scope in scopes {
        let trimmed = scope.trim();
        if is_privileged_escalation_scope(trimmed) {
            return Err(AppError::Forbidden(format!(
                "Scope '{trimmed}' cannot be assigned to an API key (privileged scopes are not mintable)"
            )));
        }
        if !is_valid_scope_identifier(trimmed) {
            return Err(AppError::UnprocessableEntity {
                message: format!(
                    "Invalid scope identifier '{scope}': must be 1..=64 ASCII characters matching [a-zA-Z0-9:_-]"
                ),
                errors: vec![ValidationErrorDetail::new(
                    "scopes",
                    format!("Invalid scope format: '{scope}'"),
                )
                .with_code("invalid_scope_format")],
            });
        }
        if !is_allowed_api_key_scope(trimmed) {
            return Err(AppError::UnprocessableEntity {
                message: format!("Unknown or disallowed scope '{trimmed}'"),
                errors: vec![ValidationErrorDetail::new(
                    "scopes",
                    format!("Scope '{trimmed}' is not in the official API key scope whitelist"),
                )
                .with_code("scope_not_allowed")],
            });
        }
        if !normalized.iter().any(|s| s == trimmed) {
            normalized.push(trimmed.to_string());
        }
    }
    Ok(normalized)
}

/// Ensures no requested API key scope targets a commercial module disabled for the tenant.
pub(crate) fn validate_scopes_against_enabled_features(
    scopes: &[String],
    enabled_features: &HashSet<String>,
) -> Result<(), AppError> {
    for scope in scopes {
        if let Some(required_any) = required_any_feature_for_scope(scope) {
            if !required_any.iter().any(|f| enabled_features.contains(*f)) {
                return Err(AppError::ModuleDisabled(format!(
                    "Cannot grant scope '{scope}' because its required module ({}) is disabled for this tenant",
                    required_any.join(" or ")
                )));
            }
        }
    }
    Ok(())
}

/// Returns the official catalog of granular API key scopes grouped by API and functionality.
#[utoipa::path(
    get,
    path = "/v1/api-keys/scopes",
    tag = "API Keys",
    responses(
        (status = 200, description = "Official API key scope catalog", body = ApiResponse<ApiKeyScopeCatalog>),
        (status = 403, description = "Forbidden: requires identity:read, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_api_key_scopes(ctx: TenantContext) -> Result<impl IntoResponse, AppError> {
    require_identity_read(&ctx)?;
    Ok(Json(ApiResponse::ok(api_key_scope_catalog())))
}

/// Mints a new API key for the authenticated tenant, returning the plaintext secret ONCE.
#[utoipa::path(
    post,
    path = "/v1/api-keys",
    tag = "API Keys",
    request_body = CreateApiKeyCommand,
    responses(
        (status = 201, description = "API key minted (plaintext returned once)", body = ApiResponse<CreatedApiKey>),
        (status = 403, description = "Forbidden: requires identity:write, tenant:admin, or platform:admin; rejects privileged scopes", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error: empty or disallowed scopes", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_api_key(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(mut cmd): Json<CreateApiKeyCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_identity_write(&ctx)?;
    cmd.scopes = validate_and_authorize_scopes(&ctx, &cmd.scopes)?;
    if let Some(tenant) = state.tenant_repo.find_by_id(ctx.tenant_id).await? {
        let raw_features = tenant
            .config
            .get("features")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let enabled = resolve_enabled_features_from_json(&raw_features);
        validate_scopes_against_enabled_features(&cmd.scopes, &enabled)?;
    } else if let Some(ref enabled) = ctx.enabled_features {
        validate_scopes_against_enabled_features(&cmd.scopes, enabled)?;
    }
    let use_case = CreateApiKeyUseCase::new(state.api_key_repo.clone());
    let created = use_case.execute(ctx.tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "API key created. Store the raw_key securely — it will not be shown again.",
        )),
    ))
}

/// Lists all API keys for the authenticated tenant (prefix and metadata only).
#[utoipa::path(
    get,
    path = "/v1/api-keys",
    tag = "API Keys",
    responses(
        (status = 200, description = "List of API key summaries", body = ApiResponse<Vec<ApiKeySummary>>),
        (status = 403, description = "Forbidden: requires identity:read, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_api_keys(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_identity_read(&ctx)?;
    let use_case = ListApiKeysUseCase::new(state.api_key_repo.clone());
    let keys = use_case.execute(ctx.tenant_id).await?;
    Ok(Json(ApiResponse::ok(keys)))
}

/// Revokes an API key by ID within the authenticated tenant.
#[utoipa::path(
    delete,
    path = "/v1/api-keys/{id}",
    tag = "API Keys",
    params(
        ("id" = Uuid, Path, description = "API key unique identifier")
    ),
    responses(
        (status = 200, description = "API key revoked successfully", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires identity:write, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "API key not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn revoke_api_key(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_identity_write(&ctx)?;
    let use_case = RevokeApiKeyUseCase::new(state.api_key_repo.clone());
    use_case.execute(ctx.tenant_id, id).await?;
    state
        .api_key_validator
        .invalidate_tenant(ctx.tenant_id)
        .await;
    Ok(Json(ApiResponse::message("API key revoked successfully")))
}
