use chrono::{DateTime, Utc};
use ikeda_core::webhooks::WebhookTriggerMode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Supported Offers Deploy Hook event strings (public automatic promotions only).
pub const ALLOWED_OFFER_WEBHOOK_EVENTS: &[&str] =
    &["offer.created", "offer.updated", "offer.deleted"];

/// Supported Offers SSG Deploy Hook event names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum OfferWebhookEvent {
    #[serde(rename = "offer.created")]
    Created,
    #[serde(rename = "offer.updated")]
    Updated,
    #[serde(rename = "offer.deleted")]
    Deleted,
}

impl OfferWebhookEvent {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Created => "offer.created",
            Self::Updated => "offer.updated",
            Self::Deleted => "offer.deleted",
        }
    }
}

/// Tenant-configured Offers SSG Deploy Hook (Cloudflare Pages, Vercel, Netlify, etc.).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct OfferWebhook {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub trigger_mode: WebhookTriggerMode,
    pub cooldown_seconds: i32,
    pub pending_since: Option<DateTime<Utc>>,
    pub pending_changes_count: i32,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i16>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}
