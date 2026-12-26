use super::context::{ActorType, AuthSource, TenantContext};
use super::jwt::JwtValidator;
use super::validator::{hash_api_key, ApiKeyValidator};
use crate::error::AppError;
use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header, request::Parts},
};
use std::sync::Arc;

/// Header name constants for multi-tenant extraction.
pub const HEADER_TENANT_ID: &str = "x-tenant-id";
pub const HEADER_USER_ID: &str = "x-user-id";
pub const HEADER_SCOPES: &str = "x-scopes";
pub const HEADER_API_KEY: &str = "x-api-key";

impl<S> FromRequestParts<S> for TenantContext
where
    S: Send + Sync,
    Arc<dyn ApiKeyValidator>: FromRef<S>,
    Option<Arc<dyn JwtValidator>>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        // -1. Reuse pre-validated TenantContext inserted by `require_feature_layer` middleware
        //     to guarantee zero double validation of JWT or X-Api-Key per request.
        if let Some(cached) = parts.extensions.get::<Self>() {
            return Ok(cached.clone());
        }

        let has_api_key = parts.headers.contains_key(HEADER_API_KEY);
        let has_authorization = parts.headers.contains_key(header::AUTHORIZATION);

        // 0. Reject ambiguous/conflicting credentials (never mix M2M API Key + User Bearer JWT)
        if has_api_key && has_authorization {
            return Err(AppError::BadRequest(
                "Conflicting authentication credentials: provide either 'X-Api-Key' or 'Authorization', not both".to_string(),
            ));
        }

        // 1. Strict API Key evaluation via ApiKeyValidator port
        if let Some(api_key_header) = parts.headers.get(HEADER_API_KEY) {
            let raw_key = api_key_header.to_str().map_err(|_| {
                AppError::BadRequest("Header 'X-Api-Key' contains invalid characters".to_string())
            })?;
            let trimmed_key = raw_key.trim();
            if trimmed_key.is_empty() {
                return Err(AppError::Unauthorized(
                    "API key header is empty".to_string(),
                ));
            }

            let key_hash = hash_api_key(trimmed_key);
            let validator = Arc::<dyn ApiKeyValidator>::from_ref(state);

            let auth = validator.validate_key_hash(&key_hash).await?;
            if let Some(auth_key) = auth {
                if auth_key.tenant_id.is_nil() {
                    return Err(AppError::Unauthorized(
                        "API key is bound to an invalid nil tenant ID".to_string(),
                    ));
                }
                let ctx = Self {
                    tenant_id: auth_key.tenant_id,
                    user_id: None,
                    scopes: auth_key.scopes,
                    auth_source: AuthSource::ApiKey,
                    enabled_features: auth_key.enabled_features,
                };
                tracing::Span::current()
                    .record("tenant_id", tracing::field::display(ctx.tenant_id));
                return Ok(ctx);
            }

            return Err(AppError::Unauthorized(
                "Invalid or expired API key".to_string(),
            ));
        }

        // 2. Authorization Bearer header validated via optional JwtValidator port
        if let Some(auth_header) = parts.headers.get(header::AUTHORIZATION) {
            let auth_str = auth_header.to_str().map_err(|_| {
                AppError::Unauthorized(
                    "Authorization header contains invalid characters".to_string(),
                )
            })?;

            if let Some(token) = auth_str.strip_prefix("Bearer ") {
                let token = token.trim();
                if token.is_empty() {
                    return Err(AppError::Unauthorized(
                        "Authorization Bearer token is empty".to_string(),
                    ));
                }

                let jwt_validator = Option::<Arc<dyn JwtValidator>>::from_ref(state);
                let Some(validator) = jwt_validator else {
                    return Err(AppError::Unauthorized(
                        "Bearer token authentication via JWT/JWKS is not configured on this service".to_string(),
                    ));
                };

                let user = validator.validate_token(token).await?;
                if user.actor_type != ActorType::TenantUser {
                    return Err(AppError::Forbidden(
                        "Customer tokens are not authorized for tenant B2B endpoints".to_string(),
                    ));
                }
                let ctx = Self {
                    tenant_id: user.tenant_id,
                    user_id: Some(user.user_id),
                    scopes: user.scopes,
                    auth_source: AuthSource::Jwt,
                    enabled_features: user.enabled_features,
                };
                tracing::Span::current()
                    .record("tenant_id", tracing::field::display(ctx.tenant_id));
                return Ok(ctx);
            }

            return Err(AppError::Unauthorized(
                "Invalid Authorization scheme: expected 'Bearer <token>'".to_string(),
            ));
        }

        // 3. Optional Development / Local testing fallback headers (dev-auth feature only)
        #[cfg(feature = "dev-auth")]
        {
            if let Some(tenant_header) = parts.headers.get(HEADER_TENANT_ID) {
                let tenant_str = tenant_header.to_str().map_err(|_| {
                    AppError::BadRequest(
                        "Header 'X-Tenant-Id' contains invalid characters".to_string(),
                    )
                })?;

                let tenant_id = uuid::Uuid::parse_str(tenant_str.trim()).map_err(|_| {
                    AppError::BadRequest(format!(
                        "Header 'X-Tenant-Id' contains an invalid UUID: '{tenant_str}'"
                    ))
                })?;

                if tenant_id.is_nil() {
                    return Err(AppError::BadRequest(
                        "Header 'X-Tenant-Id' cannot be a nil UUID".to_string(),
                    ));
                }

                let user_id = if let Some(user_header) = parts.headers.get(HEADER_USER_ID) {
                    let user_str = user_header.to_str().map_err(|_| {
                        AppError::BadRequest(
                            "Header 'X-User-Id' contains invalid characters".to_string(),
                        )
                    })?;
                    Some(uuid::Uuid::parse_str(user_str.trim()).map_err(|_| {
                        AppError::BadRequest(format!(
                            "Header 'X-User-Id' contains an invalid UUID: '{user_str}'"
                        ))
                    })?)
                } else {
                    None
                };

                let scopes = if let Some(scopes_header) = parts.headers.get(HEADER_SCOPES) {
                    let scopes_str = scopes_header.to_str().map_err(|_| {
                        AppError::BadRequest(
                            "Header 'X-Scopes' contains invalid characters".to_string(),
                        )
                    })?;
                    scopes_str
                        .split(',')
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .collect()
                } else {
                    Vec::new()
                };

                let ctx = Self {
                    tenant_id,
                    user_id,
                    scopes,
                    auth_source: AuthSource::DevHeaders,
                    enabled_features: None,
                };
                tracing::Span::current()
                    .record("tenant_id", tracing::field::display(ctx.tenant_id));
                return Ok(ctx);
            }
        }

        // 4. Missing or invalid credentials
        Err(AppError::Unauthorized(
            "Missing or invalid authentication credentials".to_string(),
        ))
    }
}
