use super::api_key_handlers::{self, *};
use super::auth_handlers::{self, *};
use super::state::AppState;
use super::tenant_handlers::{self, *};
use super::tenant_webhook_handlers::{self, *};
use super::user_handlers::{self, *};
use crate::application::use_cases::{
    ChangePasswordCommand, CreateApiKeyCommand, CreateTenantCommand, CreateTenantUserCommand,
    CreateTenantWebhookCommand, LoginCommand, LogoutCommand, RefreshCommand,
    RequestPasswordResetCommand, ResetPasswordCommand, SwitchTenantCommand,
    SwitchTenantTokenResponse, UpdateTenantCommand, UpdateTenantUserRolesCommand,
    UpdateTenantWebhookCommand,
};
use crate::domain::models::{
    ApiKeySummary, AuthTokenResponse, AuthUserInfo, CreatedApiKey, CreatedTenantUser,
    IssuedPasswordResetToken, PasswordResetRequestResponse, Tenant, TenantSelectionOption,
    TenantSiteStatus, TenantUser, TenantWebhook, TenantWebhookEvent,
};
use crate::domain::scopes::{
    ApiKeyScopeCatalog, ScopeApiGroup, ScopeDefinition, ScopeFeatureGroup,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::webhooks::{
    WebhookFlushItemResult, WebhookFlushSummary, WebhookTestResult, WebhookTriggerMode,
};
use ikeda_core::RouterOptions;
use serde::{Deserialize, Serialize};
use utoipa::{OpenApi, ToSchema};
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Health status response payload.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: String,
    pub service: String,
    pub version: String,
}

/// OpenAPI documentation schema definition for Identity API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        auth_handlers::jwks_endpoint,
        auth_handlers::login,
        auth_handlers::refresh_token,
        auth_handlers::logout,
        auth_handlers::change_password,
        auth_handlers::switch_tenant,
        auth_handlers::request_password_reset,
        auth_handlers::reset_password,
        tenant_handlers::list_tenants,
        tenant_handlers::create_tenant,
        tenant_handlers::get_my_tenant_status,
        tenant_handlers::get_tenant,
        tenant_handlers::patch_tenant,
        tenant_handlers::delete_tenant,
        tenant_handlers::list_tenant_users,
        tenant_handlers::create_tenant_user,
        tenant_handlers::delete_tenant_user,
        tenant_handlers::list_tenant_api_keys,
        tenant_handlers::create_tenant_api_key,
        tenant_handlers::revoke_tenant_api_key,
        tenant_webhook_handlers::list_tenant_webhooks,
        tenant_webhook_handlers::create_tenant_webhook,
        tenant_webhook_handlers::update_tenant_webhook,
        tenant_webhook_handlers::delete_tenant_webhook,
        tenant_webhook_handlers::test_tenant_webhook,
        tenant_webhook_handlers::flush_all_tenant_webhooks,
        tenant_webhook_handlers::flush_tenant_webhook,
        tenant_webhook_handlers::qstash_flush_webhooks_callback,
        api_key_handlers::list_api_key_scopes,
        api_key_handlers::create_api_key,
        api_key_handlers::list_api_keys,
        api_key_handlers::revoke_api_key,
        user_handlers::create_user,
        user_handlers::list_users,
        user_handlers::update_user_roles,
        user_handlers::delete_user
    ),
    components(
        schemas(
            HealthStatus,
            PaginationMeta,
            ApiResponse<HealthStatus>,
            ApiResponse<AuthTokenResponse>,
            ApiResponse<SwitchTenantTokenResponse>,
            ApiResponse<PasswordResetRequestResponse>,
            RequestPasswordResetCommand,
            ResetPasswordCommand,
            IssuedPasswordResetToken,
            PasswordResetRequestResponse,
            SwitchTenantCommand,
            SwitchTenantTokenResponse,
            ApiResponse<Tenant>,
            ApiResponse<TenantSiteStatus>,
            TenantSiteStatus,
            PaginatedApiResponse<Tenant>,
            ApiResponse<CreatedApiKey>,
            ApiResponse<Vec<ApiKeySummary>>,
            ApiResponse<ApiKeyScopeCatalog>,
            ApiKeyScopeCatalog,
            ScopeApiGroup,
            ScopeFeatureGroup,
            ScopeDefinition,
            ApiResponse<CreatedTenantUser>,
            ApiResponse<TenantUser>,
            ApiResponse<Vec<TenantUser>>,
            ApiResponse<TenantWebhook>,
            ApiResponse<Vec<TenantWebhook>>,
            ApiResponse<WebhookTestResult>,
            ApiResponse<WebhookFlushSummary>,
            TenantWebhook,
            TenantWebhookEvent,
            WebhookTriggerMode,
            WebhookTestResult,
            WebhookFlushItemResult,
            WebhookFlushSummary,
            CreateTenantWebhookCommand,
            UpdateTenantWebhookCommand,
            AuthTokenResponse,
            AuthUserInfo,
            TenantSelectionOption,
            LoginCommand,
            RefreshCommand,
            LogoutCommand,
            ChangePasswordCommand,
            Tenant,
            CreateTenantCommand,
            UpdateTenantCommand,
            ApiKeySummary,
            CreatedApiKey,
            CreateApiKeyCommand,
            TenantUser,
            CreatedTenantUser,
            CreateTenantUserCommand,
            UpdateTenantUserRolesCommand
        )
    ),
    tags(
        (name = "Health", description = "Service lifecycle and readiness endpoints"),
        (name = "Auth", description = "Native RS256 authentication, JWKS, refresh token rotation, and password management"),
        (name = "Tenants", description = "Platform tenant provisioning (requires platform:admin)"),
        (name = "Tenant Webhooks", description = "Platform-managed site rebuild Deploy Hooks triggered on tenant feature/status changes (DEBOUNCED >= 70s or MANUAL)"),
        (name = "Internal", description = "Signed Upstash QStash internal callbacks"),
        (name = "API Keys", description = "Per-tenant M2M API key lifecycle (requires tenant:admin or platform:admin)"),
        (name = "Users", description = "Tenant user provisioning with Argon2id credentials")
    ),
    info(
        title = "IkedaDev Identity API",
        version = "0.1.0",
        description = "Multi-tenant orchestrator for platform Tenants, M2M API Keys, Native Auth (Argon2id + RS256 JWKS), and Users."
    )
)]
pub struct ApiDoc;

/// Health check endpoint.
#[utoipa::path(
    get,
    path = "/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service is operational", body = ApiResponse<HealthStatus>)
    )
)]
pub async fn health_check() -> ApiResponse<HealthStatus> {
    ApiResponse::ok(HealthStatus {
        status: "healthy".to_string(),
        service: "identity-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds the Identity presentation router using default standalone mount options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds the Identity presentation router with explicit mounting options (standalone or monolith).
pub fn build_router(state: AppState, opts: RouterOptions) -> Router {
    let mut openapi = ApiDoc::openapi();
    if !opts.mount_prefix.is_empty() {
        openapi.servers = Some(vec![utoipa::openapi::Server::new(
            opts.mount_prefix.clone(),
        )]);
    }
    let openapi_url = opts.openapi_url();
    let swagger_redirect = opts.swagger_ui_redirect_url();

    Router::new()
        .route("/health", get(health_check))
        // Native Auth & JWKS
        .route("/.well-known/jwks.json", get(jwks_endpoint))
        .route("/v1/auth/login", post(login))
        .route("/v1/auth/refresh", post(refresh_token))
        .route("/v1/auth/logout", post(logout))
        .route("/v1/auth/change-password", post(change_password))
        .route("/v1/auth/switch-tenant", post(switch_tenant))
        .route(
            "/v1/auth/password-reset/request",
            post(request_password_reset),
        )
        .route("/v1/auth/reset-password", post(reset_password))
        // Tenants (platform:admin) + sanitized API-key site status endpoint
        .route("/v1/tenants", get(list_tenants).post(create_tenant))
        .route("/v1/tenants/me/status", get(get_my_tenant_status))
        .route(
            "/v1/tenants/{id}",
            get(get_tenant).patch(patch_tenant).delete(delete_tenant),
        )
        .route(
            "/v1/tenants/{id}/users",
            get(list_tenant_users).post(create_tenant_user),
        )
        .route(
            "/v1/tenants/{id}/users/{user_id}",
            delete(delete_tenant_user),
        )
        .route(
            "/v1/tenants/{id}/api-keys",
            get(list_tenant_api_keys).post(create_tenant_api_key),
        )
        .route(
            "/v1/tenants/{id}/api-keys/{key_id}",
            delete(revoke_tenant_api_key),
        )
        // Tenant Lifecycle Deploy Hooks (platform:admin only, RLS-scoped to target tenant)
        .route(
            "/v1/tenants/{id}/webhooks",
            get(list_tenant_webhooks).post(create_tenant_webhook),
        )
        .route(
            "/v1/tenants/{id}/webhooks/flush",
            post(flush_all_tenant_webhooks),
        )
        .route(
            "/v1/tenants/{id}/webhooks/{webhook_id}",
            patch(update_tenant_webhook).delete(delete_tenant_webhook),
        )
        .route(
            "/v1/tenants/{id}/webhooks/{webhook_id}/test",
            post(test_tenant_webhook),
        )
        .route(
            "/v1/tenants/{id}/webhooks/{webhook_id}/flush",
            post(flush_tenant_webhook),
        )
        // Internal QStash callback for debounced tenant lifecycle webhooks
        .route(
            "/v1/internal/qstash/flush-webhooks",
            post(qstash_flush_webhooks_callback),
        )
        // API Keys (identity:read / identity:write / tenant:admin / platform:admin)
        .route("/v1/api-keys/scopes", get(list_api_key_scopes))
        .route("/v1/api-keys", post(create_api_key).get(list_api_keys))
        .route("/v1/api-keys/{id}", delete(revoke_api_key))
        // Tenant Users
        .route("/v1/users", post(create_user).get(list_users))
        .route("/v1/users/{id}", delete(delete_user))
        .route("/v1/users/{id}/roles", patch(update_user_roles))
        // OpenAPI JSON + Swagger UI (prefix-aware for monolith nesting)
        .route("/openapi.json", get(move || async move { Json(openapi) }))
        .route(
            "/swagger-ui",
            get(move || async move { axum::response::Redirect::to(&swagger_redirect) }),
        )
        .nest(
            "/swagger-ui/",
            Router::from(SwaggerUi::new("/").config(SwaggerConfig::from(openapi_url))),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(state)
}
