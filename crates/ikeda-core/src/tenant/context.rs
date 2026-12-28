use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use utoipa::ToSchema;
use uuid::Uuid;

/// Discriminator for cryptographic B2B vs. B2C token isolation.
///
/// - `TenantUser` (`"tenant_user"`): B2B portal users / staff / admins.
/// - `Customer` (`"customer"`): B2C end-customers authenticated via `customer_auth`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActorType {
    /// B2B tenant collaborator or administrator.
    #[default]
    TenantUser,
    /// B2C end-customer account.
    Customer,
}

impl ActorType {
    /// Canonical JWT claim string representation.
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::TenantUser => "tenant_user",
            Self::Customer => "customer",
        }
    }

    /// Parses an optional `actor_type` JWT claim.
    ///
    /// Missing claim defaults to `TenantUser` for backwards compatibility with in-flight
    /// legacy B2B tokens. Any unknown value is rejected.
    pub fn parse_jwt_claim(raw: Option<&str>) -> Result<Self, AppError> {
        match raw.map(str::trim) {
            None | Some("" | "tenant_user") => Ok(Self::TenantUser),
            Some("customer") => Ok(Self::Customer),
            Some(other) => Err(AppError::Unauthorized(format!(
                "Invalid JWT 'actor_type' claim: '{other}'"
            ))),
        }
    }
}

/// Source of authentication from which the TenantContext was resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AuthSource {
    /// Development/Mock headers (e.g. `X-Tenant-Id`, `X-User-Id`, `X-Scopes`).
    DevHeaders,
    /// Standard Bearer JWT token validated via JWKS.
    Jwt,
    /// Tenant or service API Key (`X-Api-Key`).
    ApiKey,
}

/// Execution context for multi-tenant requests.
///
/// Holds the resolved `tenant_id` (mandatory for Row-Level Security in PostgreSQL),
/// optional authenticated `user_id`, granted permissions/scopes, enabled commercial
/// feature entitlements, and authentication provenance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantContext {
    /// Unique tenant identifier (used directly in `SET LOCAL app.current_tenant = $1`).
    pub tenant_id: Uuid,
    /// Authenticated user identifier (if request was made on behalf of an authenticated user).
    pub user_id: Option<Uuid>,
    /// List of scopes/permissions granted to this request.
    pub scopes: Vec<String>,
    /// Source mechanism used to authenticate this request.
    pub auth_source: AuthSource,
    /// Commercial modules/features enabled for this tenant (populated from JWT `features` claim
    /// or `authenticate_api_key` tenant config). `None` only in isolated unit tests or legacy dev headers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled_features: Option<HashSet<String>>,
}

/// Canonical default feature keys aligned with `DEFAULT_TENANT_SETTINGS`.
const DEFAULT_BASE_FEATURES: &[&str] =
    &["crm", "catalog", "events", "bookings", "telemetry", "media"];

/// Resolves the set of enabled commercial feature keys from a tenant `config.features` JSON object.
///
/// Guarantees backwards compatibility with legacy `content` flag:
/// - `blog = raw.blog ?? raw.content ?? true`
/// - `site_sections = raw.site_sections ?? raw.content ?? true`
/// - Base modules (`crm`, `catalog`, `events`, `bookings`, `telemetry`, `media`) default to `true`
///   when omitted, respecting any explicit `false`.
/// - Opt-in modules (e.g. `gallery`, `billing`, `notifications`, `offers`, `customer_auth`,
///   `inventory`) default to `false` when omitted and are included only when explicitly `true`.
#[must_use]
pub fn resolve_enabled_features_from_json(raw_features: &serde_json::Value) -> HashSet<String> {
    let obj = raw_features.as_object();
    let mut enabled = HashSet::new();

    for &key in DEFAULT_BASE_FEATURES {
        let is_enabled = obj
            .and_then(|m| m.get(key))
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true);
        if is_enabled {
            enabled.insert(key.to_string());
        }
    }

    let legacy_content = obj
        .and_then(|m| m.get("content"))
        .and_then(serde_json::Value::as_bool);

    let blog_enabled = obj
        .and_then(|m| m.get("blog"))
        .and_then(serde_json::Value::as_bool)
        .or(legacy_content)
        .unwrap_or(true);
    if blog_enabled {
        enabled.insert("blog".to_string());
    }

    let site_sections_enabled = obj
        .and_then(|m| m.get("site_sections"))
        .and_then(serde_json::Value::as_bool)
        .or(legacy_content)
        .unwrap_or(true);
    if site_sections_enabled {
        enabled.insert("site_sections".to_string());
    }

    if let Some(map) = obj {
        for (k, v) in map {
            if k == "content"
                || k == "blog"
                || k == "site_sections"
                || DEFAULT_BASE_FEATURES.contains(&k.as_str())
            {
                continue;
            }
            if v.as_bool() == Some(true) {
                enabled.insert(k.clone());
            }
        }
    }

    enabled
}

impl TenantContext {
    /// Constructs a basic tenant context with default DevHeaders source.
    #[must_use]
    pub fn new(tenant_id: Uuid) -> Self {
        Self {
            tenant_id,
            user_id: None,
            scopes: Vec::new(),
            auth_source: AuthSource::DevHeaders,
            enabled_features: None,
        }
    }

    /// Builder method to attach an authenticated user ID.
    #[must_use]
    pub fn with_user(mut self, user_id: Uuid) -> Self {
        self.user_id = Some(user_id);
        self
    }

    /// Builder method to attach a list of scopes.
    #[must_use]
    pub fn with_scopes(mut self, scopes: Vec<String>) -> Self {
        self.scopes = scopes;
        self
    }

    /// Builder method to set the authentication source.
    #[must_use]
    pub fn with_auth_source(mut self, auth_source: AuthSource) -> Self {
        self.auth_source = auth_source;
        self
    }

    /// Builder method to attach enabled commercial features for this tenant.
    #[must_use]
    pub fn with_enabled_features<I, S>(mut self, features: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.enabled_features = Some(features.into_iter().map(Into::into).collect());
        self
    }

    /// Checks if a given scope is present in the context.
    #[must_use]
    pub fn has_scope(&self, required_scope: &str) -> bool {
        self.scopes.iter().any(|s| s == required_scope || s == "*")
    }

    /// Enforces that a required scope is present, returning `AppError::Forbidden` if missing.
    pub fn require_scope(&self, required_scope: &str) -> Result<(), AppError> {
        if self.has_scope(required_scope) {
            Ok(())
        } else {
            Err(AppError::Forbidden(format!(
                "Missing required scope: '{required_scope}'"
            )))
        }
    }

    /// Checks whether a commercial feature/module is enabled for the current tenant.
    ///
    /// When `enabled_features` is `Some`, strictly checks membership in the resolved tenant feature set.
    /// When `enabled_features` is `None`:
    /// - Fails **closed** (`false`) for `AuthSource::Jwt` (all `identity-api` JWTs carry `features`).
    /// - Allows (`true`) for `AuthSource::DevHeaders` and isolated legacy 2-column `ApiKey` test DBs
    ///   (production `identity_db` `authenticate_api_key` always populates `Some(enabled_features)`).
    #[must_use]
    pub fn has_feature(&self, feature: &str) -> bool {
        match &self.enabled_features {
            Some(features) => features.contains(feature),
            None => !matches!(self.auth_source, AuthSource::Jwt),
        }
    }

    /// Enforces that a commercial feature/module is active for the current tenant,
    /// returning `403 Forbidden` with error code `MODULE_DISABLED` if inactive.
    pub fn require_feature(&self, feature: &str) -> Result<(), AppError> {
        if self.has_feature(feature) {
            Ok(())
        } else {
            Err(AppError::ModuleDisabled(format!(
                "Module '{feature}' is disabled for this tenant"
            )))
        }
    }

    /// Enforces that at least one of the specified commercial features is active for the tenant,
    /// returning `403 Forbidden` with error code `MODULE_DISABLED` if none are active.
    pub fn require_any_feature(&self, features: &[&str]) -> Result<(), AppError> {
        if features.iter().any(|f| self.has_feature(f)) {
            Ok(())
        } else {
            Err(AppError::ModuleDisabled(format!(
                "None of the required modules ({}) are enabled for this tenant",
                features.join(", ")
            )))
        }
    }

    /// Returns scopes as a HashSet for fast lookup.
    #[must_use]
    pub fn scopes_set(&self) -> HashSet<&str> {
        self.scopes.iter().map(String::as_str).collect()
    }
}
