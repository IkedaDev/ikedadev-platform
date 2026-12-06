use chrono::{DateTime, Utc};
use ikeda_core::webhooks::WebhookTriggerMode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Supported Catalog Deploy Hook event strings.
pub const ALLOWED_CATALOG_WEBHOOK_EVENTS: &[&str] = &[
    "catalog.item.changed",
    "catalog.category.changed",
    "catalog.variant.changed",
];

/// Supported Catalog SSG Deploy Hook event names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum CatalogWebhookEvent {
    #[serde(rename = "catalog.item.changed")]
    ItemChanged,
    #[serde(rename = "catalog.category.changed")]
    CategoryChanged,
    #[serde(rename = "catalog.variant.changed")]
    VariantChanged,
}

impl CatalogWebhookEvent {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::ItemChanged => "catalog.item.changed",
            Self::CategoryChanged => "catalog.category.changed",
            Self::VariantChanged => "catalog.variant.changed",
        }
    }
}

/// Tenant-configured Catalog SSG Deploy Hook (Cloudflare Pages, Vercel, Netlify, etc.).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogWebhook {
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
