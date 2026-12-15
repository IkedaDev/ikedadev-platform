use super::state::AppState;
use super::tenant_handlers::SCOPE_PLATFORM_ADMIN;
use crate::application::use_cases::{
    ChangePasswordCommand, ChangePasswordUseCase, LoginCommand, LoginUseCase, LogoutCommand,
    LogoutUseCase, RefreshCommand, RefreshTokenUseCase, RequestPasswordResetCommand,
    RequestPasswordResetUseCase, ResetPasswordCommand, ResetPasswordUseCase, SwitchTenantCommand,
    SwitchTenantTokenResponse, SwitchTenantUseCase,
};
use crate::domain::models::{
    AuthError, AuthTokenResponse, ClientMeta, LoginOutcome, PasswordResetRequestResponse,
    TenantSelectionOption,
};
use axum::{
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::{AuthSource, TenantContext};
use serde_json::json;
use std::net::SocketAddr;

const GENERIC_LOGIN_ERROR_MSG: &str = "Invalid email or password";
const GENERIC_REFRESH_ERROR_MSG: &str = "Invalid or expired refresh token";
const GENERIC_RESET_TOKEN_ERROR_MSG: &str = "Invalid or expired password reset token";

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

fn auth_error_to_response(err: AuthError, unauthorized_msg: &str) -> Response {
    match err {
        AuthError::InvalidCredentials => (
            StatusCode::UNAUTHORIZED,
            Json(ApiResponse::error_with_data(
                unauthorized_msg.to_string(),
                serde_json::Value::Null,
            )),
        )
            .into_response(),
        AuthError::RateLimited { retry_after_secs } => {
            let mut resp = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ApiResponse::error_with_data(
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
        AuthError::TenantSelectionRequired(tenants) => tenant_selection_response(tenants),
        AuthError::App(app_err) => app_err.into_response(),
    }
}

fn tenant_selection_response(tenants: Vec<TenantSelectionOption>) -> Response {
    (
        StatusCode::CONFLICT,
        Json(ApiResponse::error_with_data(
            "Multiple organizations match this account; provide tenant_slug".to_string(),
            json!({
                "code": "TENANT_SELECTION_REQUIRED",
                "tenants": tenants,
            }),
        )),
    )
        .into_response()
}

/// Publishes the standard RFC 7517 JWKS document containing the active (and optional previous) RS256 public key(s).
#[utoipa::path(
    get,
    path = "/.well-known/jwks.json",
    tag = "Auth",
    responses(
        (status = 200, description = "Public RS256 JSON Web Key Set", body = serde_json::Value)
    )
)]
pub async fn jwks_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    let jwks = state.idp.jwks();
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "public, max-age=300")],
        Json(jwks),
    )
}

/// Authenticates a user with email and password (and optional `tenant_slug`) returning RS256 access + opaque refresh tokens.
#[utoipa::path(
    post,
    path = "/v1/auth/login",
    tag = "Auth",
    request_body = LoginCommand,
    responses(
        (status = 200, description = "Authentication succeeded", body = ApiResponse<AuthTokenResponse>),
        (status = 401, description = "Invalid credentials (generic anti-enumeration error)", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Account exists in multiple active tenants; select tenant_slug", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded (includes Retry-After header)", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn login(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<LoginCommand>,
) -> Response {
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    let use_case = LoginUseCase::new(state.idp.clone());
    match use_case.execute(cmd, &meta).await {
        Ok(LoginOutcome::Authenticated(tokens)) => {
            (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response()
        }
        Ok(LoginOutcome::TenantSelectionRequired(tenants)) => tenant_selection_response(tenants),
        Err(err) => auth_error_to_response(err, GENERIC_LOGIN_ERROR_MSG),
    }
}

/// Rotates an active refresh token into a fresh access + refresh token pair (revokes entire family on reuse).
#[utoipa::path(
    post,
    path = "/v1/auth/refresh",
    tag = "Auth",
    request_body = RefreshCommand,
    responses(
        (status = 200, description = "Tokens rotated successfully", body = ApiResponse<AuthTokenResponse>),
        (status = 401, description = "Invalid, expired, or reused refresh token", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn refresh_token(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(cmd): Json<RefreshCommand>,
) -> Response {
    let meta = extract_client_meta(
        &headers,
        peer.map(|Extension(ConnectInfo(addr))| addr),
        state.trust_forwarded_for,
    );
    let use_case = RefreshTokenUseCase::new(state.idp.clone());
    match use_case.execute(cmd, &meta).await {
        Ok(tokens) => (StatusCode::OK, Json(ApiResponse::ok(tokens))).into_response(),
        Err(err) => auth_error_to_response(err, GENERIC_REFRESH_ERROR_MSG),
    }
}

/// Revokes the provided refresh token (idempotent).
#[utoipa::path(
    post,
    path = "/v1/auth/logout",
    tag = "Auth",
    request_body = LogoutCommand,
    responses(
        (status = 200, description = "Refresh token revoked", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn logout(
    State(state): State<AppState>,
    Json(cmd): Json<LogoutCommand>,
) -> Result<impl IntoResponse, AppError> {
    let use_case = LogoutUseCase::new(state.idp.clone());
    use_case.execute(cmd).await?;
    Ok(Json(ApiResponse::message("Logged out successfully")))
}

/// Changes the authenticated user's password after verifying their current password and revokes active refresh tokens.
#[utoipa::path(
    post,
    path = "/v1/auth/change-password",
    tag = "Auth",
    request_body = ChangePasswordCommand,
    responses(
        (status = 200, description = "Password updated and other sessions revoked", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid new password", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized or incorrect current password", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn change_password(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<ChangePasswordCommand>,
) -> Result<impl IntoResponse, AppError> {
    let Some(user_id) = ctx.user_id else {
        return Err(AppError::Unauthorized(
            "Password change requires a user JWT session".to_string(),
        ));
    };

    let use_case = ChangePasswordUseCase::new(state.idp.clone());
    use_case.execute(ctx.tenant_id, user_id, cmd).await?;
    Ok(Json(ApiResponse::message("Password updated successfully")))
}

fn authorize_switch_tenant(ctx: &TenantContext) -> Result<uuid::Uuid, AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)?;
    if ctx.auth_source != AuthSource::Jwt {
        return Err(AppError::Forbidden(
            "Tenant switching requires an interactive JWT session".to_string(),
        ));
    }
    ctx.user_id.ok_or_else(|| {
        AppError::Forbidden("Tenant switching requires an authenticated user ID".to_string())
    })
}

/// Issues a short-lived RS256 access token scoped to another active tenant (`platform:admin` JWT only).
#[utoipa::path(
    post,
    path = "/v1/auth/switch-tenant",
    tag = "Auth",
    request_body = SwitchTenantCommand,
    responses(
        (status = 200, description = "Switched tenant access token issued", body = ApiResponse<SwitchTenantTokenResponse>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin JWT session and active target tenant", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Target tenant not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn switch_tenant(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<SwitchTenantCommand>,
) -> Result<impl IntoResponse, AppError> {
    let actor_user_id = authorize_switch_tenant(&ctx)?;
    let use_case = SwitchTenantUseCase::new(state.idp.clone(), state.tenant_repo.clone());
    let token_response = use_case.execute(actor_user_id, cmd).await?;
    Ok(Json(ApiResponse::ok(token_response)))
}

/// Generates single-use password reset token(s) for active matching account(s).
/// Strictly restricted to trusted `platform:admin` server callers (e.g. `portal/bff`).
#[utoipa::path(
    post,
    path = "/v1/auth/password-reset/request",
    tag = "Auth",
    request_body = RequestPasswordResetCommand,
    responses(
        (status = 200, description = "Issued password reset token(s) for active matching accounts (may be empty)", body = ApiResponse<PasswordResetRequestResponse>),
        (status = 400, description = "Invalid email address", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin scope", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn request_password_reset(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    Json(cmd): Json<RequestPasswordResetCommand>,
) -> Response {
    if let Err(err) = ctx.require_scope(SCOPE_PLATFORM_ADMIN) {
        return err.into_response();
    }
    let peer = connect_info.map(|Extension(ConnectInfo(addr))| addr);
    let meta = extract_client_meta(&headers, peer, state.trust_forwarded_for);
    let use_case = RequestPasswordResetUseCase::new(state.idp.clone());

    match use_case.execute(cmd, &meta).await {
        Ok(resp) => (StatusCode::OK, Json(ApiResponse::ok(resp))).into_response(),
        Err(err) => auth_error_to_response(err, GENERIC_RESET_TOKEN_ERROR_MSG),
    }
}

/// Validates a single-use password reset token, updates the user's password (Argon2id),
/// and revokes all active refresh tokens.
#[utoipa::path(
    post,
    path = "/v1/auth/reset-password",
    tag = "Auth",
    request_body = ResetPasswordCommand,
    responses(
        (status = 200, description = "Password reset completed and active sessions revoked", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid new password policy", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Invalid, used, or expired reset token", body = ApiResponse<serde_json::Value>),
        (status = 429, description = "Rate limit exceeded", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn reset_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    Json(cmd): Json<ResetPasswordCommand>,
) -> Response {
    let peer = connect_info.map(|Extension(ConnectInfo(addr))| addr);
    let meta = extract_client_meta(&headers, peer, state.trust_forwarded_for);
    let use_case = ResetPasswordUseCase::new(state.idp.clone());

    match use_case.execute(cmd, &meta).await {
        Ok(()) => (
            StatusCode::OK,
            Json(ApiResponse::<()>::message("Password reset successfully")),
        )
            .into_response(),
        Err(err) => auth_error_to_response(err, GENERIC_RESET_TOKEN_ERROR_MSG),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn authorize_switch_tenant_requires_platform_admin_jwt_with_user_id() {
        let tid = Uuid::new_v4();
        let uid = Uuid::new_v4();

        let valid = TenantContext {
            tenant_id: tid,
            user_id: Some(uid),
            scopes: vec!["platform:admin".to_string()],
            auth_source: AuthSource::Jwt,
            enabled_features: None,
        };
        assert_eq!(authorize_switch_tenant(&valid).unwrap(), uid);

        let tenant_admin = TenantContext {
            tenant_id: tid,
            user_id: Some(uid),
            scopes: vec!["tenant:admin".to_string()],
            auth_source: AuthSource::Jwt,
            enabled_features: None,
        };
        assert!(matches!(
            authorize_switch_tenant(&tenant_admin),
            Err(AppError::Forbidden(_))
        ));

        let api_key_ctx = TenantContext {
            tenant_id: tid,
            user_id: Some(uid),
            scopes: vec!["platform:admin".to_string()],
            auth_source: AuthSource::ApiKey,
            enabled_features: None,
        };
        assert!(matches!(
            authorize_switch_tenant(&api_key_ctx),
            Err(AppError::Forbidden(_))
        ));

        let no_user_id = TenantContext {
            tenant_id: tid,
            user_id: None,
            scopes: vec!["platform:admin".to_string()],
            auth_source: AuthSource::Jwt,
            enabled_features: None,
        };
        assert!(matches!(
            authorize_switch_tenant(&no_user_id),
            Err(AppError::Forbidden(_))
        ));
    }
}
