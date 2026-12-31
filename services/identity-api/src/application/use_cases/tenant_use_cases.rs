use crate::application::use_cases::tenant_webhook_use_cases;
use crate::domain::models::{
    is_valid_public_tenant_slug, normalize_suspension_reasons, validate_suspension_reason,
    PublicTenantBranding, Tenant, TenantWebhookEvent, MAX_SUSPENSION_REASONS,
    SUSPENSION_REASON_ADMIN,
};
use crate::domain::repositories::{TenantListFilter, TenantRepository, TenantWebhookRepository};
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use ikeda_core::tenant::ApiKeyValidator;
use ikeda_core::webhooks::WebhookDelayScheduler;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

const DEFAULT_PAGE: u64 = 1;
const DEFAULT_LIMIT: u64 = 20;
const MAX_LIMIT: u64 = 100;

fn normalize_and_validate_slug(raw: &str) -> Result<String, AppError> {
    let slug = raw.trim().to_lowercase();
    if slug.is_empty()
        || !slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(AppError::BadRequest(
            "Tenant 'slug' must be non-empty and contain only lowercase alphanumeric characters or hyphens".to_string(),
        ));
    }
    Ok(slug)
}

/// Request payload for provisioning a new platform tenant.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateTenantCommand {
    /// Unique lowercase URL-safe slug (e.g. `"anami-studio"`).
    pub slug: String,
    /// Organization display name.
    pub name: String,
    /// Optional JSONB configuration object.
    pub config: Option<serde_json::Value>,
}

/// Request payload for updating an existing tenant.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateTenantCommand {
    /// Optional updated unique URL-safe slug.
    pub slug: Option<String>,
    /// Optional updated display name.
    pub name: Option<String>,
    /// Optional updated status (`ACTIVE`, `SUSPENDED`, `INACTIVE`).
    pub status: Option<String>,
    /// Optional single suspension reason to add (e.g. `BILLING`, `ADMIN`, `MAINTENANCE`, `ABUSE`).
    /// Transitions an `ACTIVE` tenant to `SUSPENDED`. Strictly `platform:admin`.
    #[serde(default)]
    pub add_suspension_reason: Option<String>,
    /// Optional single suspension reason to remove. Only transitions a `SUSPENDED` tenant back to
    /// `ACTIVE` once `suspension_reasons` becomes empty. Strictly `platform:admin`.
    #[serde(default)]
    pub remove_suspension_reason: Option<String>,
    /// Optional explicit replacement list of suspension reasons (`UPPER_SNAKE_CASE`).
    /// Strictly `platform:admin`.
    #[serde(default)]
    pub suspension_reasons: Option<Vec<String>>,
    /// Optional updated JSONB configuration object.
    pub config: Option<serde_json::Value>,
}

/// Query parameters for listing platform tenants.
#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
pub struct ListTenantsQuery {
    /// Optional case-insensitive search against tenant name or slug.
    pub search: Option<String>,
    /// Optional status filter (`ACTIVE`, `SUSPENDED`).
    pub status: Option<String>,
    /// Optional lower-bound creation timestamp (ISO-8601 UTC) for KPI filtering.
    pub created_after: Option<DateTime<Utc>>,
    /// 1-based page number (defaults to 1).
    pub page: Option<u64>,
    /// Items per page, bounded to `1..=100` (defaults to 20).
    pub limit: Option<u64>,
}

/// Use case: creates a new platform tenant.
pub struct CreateTenantUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl CreateTenantUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(&self, cmd: CreateTenantCommand) -> Result<Tenant, AppError> {
        let slug = normalize_and_validate_slug(&cmd.slug)?;

        let name = cmd.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::BadRequest(
                "Tenant 'name' cannot be empty".to_string(),
            ));
        }

        if self.tenant_repo.find_by_slug(&slug).await?.is_some() {
            return Err(AppError::Conflict(format!(
                "Tenant with slug '{slug}' already exists"
            )));
        }

        let config = cmd.config.unwrap_or_else(|| serde_json::json!({}));
        validate_tenant_config(&config)?;

        let tenant = Tenant::new(slug, name, config);
        self.tenant_repo.create(&tenant).await
    }
}

/// Use case: retrieves an active tenant by ID.
pub struct GetTenantUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl GetTenantUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<Tenant, AppError> {
        self.tenant_repo
            .find_by_id(tenant_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))
    }
}

/// Use case: retrieves the sanitized public branding subset for an `ACTIVE` tenant by slug.
///
/// Anti-enumeration: invalid slugs, missing tenants, soft-deleted tenants, and non-`ACTIVE`
/// tenants all yield the exact same generic `AppError::NotFound`.
pub struct GetPublicTenantBrandingUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl GetPublicTenantBrandingUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(&self, raw_slug: &str) -> Result<PublicTenantBranding, AppError> {
        let slug = raw_slug.trim().to_ascii_lowercase();
        if !is_valid_public_tenant_slug(&slug) {
            return Err(AppError::NotFound("Tenant not found".to_string()));
        }

        self.tenant_repo
            .find_public_branding_by_slug(&slug)
            .await?
            .ok_or_else(|| AppError::NotFound("Tenant not found".to_string()))
    }
}

/// Use case: lists platform tenants with filtering and pagination.
pub struct ListTenantsUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl ListTenantsUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(
        &self,
        query: ListTenantsQuery,
    ) -> Result<(Vec<Tenant>, u64, u64, u64), AppError> {
        let page = query.page.unwrap_or(DEFAULT_PAGE);
        if page == 0 {
            return Err(AppError::BadRequest(
                "Query parameter 'page' must be >= 1".to_string(),
            ));
        }
        let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
        if !(1..=MAX_LIMIT).contains(&limit) {
            return Err(AppError::BadRequest(format!(
                "Query parameter 'limit' must be between 1 and {MAX_LIMIT}"
            )));
        }

        let search = query
            .search
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let status = match query.status {
            Some(raw) if !raw.trim().is_empty() => {
                let upper = raw.trim().to_uppercase();
                if !matches!(upper.as_str(), "ACTIVE" | "SUSPENDED" | "INACTIVE") {
                    return Err(AppError::BadRequest(format!(
                        "Invalid status filter '{raw}'. Expected ACTIVE, SUSPENDED, or INACTIVE"
                    )));
                }
                Some(upper)
            }
            _ => None,
        };

        let filter = TenantListFilter {
            search,
            status,
            created_after: query.created_after,
            page,
            limit,
        };

        let (tenants, total) = self.tenant_repo.list(&filter).await?;
        Ok((tenants, page, limit, total))
    }
}

struct TenantLifecycleDiff {
    features_changed: bool,
    status_changed: bool,
    reasons_changed: bool,
}

/// Use case: updates an existing tenant's slug, display name, status, or config.
pub struct UpdateTenantUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl UpdateTenantUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: UpdateTenantCommand,
    ) -> Result<Tenant, AppError> {
        let (tenant, _) = self.execute_with_lifecycle_diff(tenant_id, cmd).await?;
        Ok(tenant)
    }

    /// Executes a `platform:admin` tenant update, enforcing the anti-self-suspension guard,
    /// invalidating cached API keys when lifecycle state changes, and dispatching non-blocking
    /// `tenant_webhooks` scoped to the target tenant.
    pub async fn execute_platform_patch(
        &self,
        actor_tenant_id: Uuid,
        target_tenant_id: Uuid,
        cmd: UpdateTenantCommand,
        api_key_validator: &Arc<dyn ApiKeyValidator>,
        webhook_repo: Arc<dyn TenantWebhookRepository>,
        webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ) -> Result<Tenant, AppError> {
        if actor_tenant_id == target_tenant_id {
            let attempts_self_suspension = cmd
                .status
                .as_ref()
                .is_some_and(|s| !s.trim().eq_ignore_ascii_case("ACTIVE"))
                || cmd.add_suspension_reason.is_some()
                || cmd
                    .suspension_reasons
                    .as_ref()
                    .is_some_and(|reasons| !reasons.is_empty());
            if attempts_self_suspension {
                return Err(AppError::BadRequest(
                    "You cannot suspend or deactivate your own active tenant".to_string(),
                ));
            }
        }

        let (tenant, diff) = self
            .execute_with_lifecycle_diff(target_tenant_id, cmd)
            .await?;

        if diff.features_changed || diff.status_changed || diff.reasons_changed {
            api_key_validator.invalidate_tenant(target_tenant_id).await;
        }
        if diff.features_changed {
            tenant_webhook_use_cases::dispatch_tenant_lifecycle_event_async(
                webhook_repo.clone(),
                webhook_scheduler.clone(),
                target_tenant_id,
                TenantWebhookEvent::FeaturesUpdated,
            );
        }
        if diff.status_changed || diff.reasons_changed {
            tenant_webhook_use_cases::dispatch_tenant_lifecycle_event_async(
                webhook_repo,
                webhook_scheduler,
                target_tenant_id,
                TenantWebhookEvent::StatusUpdated,
            );
        }

        Ok(tenant)
    }

    async fn execute_with_lifecycle_diff(
        &self,
        tenant_id: Uuid,
        cmd: UpdateTenantCommand,
    ) -> Result<(Tenant, TenantLifecycleDiff), AppError> {
        let mut tenant = self
            .tenant_repo
            .find_by_id(tenant_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))?;

        let prev_features = tenant.enabled_feature_keys();
        let prev_status = tenant.status.clone();
        let prev_reasons = tenant.suspension_reasons.clone();

        if let Some(raw_slug) = cmd.slug {
            let slug = normalize_and_validate_slug(&raw_slug)?;
            if slug != tenant.slug {
                if let Some(existing) = self.tenant_repo.find_by_slug(&slug).await? {
                    if existing.id != tenant_id {
                        return Err(AppError::Conflict(format!(
                            "Tenant with slug '{slug}' already exists"
                        )));
                    }
                }
                tenant.slug = slug;
            }
        }

        if let Some(name) = cmd.name {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Tenant 'name' cannot be empty".to_string(),
                ));
            }
            tenant.name = trimmed.to_string();
        }

        let has_reason_delta =
            cmd.add_suspension_reason.is_some() || cmd.remove_suspension_reason.is_some();
        if cmd.status.is_some() && has_reason_delta {
            return Err(AppError::BadRequest(
                "Cannot combine 'status' with 'add_suspension_reason' or 'remove_suspension_reason' in the same update".to_string(),
            ));
        }
        if cmd.suspension_reasons.is_some() && has_reason_delta {
            return Err(AppError::BadRequest(
                "Cannot combine 'suspension_reasons' with 'add_suspension_reason' or 'remove_suspension_reason' in the same update".to_string(),
            ));
        }
        if cmd.add_suspension_reason.is_some() && cmd.remove_suspension_reason.is_some() {
            return Err(AppError::BadRequest(
                "Cannot specify both 'add_suspension_reason' and 'remove_suspension_reason' in the same update".to_string(),
            ));
        }

        if let Some(raw_reason) = cmd.add_suspension_reason {
            let reason = validate_suspension_reason(&raw_reason)?;
            if !tenant.suspension_reasons.contains(&reason) {
                if tenant.suspension_reasons.len() >= MAX_SUSPENSION_REASONS {
                    return Err(AppError::BadRequest(format!(
                        "Too many suspension reasons (max {MAX_SUSPENSION_REASONS})"
                    )));
                }
                tenant.suspension_reasons.push(reason);
            }
            if tenant.status.eq_ignore_ascii_case("ACTIVE") {
                tenant.status = "SUSPENDED".to_string();
            }
        } else if let Some(raw_reason) = cmd.remove_suspension_reason {
            let reason = validate_suspension_reason(&raw_reason)?;
            tenant.suspension_reasons.retain(|r| r != &reason);
            if tenant.suspension_reasons.is_empty()
                && tenant.status.eq_ignore_ascii_case("SUSPENDED")
            {
                tenant.status = "ACTIVE".to_string();
            }
        } else if let Some(raw_reasons) = cmd.suspension_reasons {
            let normalized = normalize_suspension_reasons(&raw_reasons)?;
            tenant.suspension_reasons = normalized;
            if let Some(status) = cmd.status {
                let upper = status.trim().to_uppercase();
                if !matches!(upper.as_str(), "ACTIVE" | "SUSPENDED" | "INACTIVE") {
                    return Err(AppError::BadRequest(format!(
                        "Invalid tenant status '{status}'. Expected ACTIVE, SUSPENDED, or INACTIVE"
                    )));
                }
                if upper == "ACTIVE" && !tenant.suspension_reasons.is_empty() {
                    return Err(AppError::BadRequest(
                        "Cannot set status to 'ACTIVE' with non-empty 'suspension_reasons'"
                            .to_string(),
                    ));
                }
                if upper == "SUSPENDED" && tenant.suspension_reasons.is_empty() {
                    tenant
                        .suspension_reasons
                        .push(SUSPENSION_REASON_ADMIN.to_string());
                }
                tenant.status = upper;
            } else if !tenant.suspension_reasons.is_empty() {
                if tenant.status.eq_ignore_ascii_case("ACTIVE") {
                    tenant.status = "SUSPENDED".to_string();
                }
            } else if tenant.status.eq_ignore_ascii_case("SUSPENDED") {
                tenant.status = "ACTIVE".to_string();
            }
        } else if let Some(status) = cmd.status {
            let upper = status.trim().to_uppercase();
            if !matches!(upper.as_str(), "ACTIVE" | "SUSPENDED" | "INACTIVE") {
                return Err(AppError::BadRequest(format!(
                    "Invalid tenant status '{status}'. Expected ACTIVE, SUSPENDED, or INACTIVE"
                )));
            }
            if upper == "ACTIVE" {
                // Explicit platform:admin override clears all suspension reasons.
                tenant.suspension_reasons.clear();
            } else if upper == "SUSPENDED" && tenant.suspension_reasons.is_empty() {
                // Default manual suspension reason when platform:admin does not specify one.
                tenant
                    .suspension_reasons
                    .push(SUSPENSION_REASON_ADMIN.to_string());
            }
            tenant.status = upper;
        }

        if let Some(config) = cmd.config {
            validate_tenant_config(&config)?;
            tenant.config = config;
        }

        let updated = self.tenant_repo.update(&tenant).await?;
        let diff = TenantLifecycleDiff {
            features_changed: prev_features != updated.enabled_feature_keys(),
            status_changed: !prev_status.eq_ignore_ascii_case(&updated.status),
            reasons_changed: prev_reasons != updated.suspension_reasons,
        };
        Ok((updated, diff))
    }

    /// Safely merges a tenant self-service `config` patch (branding/locale) into the existing
    /// JSONB config while preserving `config.features` and all other unrelated keys intact.
    pub async fn execute_self_config_patch(
        &self,
        tenant_id: Uuid,
        patch_config: serde_json::Value,
    ) -> Result<Tenant, AppError> {
        let patch_obj = patch_config.as_object().ok_or_else(|| {
            AppError::BadRequest("Tenant 'config' must be a JSON object".to_string())
        })?;
        validate_tenant_config(&patch_config)?;

        if patch_obj.contains_key("features") {
            return Err(AppError::Forbidden(
                "Only 'platform:admin' can modify tenant features".to_string(),
            ));
        }

        let mut tenant = self
            .tenant_repo
            .find_by_id(tenant_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))?;

        let mut merged = tenant.config.as_object().cloned().unwrap_or_default();

        for (key, value) in patch_obj {
            if key == "features" {
                continue;
            }
            match (merged.get_mut(key), value) {
                (
                    Some(serde_json::Value::Object(existing_sub)),
                    serde_json::Value::Object(patch_sub),
                ) => {
                    for (sub_k, sub_v) in patch_sub {
                        existing_sub.insert(sub_k.clone(), sub_v.clone());
                    }
                }
                _ => {
                    merged.insert(key.clone(), value.clone());
                }
            }
        }

        tenant.config = serde_json::Value::Object(merged);
        self.tenant_repo.update(&tenant).await
    }
}

/// Validates tenant JSONB `config` object, including safe URL scheme checks on
/// `config.branding.logoUrl` / `config.branding.logo_url` (defense-in-depth against XSS).
pub(crate) fn validate_tenant_config(config: &serde_json::Value) -> Result<(), AppError> {
    let Some(obj) = config.as_object() else {
        return Err(AppError::BadRequest(
            "Tenant 'config' must be a JSON object".to_string(),
        ));
    };
    if let Some(branding) = obj.get("branding").and_then(|v| v.as_object()) {
        for key in ["logoUrl", "logo_url"] {
            if let Some(raw_val) = branding.get(key) {
                if let Some(raw_str) = raw_val.as_str() {
                    validate_safe_logo_url(raw_str, key)?;
                } else if !raw_val.is_null() {
                    return Err(AppError::BadRequest(format!(
                        "Tenant 'config.branding.{key}' must be a string or null"
                    )));
                }
            }
        }
    }
    Ok(())
}

fn validate_safe_logo_url(raw: &str, field: &str) -> Result<(), AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > 2048 {
        return Err(AppError::BadRequest(format!(
            "Tenant 'config.branding.{field}' cannot exceed 2048 characters"
        )));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::BadRequest(format!(
            "Tenant 'config.branding.{field}' contains invalid whitespace or control characters"
        )));
    }
    if trimmed.starts_with('/') && !trimmed.starts_with("//") {
        return Ok(());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return Ok(());
    }
    Err(AppError::BadRequest(format!(
        "Tenant 'config.branding.{field}' must use https://, http://, or a relative path starting with '/'"
    )))
}

/// Use case: soft-deletes a platform tenant (`deleted_at = NOW()`, `status = 'SUSPENDED'`).
pub struct DeleteTenantUseCase {
    tenant_repo: Arc<dyn TenantRepository>,
}

impl DeleteTenantUseCase {
    pub fn new(tenant_repo: Arc<dyn TenantRepository>) -> Self {
        Self { tenant_repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<(), AppError> {
        let deleted = self.tenant_repo.soft_delete(tenant_id).await?;
        if !deleted {
            return Err(AppError::NotFound(format!(
                "Tenant '{tenant_id}' not found"
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod config_validation_tests {
    use super::{validate_tenant_config, GetPublicTenantBrandingUseCase};
    use crate::domain::models::{
        is_valid_hex_color, is_valid_public_tenant_slug, PublicTenantBranding, Tenant,
        DEFAULT_BRANDING_ACCENT_COLOR, DEFAULT_BRANDING_PRIMARY_COLOR,
    };
    use crate::domain::repositories::{TenantListFilter, TenantRepository};
    use async_trait::async_trait;
    use ikeda_core::error::AppError;
    use serde_json::json;
    use std::sync::Arc;
    use uuid::Uuid;

    struct StubPublicBrandingRepo {
        tenants: Vec<Tenant>,
    }

    #[async_trait]
    impl TenantRepository for StubPublicBrandingRepo {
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
            Ok((vec![], 0))
        }
        async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
            Ok(tenant.clone())
        }
        async fn soft_delete(&self, _id: Uuid) -> Result<bool, AppError> {
            Ok(false)
        }
        async fn find_public_branding_by_slug(
            &self,
            slug: &str,
        ) -> Result<Option<PublicTenantBranding>, AppError> {
            // Mirrors `public.get_public_tenant_branding_by_slug`: strictly ACTIVE + non-deleted.
            Ok(self
                .tenants
                .iter()
                .find(|t| {
                    t.slug.eq_ignore_ascii_case(slug)
                        && t.status == "ACTIVE"
                        && t.deleted_at.is_none()
                })
                .map(|t| {
                    let branding = t
                        .config
                        .get("branding")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    PublicTenantBranding::from_raw(&t.name, &branding)
                }))
        }
    }

    #[test]
    fn rejects_dangerous_logo_url_schemes_and_accepts_safe_urls() {
        // Regression [BUG-11]: identity-api must reject XSS schemes directly in config.branding.logoUrl / logo_url.
        for bad in [
            "javascript:alert(1)",
            "vbscript:msgbox(1)",
            "data:image/svg+xml,<svg/>",
            "//evil.example.com/logo.png",
            "https://evil.example.com/logo\n.png",
        ] {
            assert!(
                validate_tenant_config(&json!({ "branding": { "logo_url": bad } })).is_err(),
                "Expected '{bad}' to be rejected for logo_url"
            );
            assert!(
                validate_tenant_config(&json!({ "branding": { "logoUrl": bad } })).is_err(),
                "Expected '{bad}' to be rejected for logoUrl"
            );
        }

        for good in [
            "",
            "/images/logo.png",
            "https://cdn.kropy.cl/logo.webp",
            "http://localhost:8087/media/logo.png",
        ] {
            assert!(
                validate_tenant_config(&json!({ "branding": { "logoUrl": good } })).is_ok(),
                "Expected '{good}' to be accepted"
            );
        }
    }

    #[test]
    fn public_branding_validates_slug_hex_and_strict_https_logo_without_leaking_fields() {
        assert!(is_valid_public_tenant_slug("a"));
        assert!(is_valid_public_tenant_slug("anami-studio-2026"));
        assert!(!is_valid_public_tenant_slug(""));
        assert!(!is_valid_public_tenant_slug("-leading"));
        assert!(!is_valid_public_tenant_slug("trailing-"));
        assert!(!is_valid_public_tenant_slug("UPPER"));
        assert!(!is_valid_public_tenant_slug("bad_slug"));
        assert!(!is_valid_public_tenant_slug(&"a".repeat(64)));

        assert!(is_valid_hex_color("#fff"));
        assert!(is_valid_hex_color("#059669"));
        assert!(!is_valid_hex_color("059669"));
        assert!(!is_valid_hex_color("#12345"));
        assert!(!is_valid_hex_color(
            "red; background:url(javascript:alert(1))"
        ));

        // Non-HTTPS logo URLs and invalid colors must be discarded with safe Kropy fallbacks
        let sanitized = PublicTenantBranding::from_raw(
            "Mi Negocio",
            &json!({
                "displayName": "Clínica Norte",
                "logoUrl": "http://insecure.example.com/logo.png",
                "primaryColor": "expression(alert(1))",
                "accentColor": "#abc",
                "themeMode": "dark",
                "tenant_id": "00000000-0000-0000-0000-000000000001",
                "status": "ACTIVE",
                "features": { "billing": true },
                "billing": { "plan": "pro" }
            }),
        );
        assert_eq!(sanitized.display_name, "Clínica Norte");
        assert_eq!(sanitized.logo_url, "");
        assert_eq!(sanitized.primary_color, DEFAULT_BRANDING_PRIMARY_COLOR);
        assert_eq!(sanitized.accent_color, "#abc");
        assert_eq!(sanitized.theme_mode, "dark");

        // Serialized JSON must contain ONLY the 5 allowed public keys
        let serialized = serde_json::to_value(&sanitized).unwrap();
        let keys: Vec<&str> = serialized
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys.len(), 5);
        for forbidden in [
            "tenant_id",
            "tenantId",
            "id",
            "status",
            "features",
            "billing",
        ] {
            assert!(
                serialized.get(forbidden).is_none(),
                "Public branding must never expose '{forbidden}'"
            );
        }

        for bad_logo in [
            "javascript:alert(1)",
            "data:image/png;base64,AAAA",
            "http://cdn.example.com/logo.png",
            "/relative/logo.png",
            "//protocol-relative.example.com/logo.png",
        ] {
            let b = PublicTenantBranding::from_raw("Demo", &json!({ "logoUrl": bad_logo }));
            assert_eq!(b.logo_url, "", "Expected '{bad_logo}' to be rejected");
        }

        let valid_https = PublicTenantBranding::from_raw(
            "Demo",
            &json!({
                "logoUrl": "https://cdn.kropy.cl/tenants/demo/logo.webp",
                "primaryColor": "#1d4ed8",
                "accentColor": "invalid"
            }),
        );
        assert_eq!(
            valid_https.logo_url,
            "https://cdn.kropy.cl/tenants/demo/logo.webp"
        );
        assert_eq!(valid_https.primary_color, "#1d4ed8");
        assert_eq!(valid_https.accent_color, DEFAULT_BRANDING_ACCENT_COLOR);
    }

    #[tokio::test]
    async fn public_branding_use_case_returns_identical_404_for_missing_suspended_deleted_and_invalid_slugs(
    ) {
        let active = Tenant::new(
            "anami-studio".to_string(),
            "Anami Studio".to_string(),
            json!({
                "branding": {
                    "displayName": "Anami Studio",
                    "logoUrl": "https://cdn.kropy.cl/anami.webp",
                    "primaryColor": "#7c3aed",
                    "accentColor": "#1e1b4b",
                    "themeMode": "dark"
                },
                "features": { "billing": true }
            }),
        );

        let mut suspended = Tenant::new(
            "suspended-biz".to_string(),
            "Suspended Biz".to_string(),
            json!({ "branding": { "displayName": "Suspended Biz" } }),
        );
        suspended.status = "SUSPENDED".to_string();

        let mut deleted = Tenant::new(
            "deleted-biz".to_string(),
            "Deleted Biz".to_string(),
            json!({ "branding": { "displayName": "Deleted Biz" } }),
        );
        deleted.deleted_at = Some(chrono::Utc::now());

        let repo = Arc::new(StubPublicBrandingRepo {
            tenants: vec![active, suspended, deleted],
        });
        let uc = GetPublicTenantBrandingUseCase::new(repo);

        // Active tenant returns sanitized public branding
        let ok = uc.execute("ANAMI-STUDIO").await.unwrap();
        assert_eq!(ok.display_name, "Anami Studio");
        assert_eq!(ok.logo_url, "https://cdn.kropy.cl/anami.webp");
        assert_eq!(ok.primary_color, "#7c3aed");

        // Missing, suspended, deleted, and invalid slugs must return the exact same 404 message
        let mut messages = Vec::new();
        for slug in [
            "non-existent",
            "suspended-biz",
            "deleted-biz",
            "../bad",
            "-x",
        ] {
            match uc.execute(slug).await {
                Err(AppError::NotFound(msg)) => messages.push(msg),
                other => panic!("Expected NotFound for '{slug}', got {other:?}"),
            }
        }
        assert!(messages.iter().all(|m| m == "Tenant not found"));
    }
}
