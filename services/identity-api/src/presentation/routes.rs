use super::api_key_handlers::{self, *};
use super::auth_handlers::{self, *};
use super::customer_auth_admin_handlers::{self, *};
use super::customer_auth_handlers::{self, *};
use super::state::AppState;
use super::tenant_deployment_handlers::{self, *};
use super::tenant_handlers::{self, *};
use super::tenant_webhook_handlers::{self, *};
use super::user_handlers::{self, *};
use crate::application::use_cases::{
    AdminActivationTokenPayload, AdminCreateCustomerAccountCommand,
    AdminCreatedCustomerAccountResponse, AdminIssuedActivationTokenResponse,
    AdminUpdateCustomerAccountCommand, ChangePasswordCommand, CreateApiKeyCommand,
    CreateTenantCommand, CreateTenantUserCommand, CreateTenantWebhookCommand,
    CustomerEmailVerificationRequestCommand, CustomerEmailVerifyCommand, CustomerLoginCommand,
    CustomerLogoutCommand, CustomerOAuthExchangeCommand, CustomerOAuthStartCommand,
    CustomerOtpRequestCommand, CustomerOtpVerifyCommand, CustomerPasswordForgotCommand,
    CustomerPasswordResetCommand, CustomerRefreshCommand, CustomerRegisterCommand, LoginCommand,
    LogoutCommand, PatchTenantDeploymentCommand, RefreshCommand, RequestPasswordResetCommand,
    ResetPasswordCommand, SwitchTenantCommand, SwitchTenantTokenResponse,
    UpdateCustomerProfileCommand, UpdateTenantCommand, UpdateTenantUserRolesCommand,
    UpdateTenantWebhookCommand, UpsertCustomerAuthConfigCommand,
    UpsertCustomerOAuthProviderCommand, UpsertTenantDeploymentCommand,
};
use crate::domain::models::{
    ApiKeySummary, AuthTokenResponse, AuthUserInfo, CreatedApiKey, CreatedTenantUser,
    CustomDomainStatus, CustomerAccountView, CustomerAuthCodeRequestResponse, CustomerAuthConfig,
    CustomerAuthPublicConfig, CustomerAuthTokenPurpose, CustomerAuthTokenResponse,
    CustomerIdentity, CustomerOAuthProviderAdminView, CustomerOAuthStartResponse, DeploymentMode,
    IssuedCustomerAuthDelivery, IssuedPasswordResetToken, PasswordResetRequestResponse,
    ProvisioningStatus, PublicOAuthProviderInfo, PublicTenantBranding, RuntimeMode, SiteTier,
    Tenant, TenantDeployment, TenantSelectionOption, TenantSiteStatus, TenantUser, TenantWebhook,
    TenantWebhookEvent, FEATURE_CUSTOMER_AUTH,
};
use crate::domain::scopes::{
    ApiKeyScopeCatalog, ScopeApiGroup, ScopeDefinition, ScopeFeatureGroup,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post, put},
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
        tenant_handlers::get_public_tenant_branding,
        tenant_handlers::get_tenant,
        tenant_handlers::patch_tenant,
        tenant_handlers::delete_tenant,
        tenant_handlers::list_tenant_users,
        tenant_handlers::create_tenant_user,
        tenant_handlers::delete_tenant_user,
        tenant_handlers::list_tenant_api_keys,
        tenant_handlers::create_tenant_api_key,
        tenant_handlers::revoke_tenant_api_key,
        tenant_deployment_handlers::get_tenant_deployment,
        tenant_deployment_handlers::upsert_tenant_deployment,
        tenant_deployment_handlers::patch_tenant_deployment,
        tenant_deployment_handlers::delete_tenant_deployment,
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
        user_handlers::delete_user,
        customer_auth_handlers::get_public_config,
        customer_auth_handlers::register_customer,
        customer_auth_handlers::login_customer,
        customer_auth_handlers::request_customer_otp,
        customer_auth_handlers::verify_customer_otp,
        customer_auth_handlers::forgot_customer_password,
        customer_auth_handlers::reset_customer_password,
        customer_auth_handlers::request_customer_email_verification,
        customer_auth_handlers::verify_customer_email,
        customer_auth_handlers::oauth_start,
        customer_auth_handlers::oauth_exchange,
        customer_auth_handlers::refresh_customer_token,
        customer_auth_handlers::logout_customer,
        customer_auth_handlers::get_customer_me,
        customer_auth_handlers::update_customer_me,
        customer_auth_handlers::delete_customer_me,
        customer_auth_admin_handlers::admin_get_config,
        customer_auth_admin_handlers::admin_upsert_config,
        customer_auth_admin_handlers::admin_list_providers,
        customer_auth_admin_handlers::admin_upsert_provider,
        customer_auth_admin_handlers::admin_delete_provider,
        customer_auth_admin_handlers::admin_list_accounts,
        customer_auth_admin_handlers::admin_create_account,
        customer_auth_admin_handlers::admin_issue_activation_token,
        customer_auth_admin_handlers::admin_update_account,
        customer_auth_admin_handlers::admin_revoke_sessions,
        customer_auth_admin_handlers::admin_delete_account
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
            ApiResponse<PublicTenantBranding>,
            PublicTenantBranding,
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
            ApiResponse<TenantDeployment>,
            TenantDeployment,
            DeploymentMode,
            SiteTier,
            RuntimeMode,
            CustomDomainStatus,
            ProvisioningStatus,
            UpsertTenantDeploymentCommand,
            PatchTenantDeploymentCommand,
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
            UpdateTenantUserRolesCommand,
            CustomerAuthConfig,
            CustomerAuthPublicConfig,
            PublicOAuthProviderInfo,
            CustomerOAuthProviderAdminView,
            CustomerIdentity,
            CustomerAccountView,
            CustomerAuthTokenResponse,
            CustomerOAuthStartResponse,
            CustomerAuthTokenPurpose,
            IssuedCustomerAuthDelivery,
            CustomerAuthCodeRequestResponse,
            RevokeSessionsResult,
            CustomerRegisterCommand,
            CustomerLoginCommand,
            CustomerRefreshCommand,
            CustomerLogoutCommand,
            UpdateCustomerProfileCommand,
            CustomerOtpRequestCommand,
            CustomerOtpVerifyCommand,
            CustomerPasswordForgotCommand,
            CustomerPasswordResetCommand,
            CustomerEmailVerificationRequestCommand,
            CustomerEmailVerifyCommand,
            CustomerOAuthStartCommand,
            CustomerOAuthExchangeCommand,
            UpsertCustomerAuthConfigCommand,
            UpsertCustomerOAuthProviderCommand,
            AdminCreateCustomerAccountCommand,
            AdminActivationTokenPayload,
            AdminCreatedCustomerAccountResponse,
            AdminIssuedActivationTokenResponse,
            AdminUpdateCustomerAccountCommand,
            ApiResponse<AdminCreatedCustomerAccountResponse>,
            ApiResponse<AdminIssuedActivationTokenResponse>,
            ApiResponse<CustomerAuthPublicConfig>,
            ApiResponse<CustomerAuthConfig>,
            ApiResponse<CustomerAuthTokenResponse>,
            ApiResponse<CustomerOAuthStartResponse>,
            ApiResponse<CustomerAuthCodeRequestResponse>,
            ApiResponse<CustomerAccountView>,
            PaginatedApiResponse<CustomerAccountView>,
            ApiResponse<CustomerOAuthProviderAdminView>,
            ApiResponse<Vec<CustomerOAuthProviderAdminView>>,
            ApiResponse<RevokeSessionsResult>
        )
    ),
    tags(
        (name = "Health", description = "Service lifecycle and readiness endpoints"),
        (name = "Auth", description = "Native RS256 authentication, JWKS, refresh token rotation, and password management"),
        (name = "Customer Auth (B2C)", description = "Isolated end-customer B2C authentication (password, OTP, social OAuth PKCE, refresh rotation, /me)"),
        (name = "Customer Auth Admin", description = "Per-tenant B2C customer auth configuration, OAuth providers, and customer account management"),
        (name = "Tenants", description = "Platform tenant provisioning (requires platform:admin)"),
        (name = "Tenant Deployments", description = "Platform-managed website deployment metadata, domains, and provisioning status (requires platform:admin)"),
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

    let customer_auth_admin_routes = Router::new()
        .route(
            "/v1/customer-auth/admin/config",
            get(admin_get_config).put(admin_upsert_config),
        )
        .route(
            "/v1/customer-auth/admin/providers",
            get(admin_list_providers),
        )
        .route(
            "/v1/customer-auth/admin/providers/{provider}",
            put(admin_upsert_provider).delete(admin_delete_provider),
        )
        .route(
            "/v1/customer-auth/admin/accounts",
            get(admin_list_accounts).post(admin_create_account),
        )
        .route(
            "/v1/customer-auth/admin/accounts/{id}",
            patch(admin_update_account).delete(admin_delete_account),
        )
        .route(
            "/v1/customer-auth/admin/accounts/{id}/activation-token",
            post(admin_issue_activation_token),
        )
        .route(
            "/v1/customer-auth/admin/accounts/{id}/revoke-sessions",
            post(admin_revoke_sessions),
        )
        .layer(require_feature_layer(&state, FEATURE_CUSTOMER_AUTH));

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
        // Tenants (platform:admin) + sanitized API-key site status & public branding endpoints
        .route("/v1/tenants", get(list_tenants).post(create_tenant))
        .route("/v1/tenants/me/status", get(get_my_tenant_status))
        .route(
            "/v1/tenants/by-slug/{slug}/branding",
            get(get_public_tenant_branding),
        )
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
        // Tenant Website Deployments (platform:admin only, RLS-scoped to target tenant)
        .route(
            "/v1/tenants/{id}/deployment",
            get(get_tenant_deployment)
                .put(upsert_tenant_deployment)
                .patch(patch_tenant_deployment)
                .delete(delete_tenant_deployment),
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
        // B2C Customer Auth (public / tenant BFF / CustomerContext)
        .route(
            "/v1/customer-auth/{tenant_slug}/public-config",
            get(get_public_config),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/register",
            post(register_customer),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/login",
            post(login_customer),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/otp/request",
            post(request_customer_otp),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/otp/verify",
            post(verify_customer_otp),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/password/forgot",
            post(forgot_customer_password),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/password/reset",
            post(reset_customer_password),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/email/verification/request",
            post(request_customer_email_verification),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/email/verify",
            post(verify_customer_email),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/oauth/{provider}/start",
            post(oauth_start),
        )
        .route(
            "/v1/customer-auth/{tenant_slug}/oauth/{provider}/exchange",
            post(oauth_exchange),
        )
        .route("/v1/customer-auth/refresh", post(refresh_customer_token))
        .route("/v1/customer-auth/logout", post(logout_customer))
        .route(
            "/v1/customer-auth/me",
            get(get_customer_me)
                .patch(update_customer_me)
                .delete(delete_customer_me),
        )
        .merge(customer_auth_admin_routes)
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
