use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Allowed event names for `platform:admin` tenant suspension/status webhooks.
pub const ALLOWED_PLATFORM_BILLING_WEBHOOK_EVENTS: &[&str] = &[
    "platform.subscription.expiring_soon",
    "platform.subscription.past_due",
    "platform.subscription.suspended",
    "platform.subscription.canceled",
    "platform.subscription.reactivated",
];

/// Internal representation of a `platform:admin`-configured webhook for a target tenant.
/// Never returned directly in API responses because it holds `signing_secret`.
#[derive(Debug, Clone)]
pub struct PlatformBillingWebhook {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub signing_secret: Option<String>,
    pub events: Vec<String>,
    pub is_active: bool,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i16>,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Public API view of a `platform:admin` billing webhook (redacts `signing_secret`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformBillingWebhookPublicView {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub has_signing_secret: bool,
    pub events: Vec<String>,
    pub is_active: bool,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i16>,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<PlatformBillingWebhook> for PlatformBillingWebhookPublicView {
    fn from(hook: PlatformBillingWebhook) -> Self {
        Self {
            id: hook.id,
            tenant_id: hook.tenant_id,
            name: hook.name,
            target_url: hook.target_url,
            has_signing_secret: hook
                .signing_secret
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty()),
            events: hook.events,
            is_active: hook.is_active,
            last_triggered_at: hook.last_triggered_at,
            last_status_code: hook.last_status_code,
            last_error: hook.last_error,
            created_at: hook.created_at,
            updated_at: hook.updated_at,
        }
    }
}

/// Result returned when `platform:admin` triggers a test delivery of a billing webhook.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformBillingWebhookTestResult {
    pub ok: bool,
    pub status_code: i16,
    pub event: String,
    pub error: Option<String>,
}

/// Structured lifecycle notification event emitted by `process-due` and `expiring-soon`
/// queries so `portal/bff` can forward it to a decoupled notification adapter (e.g. future `email-api`)
/// without coupling `billing-api` to any email provider or other Rust service.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SubscriptionLifecycleEvent {
    pub event_type: String,
    pub tenant_id: Uuid,
    pub subscription_id: Uuid,
    pub client_id: Option<Uuid>,
    pub status: String,
    pub current_period_end: DateTime<Utc>,
    pub grace_period_ends_at: Option<DateTime<Utc>>,
    pub amount: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
}
