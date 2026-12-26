use super::customer_auth_handlers::customer_auth_error_to_response;
use super::state::AppState;
use crate::application::use_cases::customer_auth_use_cases::{
    AdminCreateCustomerAccountCommand, AdminCreatedCustomerAccountResponse,
    AdminIssuedActivationTokenResponse, AdminListCustomerAccountsQuery,
    AdminUpdateCustomerAccountCommand, UpsertCustomerAuthConfigCommand,
    UpsertCustomerOAuthProviderCommand,
};
use crate::domain::models::{
    CustomerAccountView, CustomerAuthConfig, CustomerOAuthProviderAdminView,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::{ApiResponse, PaginatedApiResponse, PaginationMeta};
use ikeda_core::tenant::TenantContext;
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RevokeSessionsResult {
    pub revoked_sessions: u64,
}

fn require_customer_auth_service(
    state: &AppState,
) -> Result<&crate::application::use_cases::customer_auth_use_cases::CustomerAuthService, AppError>
{
    state.customer_auth.as_deref().ok_or_else(|| {
        AppError::InternalServerError("Customer Auth service is not initialized".to_string())
    })
}

/// Retrieves the tenant's B2C customer auth configuration (`customer_auth:read` / `tenant:admin`).
#[utoipa::path(
    get,
    path = "/v1/customer-auth/admin/config",
    tag = "Customer Auth Admin",
    responses(
        (status = 200, description = "Tenant customer auth config", body = ApiResponse<CustomerAuthConfig>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_get_config(State(state): State<AppState>, ctx: TenantContext) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_get_config(&ctx).await {
        Ok(cfg) => (StatusCode::OK, Json(ApiResponse::ok(cfg))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Updates the tenant's B2C customer auth configuration (`customer_auth:write` / `tenant:admin`).
#[utoipa::path(
    put,
    path = "/v1/customer-auth/admin/config",
    tag = "Customer Auth Admin",
    request_body = UpsertCustomerAuthConfigCommand,
    responses(
        (status = 200, description = "Updated customer auth config", body = ApiResponse<CustomerAuthConfig>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_upsert_config(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<UpsertCustomerAuthConfigCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_upsert_config(&ctx, cmd).await {
        Ok(cfg) => (StatusCode::OK, Json(ApiResponse::ok(cfg))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Lists configured OAuth providers for the tenant with secrets redacted (`has_client_secret` only).
#[utoipa::path(
    get,
    path = "/v1/customer-auth/admin/providers",
    tag = "Customer Auth Admin",
    responses(
        (status = 200, description = "Configured OAuth providers (redacted)", body = ApiResponse<Vec<CustomerOAuthProviderAdminView>>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_list_providers(State(state): State<AppState>, ctx: TenantContext) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_list_providers(&ctx).await {
        Ok(list) => (StatusCode::OK, Json(ApiResponse::ok(list))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Creates or updates a tenant OAuth provider (`google`, `facebook`) encrypting `client_secret` with AES-256-GCM.
#[utoipa::path(
    put,
    path = "/v1/customer-auth/admin/providers/{provider}",
    tag = "Customer Auth Admin",
    params(("provider" = String, Path, description = "OAuth provider key (e.g. google, facebook)")),
    request_body = UpsertCustomerOAuthProviderCommand,
    responses(
        (status = 200, description = "Saved OAuth provider (secret redacted)", body = ApiResponse<CustomerOAuthProviderAdminView>),
        (status = 400, description = "Unsupported provider or missing initial secret", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_upsert_provider(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(provider): Path<String>,
    Json(cmd): Json<UpsertCustomerOAuthProviderCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_upsert_provider(&ctx, &provider, cmd).await {
        Ok(view) => (StatusCode::OK, Json(ApiResponse::ok(view))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Deletes a configured OAuth provider for the tenant.
#[utoipa::path(
    delete,
    path = "/v1/customer-auth/admin/providers/{provider}",
    tag = "Customer Auth Admin",
    params(("provider" = String, Path, description = "OAuth provider key")),
    responses(
        (status = 200, description = "Provider deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Provider not configured", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_delete_provider(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(provider): Path<String>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_delete_provider(&ctx, &provider).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("OAuth provider deleted")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Lists and searches tenant customer accounts with linked OAuth identities.
#[utoipa::path(
    get,
    path = "/v1/customer-auth/admin/accounts",
    tag = "Customer Auth Admin",
    params(AdminListCustomerAccountsQuery),
    responses(
        (status = 200, description = "Paginated customer accounts", body = PaginatedApiResponse<CustomerAccountView>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_list_accounts(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<AdminListCustomerAccountsQuery>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_list_accounts(&ctx, query).await {
        Ok((items, page, limit, total)) => {
            let meta = PaginationMeta::new(page, limit, total);
            (
                StatusCode::OK,
                Json(PaginatedApiResponse::with_pagination(items, meta)),
            )
                .into_response()
        }
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Creates a B2C customer account without a password and optionally issues an initial single-use activation token.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/admin/accounts",
    tag = "Customer Auth Admin",
    request_body = AdminCreateCustomerAccountCommand,
    responses(
        (status = 201, description = "Customer account created", body = ApiResponse<AdminCreatedCustomerAccountResponse>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Duplicate email (CUSTOMER_ACCOUNT_ALREADY_EXISTS) or CRM link (CRM_CLIENT_ALREADY_LINKED)", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_create_account(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<AdminCreateCustomerAccountCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_create_account(&ctx, cmd).await {
        Ok(res) => (
            StatusCode::CREATED,
            Json(ApiResponse::created(res, "Customer account created")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Re-issues a single-use activation / password-setup token for an active customer account.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/admin/accounts/{id}/activation-token",
    tag = "Customer Auth Admin",
    params(("id" = Uuid, Path, description = "Customer account UUID")),
    responses(
        (status = 200, description = "Activation token issued", body = ApiResponse<AdminIssuedActivationTokenResponse>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Customer account not found", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Customer account is suspended or inactive", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_issue_activation_token(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(account_id): Path<Uuid>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_issue_activation_token(&ctx, account_id).await {
        Ok(res) => (StatusCode::OK, Json(ApiResponse::ok(res))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Updates a customer account's active status or links/unlinks `crm_client_id`.
#[utoipa::path(
    patch,
    path = "/v1/customer-auth/admin/accounts/{id}",
    tag = "Customer Auth Admin",
    params(("id" = Uuid, Path, description = "Customer account UUID")),
    request_body = AdminUpdateCustomerAccountCommand,
    responses(
        (status = 200, description = "Updated customer account", body = ApiResponse<CustomerAccountView>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Customer account not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_update_account(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(account_id): Path<Uuid>,
    Json(cmd): Json<AdminUpdateCustomerAccountCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_update_account(&ctx, account_id, cmd).await {
        Ok(view) => (StatusCode::OK, Json(ApiResponse::ok(view))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Revokes all active refresh token sessions for a customer account.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/admin/accounts/{id}/revoke-sessions",
    tag = "Customer Auth Admin",
    params(("id" = Uuid, Path, description = "Customer account UUID")),
    responses(
        (status = 200, description = "Active sessions revoked", body = ApiResponse<RevokeSessionsResult>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Customer account not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_revoke_sessions(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(account_id): Path<Uuid>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_revoke_sessions(&ctx, account_id).await {
        Ok(revoked_sessions) => (
            StatusCode::OK,
            Json(ApiResponse::ok(RevokeSessionsResult { revoked_sessions })),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Soft-deletes a customer account and revokes all active sessions.
#[utoipa::path(
    delete,
    path = "/v1/customer-auth/admin/accounts/{id}",
    tag = "Customer Auth Admin",
    params(("id" = Uuid, Path, description = "Customer account UUID")),
    responses(
        (status = 200, description = "Customer account soft-deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Customer account not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn admin_delete_account(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(account_id): Path<Uuid>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.admin_delete_account(&ctx, account_id).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Customer account deleted")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}
