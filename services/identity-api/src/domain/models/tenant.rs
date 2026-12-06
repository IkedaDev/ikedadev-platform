use chrono::{DateTime, Utc};
use ikeda_core::tenant::resolve_enabled_features_from_json;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Typed commercial feature entitlements stored in `tenants.config.features`.
///
/// Supports backwards-compatible fallback from the legacy `content` flag:
/// `blog = raw.blog ?? raw.content ?? true`,
/// `site_sections = raw.site_sections ?? raw.content ?? true`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantFeatures {
    pub crm: bool,
    pub catalog: bool,
    pub events: bool,
    pub bookings: bool,
    pub telemetry: bool,
    pub blog: bool,
    pub site_sections: bool,
    pub media: bool,
}

impl Default for TenantFeatures {
    fn default() -> Self {
        Self {
            crm: true,
            catalog: true,
            events: true,
            bookings: true,
            telemetry: true,
            blog: true,
            site_sections: true,
            media: true,
        }
    }
}

impl TenantFeatures {
    /// Parses `tenants.config` (specifically `config.features`) into typed `TenantFeatures`,
    /// applying defaults and legacy `content` fallback when explicit keys are absent.
    #[must_use]
    pub fn from_tenant_config(config: &serde_json::Value) -> Self {
        let raw = config
            .get("features")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let enabled = resolve_enabled_features_from_json(&raw);
        Self {
            crm: enabled.contains("crm"),
            catalog: enabled.contains("catalog"),
            events: enabled.contains("events"),
            bookings: enabled.contains("bookings"),
            telemetry: enabled.contains("telemetry"),
            blog: enabled.contains("blog"),
            site_sections: enabled.contains("site_sections"),
            media: enabled.contains("media"),
        }
    }

    /// Returns a deterministic sorted list of enabled commercial module keys
    /// (including any extensible boolean feature keys present in `config.features`).
    #[must_use]
    pub fn enabled_keys_from_config(config: &serde_json::Value) -> Vec<String> {
        let raw = config
            .get("features")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let mut keys: Vec<String> = resolve_enabled_features_from_json(&raw)
            .into_iter()
            .collect();
        keys.sort();
        keys
    }
}

/// Platform tenant entity representing a business customer of `ikedadev-platform`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Tenant {
    /// Unique tenant identifier (propagated as `tenant_id` across all microservices).
    pub id: Uuid,
    /// Unique URL-safe slug (e.g. `"anami-studio"`).
    pub slug: String,
    /// Display name of the tenant organization.
    pub name: String,
    /// Lifecycle status (e.g. `"ACTIVE"`, `"SUSPENDED"`).
    pub status: String,
    /// Flexible tenant-level JSONB configuration (branding, enabled modules, quotas).
    pub config: serde_json::Value,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last modification timestamp in UTC.
    pub updated_at: DateTime<Utc>,
    /// Soft deletion timestamp (`None` if active).
    pub deleted_at: Option<DateTime<Utc>>,
}

impl Tenant {
    /// Instantiates a new active `Tenant`.
    #[must_use]
    pub fn new(slug: String, name: String, config: serde_json::Value) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4(),
            slug,
            name,
            status: "ACTIVE".to_string(),
            config,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }
    }

    /// Resolves typed `TenantFeatures` from this tenant's JSONB `config`.
    #[must_use]
    pub fn features(&self) -> TenantFeatures {
        TenantFeatures::from_tenant_config(&self.config)
    }

    /// Returns the sorted list of enabled commercial feature keys for JWT `features` claims.
    #[must_use]
    pub fn enabled_feature_keys(&self) -> Vec<String> {
        TenantFeatures::enabled_keys_from_config(&self.config)
    }
}
