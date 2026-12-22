use crate::domain::models::{
    Article, ArticleRevision, ArticleSeo, ArticleStatus, ContentCategory, ContentTag, Gallery,
    GalleryItem, GallerySeo, GalleryStatus, ImportSectionsResult, PublishWebhook,
    SectionFieldDefinition, SectionImportMode, SectionStatus, SiteSection,
    SiteSettingFieldDefinition, SiteSettings,
};
use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct CreateArticleData {
    pub tenant_id: Uuid,
    pub category_id: Option<Uuid>,
    pub slug: String,
    pub title: String,
    pub excerpt: Option<String>,
    pub content_json: serde_json::Value,
    pub content_html: String,
    pub cover_image_url: Option<String>,
    pub author_id: Option<Uuid>,
    pub author_name_snapshot: Option<String>,
    pub word_count: i32,
    pub reading_time_minutes: i32,
    pub seo: ArticleSeo,
    pub metadata: serde_json::Value,
    pub tag_ids: Vec<Uuid>,
}

#[derive(Debug, Clone)]
pub struct UpdateArticleData {
    pub category_id: Option<Option<Uuid>>,
    pub slug: Option<String>,
    pub title: Option<String>,
    pub excerpt: Option<Option<String>>,
    pub content_json: Option<serde_json::Value>,
    pub content_html: Option<String>,
    pub cover_image_url: Option<Option<String>>,
    pub word_count: Option<i32>,
    pub reading_time_minutes: Option<i32>,
    pub seo: Option<ArticleSeo>,
    pub metadata: Option<serde_json::Value>,
    pub tag_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Clone)]
pub struct CreateRevisionData {
    pub tenant_id: Uuid,
    pub article_id: Uuid,
    pub title: String,
    pub content_json: serde_json::Value,
    pub content_html: String,
    pub edited_by: Option<Uuid>,
}

#[derive(Debug, Clone)]
pub struct CreateCategoryData {
    pub tenant_id: Uuid,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub display_order: i32,
}

#[derive(Debug, Clone)]
pub struct UpdateCategoryData {
    pub name: Option<String>,
    pub slug: Option<String>,
    pub description: Option<Option<String>>,
    pub display_order: Option<i32>,
}

#[derive(Debug, Clone)]
pub struct CreateTagData {
    pub tenant_id: Uuid,
    pub name: String,
    pub slug: String,
}

#[derive(Debug, Clone)]
pub struct CreateWebhookData {
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub trigger_mode: ikeda_core::webhooks::WebhookTriggerMode,
    pub cooldown_seconds: i32,
}

#[derive(Debug, Clone)]
pub struct UpdateWebhookData {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<ikeda_core::webhooks::WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

#[async_trait]
pub trait ArticleRepository: Send + Sync {
    async fn create(&self, data: CreateArticleData) -> Result<Article, AppError>;
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Article>, AppError>;
    async fn find_by_slug(&self, tenant_id: Uuid, slug: &str) -> Result<Option<Article>, AppError>;
    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Article>, u64), AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateArticleData,
    ) -> Result<Article, AppError>;
    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: ArticleStatus,
        published_at: Option<DateTime<Utc>>,
        scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<Article, AppError>;
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<Article, AppError>;

    /// Creates a new revision snapshot and prunes old versions beyond `keep_last` (20).
    async fn create_revision(
        &self,
        data: CreateRevisionData,
        keep_last: i64,
    ) -> Result<ArticleRevision, AppError>;
    async fn list_revisions(
        &self,
        tenant_id: Uuid,
        article_id: Uuid,
    ) -> Result<Vec<ArticleRevision>, AppError>;
    async fn find_revision(
        &self,
        tenant_id: Uuid,
        article_id: Uuid,
        revision_id: Uuid,
    ) -> Result<Option<ArticleRevision>, AppError>;
}

#[async_trait]
pub trait TaxonomyRepository: Send + Sync {
    async fn create_category(&self, data: CreateCategoryData) -> Result<ContentCategory, AppError>;
    async fn list_categories(&self, tenant_id: Uuid) -> Result<Vec<ContentCategory>, AppError>;
    async fn update_category(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateCategoryData,
    ) -> Result<ContentCategory, AppError>;
    async fn soft_delete_category(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;

    async fn create_tag(&self, data: CreateTagData) -> Result<ContentTag, AppError>;
    async fn list_tags(&self, tenant_id: Uuid) -> Result<Vec<ContentTag>, AppError>;
    async fn soft_delete_tag(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;
}

/// Atomic decision returned by `WebhookRepository::claim_or_defer_scheduled_flush`.
#[derive(Debug, Clone)]
pub enum ScheduledFlushDecision {
    /// Window elapsed (or remaining <= 5s / max_wait reached): batch claimed and ready to deliver.
    Claimed {
        webhook: PublishWebhook,
        flushed_changes: i32,
    },
    /// Additional changes arrived within the window: caller must schedule a single deferred QStash flush.
    Defer {
        delay_seconds: u64,
        scheduled_for: DateTime<Utc>,
    },
    /// A deferred schedule already covers `target_flush_at` (duplicate/retry callback no-op).
    AlreadyDeferred,
    /// No pending changes remain (already flushed manually or by an earlier callback).
    AlreadyFlushed,
}

#[async_trait]
pub trait WebhookRepository: Send + Sync {
    async fn create(&self, data: CreateWebhookData) -> Result<PublishWebhook, AppError>;
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PublishWebhook>, AppError>;
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PublishWebhook>, AppError>;
    async fn find_active_for_event(
        &self,
        tenant_id: Uuid,
        event_name: &str,
    ) -> Result<Vec<PublishWebhook>, AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateWebhookData,
    ) -> Result<PublishWebhook, AppError>;
    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
    ) -> Result<(), AppError>;
    /// Atomically marks a webhook as having pending changes.
    /// Returns `Some((is_first_in_batch, cooldown_seconds))` if updated.
    async fn mark_pending(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError>;
    /// Atomically evaluates a scheduled flush callback using PostgreSQL's clock:
    /// either claims the batch (when remaining <= 5s or max_wait reached), defers once
    /// by updating `scheduled_for`, or returns a no-op (`AlreadyDeferred` / `AlreadyFlushed`).
    async fn claim_or_defer_scheduled_flush(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<ScheduledFlushDecision, AppError>;
    /// Compensation helper clearing `scheduled_for` if QStash scheduling fails.
    /// When `expected_scheduled_for` is `Some(ts)`, only clears if `scheduled_for = ts`.
    async fn clear_scheduled_for(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        expected_scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<(), AppError>;
    /// Atomically claims and resets pending state for a single webhook.
    /// Returns `Some((webhook, flushed_changes))` if it had pending changes.
    async fn claim_pending_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(PublishWebhook, i32)>, AppError>;
    /// Atomically claims and resets pending state for all pending active webhooks of a tenant.
    async fn claim_all_pending(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<(PublishWebhook, i32)>, AppError>;
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;
}

#[derive(Debug, Clone)]
pub struct CreateSectionData {
    pub tenant_id: Uuid,
    pub section_key: String,
    pub title: String,
    pub description: Option<String>,
    pub display_order: i32,
    pub fields_schema: Vec<SectionFieldDefinition>,
    pub content: serde_json::Value,
    pub is_structure_locked: bool,
    pub updated_by: Option<Uuid>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateSectionData {
    pub section_key: Option<String>,
    pub title: Option<String>,
    pub description: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub fields_schema: Option<Vec<SectionFieldDefinition>>,
    pub content: Option<serde_json::Value>,
    pub is_structure_locked: Option<bool>,
    pub updated_by: Option<Uuid>,
}

#[derive(Debug, Clone)]
pub struct ImportSectionPreparedItem {
    pub section_key: String,
    pub title: String,
    pub description: Option<String>,
    pub display_order: i32,
    pub fields_schema: Vec<SectionFieldDefinition>,
    /// Pre-validated/sanitized content to store when creating a new section.
    pub new_content: serde_json::Value,
    /// Status to store when creating a new section.
    pub new_status: SectionStatus,
    /// Optional raw content from blueprint (used only if `overwrite_existing_content == true` in `SyncSchema`).
    pub raw_overwrite_content: Option<serde_json::Value>,
    pub is_structure_locked: bool,
}

#[derive(Debug, Clone)]
pub struct ImportBlueprintOutcome {
    pub result: ImportSectionsResult,
    /// Representative `(section_id, section_key)` if at least one `PUBLISHED` section was created or updated.
    pub published_webhook_target: Option<(Uuid, String)>,
}

#[async_trait]
pub trait SectionRepository: Send + Sync {
    async fn create(&self, data: CreateSectionData) -> Result<SiteSection, AppError>;
    async fn list(
        &self,
        tenant_id: Uuid,
        status: Option<SectionStatus>,
    ) -> Result<Vec<SiteSection>, AppError>;
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<SiteSection>, AppError>;
    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        section_key: &str,
    ) -> Result<Option<SiteSection>, AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateSectionData,
    ) -> Result<SiteSection, AppError>;
    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: SectionStatus,
        published_at: Option<DateTime<Utc>>,
        updated_by: Option<Uuid>,
    ) -> Result<SiteSection, AppError>;
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;
    async fn import_blueprint(
        &self,
        tenant_id: Uuid,
        mode: SectionImportMode,
        overwrite_existing_content: bool,
        allow_http_urls: bool,
        updated_by: Option<Uuid>,
        items: Vec<ImportSectionPreparedItem>,
    ) -> Result<ImportBlueprintOutcome, AppError>;
}

#[derive(Debug, Clone, Default)]
pub struct GalleryListFilter {
    pub status: Option<GalleryStatus>,
    pub category: Option<String>,
    pub tag: Option<String>,
    pub featured: Option<bool>,
    pub year: Option<i32>,
    pub include_items: bool,
}

#[derive(Debug, Clone)]
pub struct CreateGalleryData {
    pub tenant_id: Uuid,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub cover_image_url: Option<String>,
    pub display_order: i32,
    pub event_date: Option<NaiveDate>,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub location: Option<String>,
    pub credit: Option<String>,
    pub is_featured: bool,
    pub seo: GallerySeo,
    pub metadata: serde_json::Value,
    pub updated_by: Option<Uuid>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateGalleryData {
    pub title: Option<String>,
    pub slug: Option<String>,
    pub description: Option<Option<String>>,
    pub cover_image_url: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub event_date: Option<Option<NaiveDate>>,
    pub category: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    pub location: Option<Option<String>>,
    pub credit: Option<Option<String>>,
    pub is_featured: Option<bool>,
    pub seo: Option<GallerySeo>,
    pub metadata: Option<serde_json::Value>,
    pub updated_by: Option<Uuid>,
}

#[derive(Debug, Clone)]
pub struct CreateGalleryItemData {
    pub tenant_id: Uuid,
    pub gallery_id: Uuid,
    pub title: Option<String>,
    pub caption: Option<String>,
    pub image_url: String,
    pub alt_text: Option<String>,
    pub display_order: Option<i32>,
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateGalleryItemData {
    pub title: Option<Option<String>>,
    pub caption: Option<Option<String>>,
    pub image_url: Option<String>,
    pub alt_text: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub metadata: Option<serde_json::Value>,
}

#[async_trait]
pub trait GalleryRepository: Send + Sync {
    async fn create(&self, data: CreateGalleryData) -> Result<Gallery, AppError>;
    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &GalleryListFilter,
    ) -> Result<Vec<Gallery>, AppError>;
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        include_items: bool,
    ) -> Result<Option<Gallery>, AppError>;
    async fn find_published_by_slug(
        &self,
        tenant_id: Uuid,
        slug: &str,
    ) -> Result<Option<Gallery>, AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateGalleryData,
    ) -> Result<Gallery, AppError>;
    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: GalleryStatus,
        updated_by: Option<Uuid>,
    ) -> Result<Gallery, AppError>;
    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        updated_by: Option<Uuid>,
    ) -> Result<(), AppError>;

    async fn create_item(&self, data: CreateGalleryItemData) -> Result<GalleryItem, AppError>;
    async fn create_items_batch(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        items: Vec<CreateGalleryItemData>,
    ) -> Result<Vec<GalleryItem>, AppError>;
    async fn update_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
        data: UpdateGalleryItemData,
    ) -> Result<GalleryItem, AppError>;
    async fn reorder_items(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_ids: &[Uuid],
    ) -> Result<Vec<GalleryItem>, AppError>;
    async fn soft_delete_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
    ) -> Result<(), AppError>;
}

#[derive(Debug, Clone)]
pub struct UpsertSiteSettingsData {
    pub tenant_id: Uuid,
    pub template_id: String,
    pub schema_version: i32,
    pub settings_schema: Vec<SiteSettingFieldDefinition>,
    pub values: serde_json::Value,
    pub updated_by: Option<Uuid>,
}

#[async_trait]
pub trait SiteSettingsRepository: Send + Sync {
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Option<SiteSettings>, AppError>;
    async fn upsert(&self, data: UpsertSiteSettingsData) -> Result<SiteSettings, AppError>;
    async fn update_values(
        &self,
        tenant_id: Uuid,
        values: serde_json::Value,
        updated_by: Option<Uuid>,
    ) -> Result<SiteSettings, AppError>;
}
