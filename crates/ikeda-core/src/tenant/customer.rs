use super::context::ActorType;
use super::extractor::HEADER_API_KEY;
use super::jwt::JwtValidator;
use crate::error::AppError;
use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header, request::Parts},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Dedicated execution context for B2C end-customer endpoints (`/v1/customer-auth/me`, etc.).
///
/// Cryptographically isolated from [`super::TenantContext`]:
/// - Accepts **only** RS256 Bearer JWTs with `actor_type == "customer"`.
/// - Rejects `tenant_user` B2B JWTs with `403 Forbidden`.
/// - Rejects `X-Api-Key` and `dev-auth` headers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CustomerContext {
    /// Tenant UUID owning this customer account (used for PostgreSQL RLS `app.current_tenant`).
    pub tenant_id: Uuid,
    /// Customer account UUID (`sub` claim).
    pub customer_account_id: Uuid,
    /// Optional opaque CRM client UUID linked to this customer account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crm_client_id: Option<Uuid>,
    /// Scopes/roles granted to the customer token (typically `["customer:self"]`).
    pub scopes: Vec<String>,
    /// Commercial modules enabled for the tenant (extracted from JWT `features` claim).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled_features: Option<HashSet<String>>,
}

impl CustomerContext {
    /// Checks whether a commercial feature/module is enabled for the customer's tenant.
    /// Fails closed (`false`) when `enabled_features` is absent.
    #[must_use]
    pub fn has_feature(&self, feature: &str) -> bool {
        self.enabled_features
            .as_ref()
            .is_some_and(|features| features.contains(feature))
    }

    /// Enforces that a commercial module is active (`403 MODULE_DISABLED` otherwise).
    pub fn require_feature(&self, feature: &str) -> Result<(), AppError> {
        if self.has_feature(feature) {
            Ok(())
        } else {
            Err(AppError::ModuleDisabled(format!(
                "Module '{feature}' is disabled for this tenant"
            )))
        }
    }
}

impl<S> FromRequestParts<S> for CustomerContext
where
    S: Send + Sync,
    Option<Arc<dyn JwtValidator>>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let has_api_key = parts.headers.contains_key(HEADER_API_KEY);
        let has_authorization = parts.headers.contains_key(header::AUTHORIZATION);

        if has_api_key && has_authorization {
            return Err(AppError::BadRequest(
                "Conflicting authentication credentials: provide only 'Authorization: Bearer <token>'".to_string(),
            ));
        }

        if has_api_key {
            return Err(AppError::Unauthorized(
                "Customer endpoints require a Bearer customer JWT, not 'X-Api-Key'".to_string(),
            ));
        }

        let Some(auth_header) = parts.headers.get(header::AUTHORIZATION) else {
            return Err(AppError::Unauthorized(
                "Missing Authorization Bearer token".to_string(),
            ));
        };

        let auth_str = auth_header.to_str().map_err(|_| {
            AppError::Unauthorized("Authorization header contains invalid characters".to_string())
        })?;

        let Some(token) = auth_str.strip_prefix("Bearer ") else {
            return Err(AppError::Unauthorized(
                "Invalid Authorization scheme: expected 'Bearer <token>'".to_string(),
            ));
        };

        let token = token.trim();
        if token.is_empty() {
            return Err(AppError::Unauthorized(
                "Authorization Bearer token is empty".to_string(),
            ));
        }

        let jwt_validator = Option::<Arc<dyn JwtValidator>>::from_ref(state);
        let Some(validator) = jwt_validator else {
            return Err(AppError::Unauthorized(
                "Bearer token authentication via JWT/JWKS is not configured on this service"
                    .to_string(),
            ));
        };

        let user = validator.validate_token(token).await?;
        if user.actor_type != ActorType::Customer {
            return Err(AppError::Forbidden(
                "Tenant user tokens are not authorized for customer B2C endpoints".to_string(),
            ));
        }

        let ctx = Self {
            tenant_id: user.tenant_id,
            customer_account_id: user.user_id,
            crm_client_id: user.crm_client_id,
            scopes: user.scopes,
            enabled_features: user.enabled_features,
        };
        tracing::Span::current().record("tenant_id", tracing::field::display(ctx.tenant_id));
        Ok(ctx)
    }
}
