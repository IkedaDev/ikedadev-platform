use crate::domain::models::ArticleSeo;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Structured SEO metadata for a gallery (shares the exact contract of `ArticleSeo`).
pub type GallerySeo = ArticleSeo;

/// Publication lifecycle status of a photo gallery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GalleryStatus {
    Draft,
    Published,
}

impl GalleryStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "DRAFT",
            Self::Published => "PUBLISHED",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "DRAFT" => Some(Self::Draft),
            "PUBLISHED" => Some(Self::Published),
            _ => None,
        }
    }
}

/// Individual image item belonging to a multi-tenant gallery.
/// Domain-agnostic: optional per-photo `credit` / `location` live inside `metadata` JSONB.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct GalleryItem {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub gallery_id: Uuid,
    pub title: Option<String>,
    pub caption: Option<String>,
    pub image_url: String,
    pub alt_text: Option<String>,
    pub display_order: i32,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Multi-tenant photo gallery with optional nested items ordered by `display_order ASC`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Gallery {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub cover_image_url: Option<String>,
    pub status: GalleryStatus,
    pub display_order: i32,
    pub event_date: Option<NaiveDate>,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub location: Option<String>,
    pub credit: Option<String>,
    pub is_featured: bool,
    pub seo: GallerySeo,
    pub metadata: serde_json::Value,
    pub published_at: Option<DateTime<Utc>>,
    pub updated_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// Number of active (non-deleted) items in this gallery.
    pub items_count: i64,
    /// Ordered list of active items (included on detail/by-slug endpoints or when `include_items=true`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<GalleryItem>>,
}
