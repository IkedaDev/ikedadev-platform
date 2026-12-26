use super::state::AppState;
use crate::application::use_cases::customer_auth_use_cases::{
    CustomerAuthError, CustomerEmailVerificationRequestCommand, CustomerEmailVerifyCommand,
    CustomerLoginCommand, CustomerLogoutCommand, CustomerOAuthExchangeCommand,
    CustomerOAuthStartCommand, CustomerOtpRequestCommand, CustomerOtpVerifyCommand,
    CustomerPasswordForgotCommand, CustomerPasswordResetCommand, CustomerRefreshCommand,
    CustomerRegisterCommand, UpdateCustomerProfileCommand,
};
use crate::domain::models::{
    ClientMeta, CustomerAccountView, CustomerAuthCodeRequestResponse, CustomerAuthPublicConfig,
    CustomerAuthTokenResponse, CustomerOAuthStartResponse,
};
use axum::{
    extract::{ConnectInfo, Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::{CustomerContext, TenantContext};
use serde_json::json;
use std::net::SocketAddr;

fn extract_client_meta(
    headers: &HeaderMap,
    peer_addr: Option<SocketAddr>,
    trust_forwarded_for: bool,
) -> ClientMeta {
    let ip_address = if trust_forwarded_for {
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.rsplit(',').next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                headers
                    .get("x-real-ip")
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
    } else {
        None
    }
    .or_else(|| peer_addr.map(|addr| addr.ip().to_string()));

    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(256).collect());

    ClientMeta {
        ip_address,
        user_agent,
    }
}

pub(crate) fn customer_auth_error_to_response(err: CustomerAuthError) -> Response {
    match err {
        CustomerAuthError::ForbiddenWithCode { code, message } => (
            StatusCode::FORBIDDEN,
            Json(ApiResponse::<serde_json::Value>::error_with_code(
                code,
                message,
                serde_json::Value::Null,
            )),
        )
            .into_response(),
        CustomerAuthError::RateLimited { retry_after_secs } => {
            let mut resp = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ApiResponse::error_with_code(
                    "RATE_LIMITED",
                    "Too many authentication attempts. Please try again later.".to_string(),
                    json!({ "retry_after_secs": retry_after_secs }),
                )),
            )
                .into_response();
            if let Ok(val) = HeaderValue::from_str(&retry_after_secs.to_string()) {
                resp.headers_mut().insert(header::RETRY_AFTER, val);
            }
            resp
        }
        CustomerAuthError::App(app_err) => app_err.into_response(),
    }
}

fn require_customer_auth_service(
    state: &AppState,
) -> Result<&crate::application::use_cases::customer_auth_use_cases::CustomerAuthService, AppError>
{
    state.customer_auth.as_deref().ok_or_else(|| {
        AppError::InternalServerError("Customer Auth service is not initialized".to_string())
    })
}

/// Returns sanitized public B2C authentication methods and enabled OAuth providers for a tenant.
#[utoipa::path(
    get,
    path = "/v1/customer-auth/{tenant_slug}/public-config",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    responses(
        (status = 200, description = "Public customer auth config", body = ApiResponse<CustomerAuthPublicConfig>),
        (status = 403, description = "Module disabled (MODULE_DISABLED)", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Active tenant not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_public_config(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.get_public_config(&tenant_slug).await {
        Ok(cfg) => (StatusCode::OK, Json(ApiResponse::ok(cfg))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Registers a new B2C customer account with email and password (Argon2id).
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/register",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerRegisterCommand,
    responses(
        (status = 201, description = "Customer registered and authenticated", body = ApiResponse<CustomerAuthTokenResponse>),
        (status = 403, description = "Self-registration disabled or module disabled", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Email already registered", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn register_customer(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerRegisterCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.register(&tenant_slug, cmd, &meta).await {
        Ok(tokens) => (
            StatusCode::CREATED,
            Json(ApiResponse::created(
                tokens,
                "Customer registered successfully",
            )),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Authenticates a B2C customer with email and password.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/login",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerLoginCommand,
    responses(
        (status = 200, description = "Customer authenticated", body = ApiResponse<CustomerAuthTokenResponse>),
        (status = 401, description = "Invalid credentials", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "EMAIL_NOT_VERIFIED or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn login_customer(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerLoginCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.login(&tenant_slug, cmd, &meta).await {
        Ok(tokens) => (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Server-to-server (`X-Api-Key` only) endpoint to issue a single-use `LOGIN_OTP` code for delivery via `notifications-api`.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/otp/request",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerOtpRequestCommand,
    responses(
        (status = 200, description = "OTP delivery payload for server-side email dispatch", body = ApiResponse<CustomerAuthCodeRequestResponse>),
        (status = 401, description = "Unauthorized (missing X-Api-Key)", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn request_customer_otp(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerOtpRequestCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.request_otp(&ctx, &tenant_slug, cmd, &meta).await {
        Ok(resp) => (StatusCode::OK, Json(ApiResponse::ok(resp))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Verifies a single-use `LOGIN_OTP` code and issues customer JWT + refresh tokens.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/otp/verify",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerOtpVerifyCommand,
    responses(
        (status = 200, description = "OTP verified and tokens issued", body = ApiResponse<CustomerAuthTokenResponse>),
        (status = 401, description = "Invalid or expired OTP code", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Attempts exhausted or rate limited", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn verify_customer_otp(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerOtpVerifyCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.verify_otp(&tenant_slug, cmd, &meta).await {
        Ok(tokens) => (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Server-to-server (`X-Api-Key` only) endpoint to issue a single-use `RESET_PASSWORD` token.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/password/forgot",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerPasswordForgotCommand,
    responses(
        (status = 200, description = "Reset token delivery payload for server-side dispatch", body = ApiResponse<CustomerAuthCodeRequestResponse>),
        (status = 401, description = "Unauthorized (missing X-Api-Key)", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn forgot_customer_password(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerPasswordForgotCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc
        .request_password_reset(&ctx, &tenant_slug, cmd, &meta)
        .await
    {
        Ok(resp) => (StatusCode::OK, Json(ApiResponse::ok(resp))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Consumes a single-use `RESET_PASSWORD` token, updates password, and revokes active sessions.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/password/reset",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerPasswordResetCommand,
    responses(
        (status = 200, description = "Password reset completed", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Invalid or expired reset token", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Invalid password policy", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn reset_customer_password(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerPasswordResetCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.reset_password(&tenant_slug, cmd, &meta).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Password reset successfully")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Server-to-server (`X-Api-Key` only) endpoint to issue a single-use 6-digit `VERIFY_EMAIL` code (15-minute TTL).
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/email/verification/request",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerEmailVerificationRequestCommand,
    responses(
        (status = 200, description = "6-digit verification code delivery payload for server-side dispatch", body = ApiResponse<CustomerAuthCodeRequestResponse>),
        (status = 401, description = "Unauthorized (missing X-Api-Key)", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn request_customer_email_verification(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerEmailVerificationRequestCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc
        .request_email_verification(&ctx, &tenant_slug, cmd, &meta)
        .await
    {
        Ok(resp) => (StatusCode::OK, Json(ApiResponse::ok(resp))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Consumes a single-use 6-digit `VERIFY_EMAIL` code (scoped by account email) and marks the customer's email as verified.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/email/verify",
    tag = "Customer Auth (B2C)",
    params(("tenant_slug" = String, Path, description = "Active tenant slug")),
    request_body = CustomerEmailVerifyCommand,
    responses(
        (status = 200, description = "Email verified successfully", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Invalid or expired verification code", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn verify_customer_email(
    State(state): State<AppState>,
    Path(tenant_slug): Path<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerEmailVerifyCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.verify_email(&tenant_slug, cmd, &meta).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Email verified successfully")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Starts a PKCE S256 OAuth authorization flow for `google` or `facebook` (extensible).
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/oauth/{provider}/start",
    tag = "Customer Auth (B2C)",
    params(
        ("tenant_slug" = String, Path, description = "Active tenant slug"),
        ("provider" = String, Path, description = "OAuth provider key (e.g. google, facebook)")
    ),
    request_body = CustomerOAuthStartCommand,
    responses(
        (status = 200, description = "Authorization URL generated with PKCE S256 + state + nonce", body = ApiResponse<CustomerOAuthStartResponse>),
        (status = 400, description = "Invalid redirect_uri or unsupported provider", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "MODULE_DISABLED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn oauth_start(
    State(state): State<AppState>,
    Path((tenant_slug, provider)): Path<(String, String)>,
    Json(cmd): Json<CustomerOAuthStartCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.oauth_start(&tenant_slug, &provider, cmd).await {
        Ok(resp) => (StatusCode::OK, Json(ApiResponse::ok(resp))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Exchanges OAuth `code` + single-use `state` server-to-server and issues customer JWT + refresh tokens.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/{tenant_slug}/oauth/{provider}/exchange",
    tag = "Customer Auth (B2C)",
    params(
        ("tenant_slug" = String, Path, description = "Active tenant slug"),
        ("provider" = String, Path, description = "OAuth provider key (e.g. google, facebook)")
    ),
    request_body = CustomerOAuthExchangeCommand,
    responses(
        (status = 200, description = "OAuth exchange succeeded and customer tokens issued", body = ApiResponse<CustomerAuthTokenResponse>),
        (status = 401, description = "Invalid/expired state or OAuth code", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "SELF_REGISTRATION_DISABLED or MODULE_DISABLED", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "ACCOUNT_LINK_REQUIRED (anti-Account Takeover)", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "OAUTH_EMAIL_REQUIRED", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn oauth_exchange(
    State(state): State<AppState>,
    Path((tenant_slug, provider)): Path<(String, String)>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerOAuthExchangeCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc
        .oauth_exchange(&tenant_slug, &provider, cmd, &meta)
        .await
    {
        Ok(tokens) => (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Rotates a customer refresh token (revokes entire family on reuse detection).
#[utoipa::path(
    post,
    path = "/v1/customer-auth/refresh",
    tag = "Customer Auth (B2C)",
    request_body = CustomerRefreshCommand,
    responses(
        (status = 200, description = "Rotated customer access and refresh tokens", body = ApiResponse<CustomerAuthTokenResponse>),
        (status = 401, description = "Invalid, expired, or reused refresh token", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn refresh_customer_token(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<CustomerRefreshCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    match svc.refresh(cmd, &meta).await {
        Ok(tokens) => (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Revokes a customer refresh token family without requiring an active access token.
#[utoipa::path(
    post,
    path = "/v1/customer-auth/logout",
    tag = "Customer Auth (B2C)",
    request_body = CustomerLogoutCommand,
    responses(
        (status = 200, description = "Session revoked", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn logout_customer(
    State(state): State<AppState>,
    Json(cmd): Json<CustomerLogoutCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.logout(cmd).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Logged out successfully")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Returns the authenticated B2C customer profile (`CustomerContext` required).
#[utoipa::path(
    get,
    path = "/v1/customer-auth/me",
    tag = "Customer Auth (B2C)",
    responses(
        (status = 200, description = "Current customer profile", body = ApiResponse<CustomerAccountView>),
        (status = 401, description = "Unauthorized or account inactive/deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden (non-customer token or MODULE_DISABLED)", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_customer_me(State(state): State<AppState>, ctx: CustomerContext) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.get_me(&ctx).await {
        Ok(view) => (StatusCode::OK, Json(ApiResponse::ok(view))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Updates the authenticated B2C customer profile (`CustomerContext` required).
#[utoipa::path(
    patch,
    path = "/v1/customer-auth/me",
    tag = "Customer Auth (B2C)",
    request_body = UpdateCustomerProfileCommand,
    responses(
        (status = 200, description = "Updated customer profile", body = ApiResponse<CustomerAccountView>),
        (status = 401, description = "Unauthorized or account inactive/deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn update_customer_me(
    State(state): State<AppState>,
    ctx: CustomerContext,
    Json(cmd): Json<UpdateCustomerProfileCommand>,
) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.update_me(&ctx, cmd).await {
        Ok(view) => (StatusCode::OK, Json(ApiResponse::ok(view))).into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}

/// Soft-deletes the authenticated B2C customer account and revokes all active sessions.
#[utoipa::path(
    delete,
    path = "/v1/customer-auth/me",
    tag = "Customer Auth (B2C)",
    responses(
        (status = 200, description = "Customer account deleted", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized or account inactive/deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_customer_me(State(state): State<AppState>, ctx: CustomerContext) -> Response {
    let svc = match require_customer_auth_service(&state) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    match svc.delete_me(&ctx).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Account deleted successfully")),
        )
            .into_response(),
        Err(err) => customer_auth_error_to_response(err),
    }
}
