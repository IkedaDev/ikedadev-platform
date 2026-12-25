use crate::domain::models::{Gallery, GalleryItem, GallerySeo, GalleryStatus};
use chrono::{DateTime, NaiveDate, Utc};
use ikeda_core::error::AppError;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Debug, FromRow)]
pub(super) struct GalleryRow {
    pub(super) id: Uuid,
    pub(super) tenant_id: Uuid,
    pub(super) slug: String,
    pub(super) title: String,
    pub(super) description: Option<String>,
    pub(super) cover_image_url: Option<String>,
    pub(super) status: String,
    pub(super) display_order: i32,
    pub(super) event_date: Option<NaiveDate>,
    pub(super) category: Option<String>,
    pub(super) tags: Vec<String>,
    pub(super) location: Option<String>,
    pub(super) credit: Option<String>,
    pub(super) is_featured: bool,
    pub(super) seo: serde_json::Value,
    pub(super) metadata: serde_json::Value,
    pub(super) published_at: Option<DateTime<Utc>>,
    pub(super) updated_by: Option<Uuid>,
    pub(super) created_at: DateTime<Utc>,
    pub(super) updated_at: DateTime<Utc>,
    pub(super) deleted_at: Option<DateTime<Utc>>,
    pub(super) items_count: i64,
}

#[derive(Debug, FromRow)]
pub(super) struct GalleryItemRow {
    pub(super) id: Uuid,
    pub(super) tenant_id: Uuid,
    pub(super) gallery_id: Uuid,
    pub(super) title: Option<String>,
    pub(super) caption: Option<String>,
    pub(super) image_url: String,
    pub(super) alt_text: Option<String>,
    pub(super) display_order: i32,
    pub(super) metadata: serde_json::Value,
    pub(super) created_at: DateTime<Utc>,
    pub(super) updated_at: DateTime<Utc>,
    pub(super) deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<GalleryRow> for Gallery {
    type Error = AppError;

    fn try_from(r: GalleryRow) -> Result<Self, Self::Error> {
        let status = GalleryStatus::parse(&r.status).ok_or_else(|| {
            AppError::InternalServerError(format!("Invalid gallery status in DB: '{}'", r.status))
        })?;
        let seo: GallerySeo = serde_json::from_value(r.seo).unwrap_or_default();

        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            slug: r.slug,
            title: r.title,
            description: r.description,
            cover_image_url: r.cover_image_url,
            status,
            display_order: r.display_order,
            event_date: r.event_date,
            category: r.category,
            tags: r.tags,
            location: r.location,
            credit: r.credit,
            is_featured: r.is_featured,
            seo,
            metadata: r.metadata,
            published_at: r.published_at,
            updated_by: r.updated_by,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
            items_count: r.items_count,
            items: None,
        })
    }
}

impl From<GalleryItemRow> for GalleryItem {
    fn from(r: GalleryItemRow) -> Self {
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            gallery_id: r.gallery_id,
            title: r.title,
            caption: r.caption,
            image_url: r.image_url,
            alt_text: r.alt_text,
            display_order: r.display_order,
            metadata: r.metadata,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

pub(super) const GALLERY_SELECT_COLUMNS: &str = r#"
    g.id, g.tenant_id, g.slug, g.title, g.description, g.cover_image_url,
    g.status, g.display_order, g.event_date, g.category, g.tags,
    g.location, g.credit, g.is_featured, g.seo, g.metadata,
    g.published_at, g.updated_by, g.created_at, g.updated_at, g.deleted_at,
    (
        SELECT COUNT(*)
        FROM gallery_items gi
        WHERE gi.gallery_id = g.id
          AND gi.tenant_id = g.tenant_id
          AND gi.deleted_at IS NULL
    ) AS items_count
"#;

pub(super) const GALLERY_ITEM_COLUMNS: &str = r#"
    id, tenant_id, gallery_id, title, caption, image_url, alt_text,
    display_order, metadata, created_at, updated_at, deleted_at
"#;
