use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use ikeda_core::tenant::resolve_enabled_features_from_json;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Standard suspension reason code for SaaS billing delinquency / cancellation.
pub const SUSPENSION_REASON_BILLING: &str = "BILLING";
/// Standard suspension reason code for manual administrative suspension.
pub const SUSPENSION_REASON_ADMIN: &str = "ADMIN";
/// Standard suspension reason code for planned or emergency maintenance.
pub const SUSPENSION_REASON_MAINTENANCE: &str = "MAINTENANCE";
/// Standard suspension reason code for abuse / policy violation.
pub const SUSPENSION_REASON_ABUSE: &str = "ABUSE";

/// Maximum number of concurrent suspension reasons allowed on a single tenant.
pub const MAX_SUSPENSION_REASONS: usize = 16;
/// Maximum length of a single `UPPER_SNAKE_CASE` suspension reason code.
pub const MAX_SUSPENSION_REASON_LEN: usize = 64;

/// Validates and normalizes a single suspension reason code into `UPPER_SNAKE_CASE`.
///
/// Supports well-known codes (`BILLING`, `ADMIN`, `MAINTENANCE`, `ABUSE`) as well as
/// future extensible codes matching `^[A-Z][A-Z0-9_]{0,63}$`.
pub fn validate_suspension_reason(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_uppercase();
    if normalized.is_empty() || normalized.len() > MAX_SUSPENSION_REASON_LEN {
        return Err(AppError::BadRequest(format!(
            "Invalid suspension reason '{raw}': must be 1..={MAX_SUSPENSION_REASON_LEN} characters in UPPER_SNAKE_CASE"
        )));
    }
    let mut chars = normalized.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_uppercase());
    let rest_ok = chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !first_ok || !rest_ok || normalized.ends_with('_') || normalized.contains("__") {
        return Err(AppError::BadRequest(format!(
            "Invalid suspension reason '{raw}': must be UPPER_SNAKE_CASE (e.g. BILLING, ADMIN, MAINTENANCE, ABUSE)"
        )));
    }
    Ok(normalized)
}

/// Validates and deduplicates a list of suspension reason codes preserving insertion order.
pub fn normalize_suspension_reasons(raw: &[String]) -> Result<Vec<String>, AppError> {
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let code = validate_suspension_reason(item)?;
        if !out.contains(&code) {
            out.push(code);
        }
    }
    if out.len() > MAX_SUSPENSION_REASONS {
        return Err(AppError::BadRequest(format!(
            "Too many suspension reasons (max {MAX_SUSPENSION_REASONS})"
        )));
    }
    Ok(out)
}

/// Resolves the deterministic primary suspension reason for UI/site rendering.
///
/// Priority: `ABUSE` > `ADMIN` > `MAINTENANCE` > `BILLING` > first remaining custom code.
#[must_use]
pub fn resolve_primary_suspension_reason(reasons: &[String]) -> Option<String> {
    const PRIORITY: &[&str] = &[
        SUSPENSION_REASON_ABUSE,
        SUSPENSION_REASON_ADMIN,
        SUSPENSION_REASON_MAINTENANCE,
        SUSPENSION_REASON_BILLING,
    ];
    for &code in PRIORITY {
        if reasons.iter().any(|r| r == code) {
            return Some(code.to_string());
        }
    }
    reasons.first().cloned()
}

/// Sanitized tenant availability status returned by `GET /v1/tenants/me/status`.
///
/// Exposes zero internal notes or cross-tenant metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantSiteStatus {
    /// Lifecycle status (`"ACTIVE"` or `"SUSPENDED"`).
    pub status: String,
    /// Active suspension reasons (always empty `[]` when `status == "ACTIVE"`).
    pub reasons: Vec<String>,
    /// Highest-priority suspension reason (always `null` when `status == "ACTIVE"`).
    pub primary_reason: Option<String>,
}

impl TenantSiteStatus {
    /// Builds a sanitized `TenantSiteStatus` guaranteeing empty `reasons` and `None`
    /// `primary_reason` whenever `status == "ACTIVE"`.
    #[must_use]
    pub fn from_status_and_reasons(status: String, reasons: Vec<String>) -> Self {
        let normalized_status = status.trim().to_ascii_uppercase();
        if normalized_status == "ACTIVE" {
            return Self {
                status: "ACTIVE".to_string(),
                reasons: Vec::new(),
                primary_reason: None,
            };
        }
        let primary_reason = resolve_primary_suspension_reason(&reasons);
        Self {
            status: normalized_status,
            reasons,
            primary_reason,
        }
    }
}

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
    #[serde(default)]
    pub gallery: bool,
    pub media: bool,
    #[serde(default)]
    pub customer_auth: bool,
    #[serde(default)]
    pub inventory: bool,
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
            gallery: false,
            media: true,
            customer_auth: false,
            inventory: false,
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
            gallery: enabled.contains("gallery"),
            media: enabled.contains("media"),
            customer_auth: enabled.contains("customer_auth"),
            inventory: enabled.contains("inventory"),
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
    /// Independent active suspension reasons (e.g. `["BILLING"]`, `["ADMIN"]`).
    #[serde(default)]
    pub suspension_reasons: Vec<String>,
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
            suspension_reasons: Vec::new(),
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
