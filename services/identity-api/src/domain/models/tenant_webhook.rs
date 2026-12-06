use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use ikeda_core::webhooks::{WebhookTriggerMode, MAX_COOLDOWN_SECONDS};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Minimum safe debounce delay (70s) to outlive the 60s `CachedApiKeyValidator` TTL
/// across distributed microservices before triggering a static site rebuild.
pub const MIN_TENANT_WEBHOOK_COOLDOWN_SECONDS: i32 = 70;

/// Default debounce delay (90s) for tenant lifecycle rebuild webhooks.
pub const DEFAULT_TENANT_WEBHOOK_COOLDOWN_SECONDS: i32 = 90;

/// Allowed event names for tenant lifecycle Deploy Hooks.
pub const ALLOWED_TENANT_WEBHOOK_EVENTS: &[&str] =
    &["tenant.features.updated", "tenant.status.updated"];

/// Supported tenant lifecycle webhook events.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum TenantWebhookEvent {
    #[serde(rename = "tenant.features.updated")]
    FeaturesUpdated,
    #[serde(rename = "tenant.status.updated")]
    StatusUpdated,
}

impl TenantWebhookEvent {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::FeaturesUpdated => "tenant.features.updated",
            Self::StatusUpdated => "tenant.status.updated",
        }
    }
}

/// Validates that `trigger_mode` is `DEBOUNCED` or `MANUAL` (`IMMEDIATE` is forbidden
/// on tenant lifecycle webhooks to avoid racing against the 60s API key cache TTL).
pub fn validate_tenant_webhook_trigger_mode(
    mode: WebhookTriggerMode,
) -> Result<WebhookTriggerMode, AppError> {
    match mode {
        WebhookTriggerMode::Debounced | WebhookTriggerMode::Manual => Ok(mode),
        WebhookTriggerMode::Immediate => Err(AppError::BadRequest(
            "Trigger mode 'IMMEDIATE' is not allowed for tenant lifecycle webhooks; use 'DEBOUNCED' (>= 70s) or 'MANUAL'"
                .to_string(),
        )),
    }
}

/// Validates that `cooldown_seconds` is within `70..=3600` seconds.
pub fn validate_tenant_webhook_cooldown(seconds: i32) -> Result<i32, AppError> {
    if !(MIN_TENANT_WEBHOOK_COOLDOWN_SECONDS..=MAX_COOLDOWN_SECONDS).contains(&seconds) {
        return Err(AppError::BadRequest(format!(
            "cooldown_seconds must be between {MIN_TENANT_WEBHOOK_COOLDOWN_SECONDS} and {MAX_COOLDOWN_SECONDS} seconds"
        )));
    }
    Ok(seconds)
}

/// Tenant-scoped Deploy Hook configured by `platform:admin` to rebuild a tenant's
/// external site (Astro/SSG) when commercial modules (`features`) or `status` change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantWebhook {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub trigger_mode: WebhookTriggerMode,
    pub cooldown_seconds: i32,
    pub has_pending_changes: bool,
    pub pending_changes_count: i32,
    pub pending_since: Option<DateTime<Utc>>,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i16>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}
