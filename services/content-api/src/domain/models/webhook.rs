use chrono::{DateTime, Utc};
use ikeda_core::webhooks::WebhookTriggerMode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Supported SSG Deploy Hook event names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum WebhookEvent {
    #[serde(rename = "article.published")]
    ArticlePublished,
    #[serde(rename = "article.updated")]
    ArticleUpdated,
    #[serde(rename = "article.unpublished")]
    ArticleUnpublished,
    #[serde(rename = "section.published")]
    SectionPublished,
    #[serde(rename = "section.updated")]
    SectionUpdated,
    #[serde(rename = "section.unpublished")]
    SectionUnpublished,
    #[serde(rename = "gallery.published")]
    GalleryPublished,
    #[serde(rename = "gallery.updated")]
    GalleryUpdated,
    #[serde(rename = "gallery.unpublished")]
    GalleryUnpublished,
}

impl WebhookEvent {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::ArticlePublished => "article.published",
            Self::ArticleUpdated => "article.updated",
            Self::ArticleUnpublished => "article.unpublished",
            Self::SectionPublished => "section.published",
            Self::SectionUpdated => "section.updated",
            Self::SectionUnpublished => "section.unpublished",
            Self::GalleryPublished => "gallery.published",
            Self::GalleryUpdated => "gallery.updated",
            Self::GalleryUnpublished => "gallery.unpublished",
        }
    }
}

/// Tenant-configured SSG Deploy Hook (Cloudflare Pages, Vercel, Netlify, etc.).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublishWebhook {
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
