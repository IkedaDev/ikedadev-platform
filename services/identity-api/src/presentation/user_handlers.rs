use super::api_key_handlers::{SCOPE_IDENTITY_READ, SCOPE_IDENTITY_WRITE, SCOPE_TENANT_ADMIN};
use super::state::AppState;
use super::tenant_handlers::SCOPE_PLATFORM_ADMIN;
use crate::application::use_cases::{
    CreateTenantUserCommand, CreateTenantUserUseCase, DeleteTenantUserUseCase,
    ListTenantUsersUseCase, UpdateTenantUserRolesCommand, UpdateTenantUserRolesUseCase,
};
use crate::domain::models::{CreatedTenantUser, TenantUser};
use crate::domain::scopes::is_allowed_user_granular_scope;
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

fn require_identity_write_or_admin(ctx: &TenantContext) -> Result<(), AppError> {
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

fn require_identity_read_or_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope(SCOPE_TENANT_ADMIN)
        || ctx.has_scope(SCOPE_PLATFORM_ADMIN)
        || ctx.has_scope(SCOPE_IDENTITY_READ)
        || ctx.has_scope(SCOPE_IDENTITY_WRITE)
    {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'identity:read', 'identity:write', 'tenant:admin', or 'platform:admin'"
                .to_string(),
        ))
    }
}

fn is_valid_role_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
}

const MAX_ROLES_PER_USER: usize = 64;

const ROLE_TENANT_MEMBER: &str = "tenant:member";
const ROLE_STAFF: &str = "staff";

fn is_allowed_base_or_granular_user_role(trimmed: &str) -> bool {
    trimmed == ROLE_TENANT_MEMBER
        || trimmed == ROLE_STAFF
        || trimmed.eq_ignore_ascii_case(SCOPE_TENANT_ADMIN)
        || trimmed.eq_ignore_ascii_case(SCOPE_PLATFORM_ADMIN)
        || is_allowed_user_granular_scope(trimmed)
}

pub(crate) fn validate_and_authorize_roles(
    ctx: &TenantContext,
    roles: &[String],
) -> Result<Vec<String>, AppError> {
    if roles.len() > MAX_ROLES_PER_USER {
        return Err(AppError::BadRequest(format!(
            "Too many roles: maximum {MAX_ROLES_PER_USER} allowed"
        )));
    }
    let is_platform_admin = ctx.has_scope(SCOPE_PLATFORM_ADMIN);
    let is_tenant_admin = ctx.has_scope(SCOPE_TENANT_ADMIN) || is_platform_admin;
    let mut normalized = Vec::with_capacity(roles.len());
    for role in roles {
        let trimmed = role.trim();
        if !is_platform_admin
            && (trimmed.eq_ignore_ascii_case(SCOPE_PLATFORM_ADMIN) || trimmed == "*")
        {
            return Err(AppError::Forbidden(
                "Cannot assign 'platform:admin' or wildcard roles without 'platform:admin' scope"
                    .to_string(),
            ));
        }
        if !is_tenant_admin && trimmed.eq_ignore_ascii_case(SCOPE_TENANT_ADMIN) {
            return Err(AppError::Forbidden(
                "Cannot assign 'tenant:admin' role without 'tenant:admin' or 'platform:admin' scope"
                    .to_string(),
            ));
        }
        if !is_valid_role_identifier(trimmed) {
            return Err(AppError::BadRequest(format!(
                "Invalid role identifier '{role}': must be 1..=64 ASCII characters matching [a-zA-Z0-9:_-]"
            )));
        }
        if !is_allowed_base_or_granular_user_role(trimmed) {
            return Err(AppError::BadRequest(format!(
                "Disallowed or unknown user scope '{role}'"
            )));
        }
        if !normalized.iter().any(|r| r == trimmed) {
            normalized.push(trimmed.to_string());
        }
    }
    Ok(normalized)
}

pub(crate) fn validate_and_authorize_role_update(
    ctx: &TenantContext,
    roles: &[String],
) -> Result<Vec<String>, AppError> {
    if roles.is_empty() {
        return Err(AppError::BadRequest(
            "At least one role must be provided".to_string(),
        ));
    }
    if roles.len() > MAX_ROLES_PER_USER {
        return Err(AppError::BadRequest(format!(
            "Too many roles: maximum {MAX_ROLES_PER_USER} allowed"
        )));
    }
    let is_platform_admin = ctx.has_scope(SCOPE_PLATFORM_ADMIN);
    let mut normalized = Vec::with_capacity(roles.len());
    for role in roles {
        let trimmed = role.trim();
        if trimmed == "*" {
            return Err(AppError::Forbidden(
                "Wildcard '*' role cannot be assigned to user accounts".to_string(),
            ));
        }
        if !is_platform_admin && trimmed.eq_ignore_ascii_case(SCOPE_PLATFORM_ADMIN) {
            return Err(AppError::Forbidden(
                "Cannot assign 'platform:admin' without 'platform:admin' scope".to_string(),
            ));
        }
        if !is_platform_admin && trimmed.eq_ignore_ascii_case(SCOPE_TENANT_ADMIN) {
            return Err(AppError::Forbidden(
                "Only 'platform:admin' can promote a user to 'tenant:admin'".to_string(),
            ));
        }
        if !is_valid_role_identifier(trimmed) {
            return Err(AppError::BadRequest(format!(
                "Invalid role identifier '{role}': must be 1..=64 ASCII characters matching [a-zA-Z0-9:_-]"
            )));
        }
        if !is_allowed_base_or_granular_user_role(trimmed) {
            return Err(AppError::BadRequest(format!(
                "Disallowed or unknown user scope '{role}'"
            )));
        }
        if !normalized.iter().any(|r| r == trimmed) {
            normalized.push(trimmed.to_string());
        }
    }
    Ok(normalized)
}

/// Provisions a new tenant user with Argon2id credentials and persists them in `tenant_users`.
#[utoipa::path(
    post,
    path = "/v1/users",
    tag = "Users",
    request_body = CreateTenantUserCommand,
    responses(
        (status = 201, description = "User provisioned in tenant_users", body = ApiResponse<CreatedTenantUser>),
        (status = 403, description = "Forbidden: requires identity:write, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: email already exists", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid user payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_user(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(mut cmd): Json<CreateTenantUserCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_identity_write_or_admin(&ctx)?;
    cmd.roles = validate_and_authorize_roles(&ctx, &cmd.roles)?;
    let use_case = CreateTenantUserUseCase::new(state.user_repo.clone(), state.idp.clone());
    let created = use_case.execute(ctx.tenant_id, cmd).await?;
    Ok((
        StatusCode::CREATED,
        Json(ApiResponse::created(
            created,
            "User provisioned successfully",
        )),
    ))
}

/// Lists all active users belonging to the authenticated tenant.
#[utoipa::path(
    get,
    path = "/v1/users",
    tag = "Users",
    responses(
        (status = 200, description = "List of active tenant users", body = ApiResponse<Vec<TenantUser>>),
        (status = 403, description = "Forbidden: requires identity:read, identity:write, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_users(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_identity_read_or_admin(&ctx)?;
    let use_case = ListTenantUsersUseCase::new(state.user_repo.clone());
    let users = use_case.execute(ctx.tenant_id).await?;
    Ok(Json(ApiResponse::ok(users)))
}

/// Revokes active sessions and performs a soft delete in `tenant_users`.
#[utoipa::path(
    delete,
    path = "/v1/users/{id}",
    tag = "Users",
    params(
        ("id" = Uuid, Path, description = "Internal tenant user unique identifier")
    ),
    responses(
        (status = 200, description = "User disabled and soft-deleted", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires identity:write, tenant:admin, or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "User not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_user(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_identity_write_or_admin(&ctx)?;
    if ctx.user_id == Some(id) {
        return Err(AppError::BadRequest(
            "You cannot delete your own user account".to_string(),
        ));
    }
    let caller_is_platform_admin = ctx.has_scope(SCOPE_PLATFORM_ADMIN);
    let use_case = DeleteTenantUserUseCase::new(state.user_repo.clone(), state.idp.clone());
    use_case
        .execute(ctx.tenant_id, id, caller_is_platform_admin)
        .await?;
    Ok(Json(ApiResponse::message(
        "User disabled and deleted successfully",
    )))
}

/// Replaces the roles and granular scopes of an existing user within the tenant.
#[utoipa::path(
    patch,
    path = "/v1/users/{id}/roles",
    tag = "Users",
    params(
        ("id" = Uuid, Path, description = "Internal tenant user unique identifier")
    ),
    request_body = UpdateTenantUserRolesCommand,
    responses(
        (status = 200, description = "User roles updated successfully", body = ApiResponse<TenantUser>),
        (status = 400, description = "Invalid roles payload or self-modification attempt", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: insufficient privileges or escalation attempt", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "User not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn update_user_roles(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateTenantUserRolesCommand>,
) -> Result<impl IntoResponse, AppError> {
    if !ctx.has_scope(SCOPE_TENANT_ADMIN) && !ctx.has_scope(SCOPE_PLATFORM_ADMIN) {
        return Err(AppError::Forbidden(
            "Missing required scope: 'tenant:admin' or 'platform:admin'".to_string(),
        ));
    }
    let normalized_roles = validate_and_authorize_role_update(&ctx, &cmd.roles)?;
    let caller_is_platform_admin = ctx.has_scope(SCOPE_PLATFORM_ADMIN);
    let use_case = UpdateTenantUserRolesUseCase::new(state.user_repo.clone());
    let updated = use_case
        .execute(
            ctx.tenant_id,
            id,
            ctx.user_id,
            caller_is_platform_admin,
            normalized_roles,
        )
        .await?;
    Ok(Json(ApiResponse::ok(updated)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::models::{
        ApiKeyRecord, ApiKeySummary, AuthError, AuthTokenResponse, ClientMeta, LoginOutcome,
        Tenant, TenantUser,
    };
    use crate::domain::repositories::{
        ApiKeyRepository, TenantListFilter, TenantRepository, TenantUserRepository,
    };
    use crate::domain::services::{CreateIdpUserInput, IdentityProviderPort, ProvisionedIdpUser};
    use crate::presentation::routes::create_router;
    use async_trait::async_trait;
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey, HEADER_API_KEY};
    use jsonwebtoken::jwk::JwkSet;
    use std::sync::Arc;
    use tower::ServiceExt;

    struct DummyTenantRepo;
    #[async_trait]
    impl TenantRepository for DummyTenantRepo {
        async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
            Ok(tenant.clone())
        }
        async fn find_by_id(&self, _id: Uuid) -> Result<Option<Tenant>, AppError> {
            Ok(None)
        }
        async fn find_by_slug(&self, _slug: &str) -> Result<Option<Tenant>, AppError> {
            Ok(None)
        }
        async fn list(&self, _filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError> {
            Ok((Vec::new(), 0))
        }
        async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
            Ok(tenant.clone())
        }
        async fn soft_delete(&self, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    struct DummyApiKeyRepo;
    #[async_trait]
    impl ApiKeyRepository for DummyApiKeyRepo {
        async fn create(
            &self,
            _tenant_id: Uuid,
            record: &ApiKeyRecord,
        ) -> Result<ApiKeySummary, AppError> {
            Ok(record.clone().into())
        }
        async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<ApiKeySummary>, AppError> {
            Ok(Vec::new())
        }
        async fn revoke(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(false)
        }
    }

    struct DummyUserRepo;
    #[async_trait]
    impl TenantUserRepository for DummyUserRepo {
        async fn create(
            &self,
            _tenant_id: Uuid,
            user: &TenantUser,
            _password_hash: Option<&str>,
        ) -> Result<TenantUser, AppError> {
            Ok(user.clone())
        }
        async fn find_by_id(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
        ) -> Result<Option<TenantUser>, AppError> {
            Ok(None)
        }
        async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<TenantUser>, AppError> {
            Ok(Vec::new())
        }
        async fn update_roles(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _roles: &[String],
        ) -> Result<Option<TenantUser>, AppError> {
            Ok(None)
        }
        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    struct DummyIdp;
    #[async_trait]
    impl IdentityProviderPort for DummyIdp {
        async fn create_user(
            &self,
            input: CreateIdpUserInput,
        ) -> Result<ProvisionedIdpUser, AppError> {
            Ok(ProvisionedIdpUser {
                user_id: input.user_id,
                password_hash: Some("hash".to_string()),
                generated_password: None,
                must_change_password: false,
            })
        }
        async fn disable_user(&self, _tenant_id: Uuid, _user_id: Uuid) -> Result<(), AppError> {
            Ok(())
        }
        async fn authenticate(
            &self,
            _email: &str,
            _password: &str,
            _tenant_slug: Option<&str>,
            _meta: &ClientMeta,
        ) -> Result<LoginOutcome, AuthError> {
            Err(AuthError::InvalidCredentials)
        }
        async fn refresh(
            &self,
            _refresh_token: &str,
            _meta: &ClientMeta,
        ) -> Result<AuthTokenResponse, AuthError> {
            Err(AuthError::InvalidCredentials)
        }
        async fn logout(&self, _refresh_token: &str) -> Result<(), AppError> {
            Ok(())
        }
        async fn change_password(
            &self,
            _tenant_id: Uuid,
            _user_id: Uuid,
            _current_password: &str,
            _new_password: &str,
            _except_refresh_token: Option<&str>,
        ) -> Result<(), AppError> {
            Ok(())
        }
        fn jwks(&self) -> JwkSet {
            JwkSet { keys: Vec::new() }
        }
    }

    struct ScopedApiKeyValidator {
        tenant_id: Uuid,
        scopes: Vec<String>,
    }

    #[async_trait]
    impl ApiKeyValidator for ScopedApiKeyValidator {
        async fn validate_key_hash(
            &self,
            _key_hash: &str,
        ) -> Result<Option<AuthenticatedKey>, AppError> {
            Ok(Some(AuthenticatedKey {
                tenant_id: self.tenant_id,
                scopes: self.scopes.clone(),
                enabled_features: None,
            }))
        }
    }

    fn build_app_with_scopes(scopes: Vec<&str>) -> axum::Router {
        let state = AppState::new(
            Arc::new(DummyTenantRepo),
            Arc::new(DummyUserRepo),
            Arc::new(DummyApiKeyRepo),
            Arc::new(DummyIdp),
            Arc::new(ScopedApiKeyValidator {
                tenant_id: Uuid::new_v4(),
                scopes: scopes.into_iter().map(ToString::to_string).collect(),
            }),
        );
        create_router(state)
    }

    #[tokio::test]
    async fn test_rejects_percent_encoded_and_case_variant_platform_admin_escalation() {
        let app = build_app_with_scopes(vec!["tenant:admin"]);

        let encoded_payload = serde_json::json!({
            "email": "attacker@demo.com",
            "full_name": "Attacker",
            "roles": ["platform%3Aadmin"]
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/users")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(encoded_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        let upper_payload = serde_json::json!({
            "email": "attacker2@demo.com",
            "full_name": "Attacker 2",
            "roles": ["PLATFORM:ADMIN"]
        });
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/users")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(upper_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_list_users_requires_admin_or_identity_read_scope() {
        let member_app = build_app_with_scopes(vec!["tenant:member", "crm:write"]);
        let resp = member_app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/v1/users")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let admin_app = build_app_with_scopes(vec!["tenant:admin"]);
        let ok_resp = admin_app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/v1/users")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_oversized_body_returns_payload_too_large() {
        let app = build_app_with_scopes(vec!["tenant:admin"]);
        let huge = "a".repeat(300 * 1024);
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/users")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(format!(
                        r#"{{"email":"a@b.com","full_name":"{huge}","roles":[]}}"#
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn test_platform_tenant_routes_forbid_non_platform_admin() {
        let tenant_id = Uuid::new_v4();
        let app = build_app_with_scopes(vec!["tenant:admin"]);

        for (method, uri) in [
            ("GET", "/v1/tenants".to_string()),
            ("DELETE", format!("/v1/tenants/{tenant_id}")),
            ("GET", format!("/v1/tenants/{tenant_id}/users")),
            ("GET", format!("/v1/tenants/{tenant_id}/api-keys")),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(&uri)
                        .header(HEADER_API_KEY, "k")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "Expected 403 for {method} {uri}"
            );
        }
    }

    #[tokio::test]
    async fn test_platform_admin_cannot_self_suspend_or_self_delete_active_tenant() {
        let own_tenant_id = Uuid::new_v4();
        let state = AppState::new(
            Arc::new(DummyTenantRepo),
            Arc::new(DummyUserRepo),
            Arc::new(DummyApiKeyRepo),
            Arc::new(DummyIdp),
            Arc::new(ScopedApiKeyValidator {
                tenant_id: own_tenant_id,
                scopes: vec!["platform:admin".to_string()],
            }),
        );
        let app = create_router(state);

        // Self-suspend blocked -> 400
        let suspend_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/v1/tenants/{own_tenant_id}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(r#"{"status":"SUSPENDED"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(suspend_resp.status(), StatusCode::BAD_REQUEST);

        // Self-delete blocked -> 400
        let delete_resp = app
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/v1/tenants/{own_tenant_id}"))
                    .header(HEADER_API_KEY, "k")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(delete_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_key_granular_scope_validation_and_anti_escalation() {
        let admin_app = build_app_with_scopes(vec!["tenant:admin"]);

        // 1. Valid granular scopes -> 201 Created
        let valid_payload = serde_json::json!({
            "name": "Astro Web Key",
            "scopes": ["content:sections:read", "content:blog:read"]
        });
        let ok_resp = admin_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/api-keys")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(valid_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::CREATED);

        // 2. Empty scopes -> 422 Unprocessable Entity
        let empty_payload = serde_json::json!({
            "name": "Empty Scopes Key",
            "scopes": []
        });
        let empty_resp = admin_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/api-keys")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(empty_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(empty_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // 3. Unknown / invented scope -> 422 Unprocessable Entity
        let unknown_payload = serde_json::json!({
            "name": "Invented Scope Key",
            "scopes": ["content:invented:read"]
        });
        let unknown_resp = admin_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/api-keys")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(unknown_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unknown_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // 4. Escalation attempts (platform:admin, tenant:admin, *) -> 403 Forbidden
        for bad_scope in ["platform:admin", "PLATFORM:ADMIN", "tenant:admin", "*"] {
            let esc_payload = serde_json::json!({
                "name": "Escalation Key",
                "scopes": [bad_scope]
            });
            let esc_resp = admin_app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/v1/api-keys")
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(HEADER_API_KEY, "k")
                        .body(Body::from(esc_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                esc_resp.status(),
                StatusCode::FORBIDDEN,
                "Expected 403 for privileged scope '{bad_scope}'"
            );
        }

        // 5. GET /v1/api-keys/scopes accessible to tenant:admin and identity:read, forbidden for crm:read
        let catalog_resp = admin_app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/v1/api-keys/scopes")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(catalog_resp.status(), StatusCode::OK);

        let id_read_app = build_app_with_scopes(vec!["identity:read"]);
        let read_keys_resp = id_read_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/v1/api-keys")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read_keys_resp.status(), StatusCode::OK);

        let write_denied_resp = id_read_app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/api-keys")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, "k")
                    .body(Body::from(valid_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(write_denied_resp.status(), StatusCode::FORBIDDEN);
    }
}
