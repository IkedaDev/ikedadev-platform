use crate::application::deserialize_double_option;
use crate::application::rbac::{
    has_gallery_publish, require_gallery_publish, require_gallery_read, require_gallery_write,
};
use crate::application::use_cases::webhook_use_cases::dispatch_gallery_webhooks_async;
use crate::domain::models::{Gallery, GalleryItem, GalleryStatus, WebhookEvent};
use crate::domain::ports::{
    CreateGalleryData, CreateGalleryItemData, GalleryRepository, UpdateGalleryData,
    UpdateGalleryItemData, WebhookRepository,
};
use crate::domain::services::{
    normalize_slug, validate_json_size, validate_public_url, MAX_METADATA_JSON_BYTES,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::WebhookDelayScheduler;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum length for gallery `slug` (kebab-case ASCII).
pub const MAX_GALLERY_SLUG_LEN: usize = 120;
/// Maximum length for gallery or item `title`.
pub const MAX_GALLERY_TITLE_LEN: usize = 255;
/// Maximum length for gallery `description` or item `caption`.
pub const MAX_GALLERY_TEXT_LEN: usize = 4000;
/// Maximum length for item `alt_text`.
pub const MAX_GALLERY_ALT_TEXT_LEN: usize = 255;
/// Maximum number of items allowed in a single atomic reorder request.
pub const MAX_REORDER_ITEMS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateGalleryCommand {
    pub title: String,
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub cover_image_url: Option<String>,
    #[serde(default)]
    pub display_order: Option<i32>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateGalleryCommand {
    pub title: Option<String>,
    pub slug: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub description: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub cover_image_url: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateGalleryStatusCommand {
    pub status: GalleryStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateGalleryItemCommand {
    pub image_url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub alt_text: Option<String>,
    #[serde(default)]
    pub display_order: Option<i32>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateGalleryItemCommand {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub title: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub caption: Option<Option<String>>,
    pub image_url: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub alt_text: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ReorderGalleryItemsCommand {
    pub item_ids: Vec<Uuid>,
}

fn validate_optional_text(
    raw: Option<String>,
    field_name: &str,
    max_len: usize,
) -> Result<Option<String>, AppError> {
    match raw {
        Some(v) => {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.chars().count() > max_len {
                Err(AppError::BadRequest(format!(
                    "{field_name} exceeds maximum length of {max_len} characters"
                )))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        None => Ok(None),
    }
}

fn validate_metadata_object(
    value: serde_json::Value,
    field_name: &str,
) -> Result<serde_json::Value, AppError> {
    if !value.is_object() {
        return Err(AppError::BadRequest(format!(
            "{field_name} must be a JSON object"
        )));
    }
    validate_json_size(&value, field_name, MAX_METADATA_JSON_BYTES)?;
    Ok(value)
}

fn validate_gallery_slug(raw: &str) -> Result<String, AppError> {
    let normalized = normalize_slug(raw, MAX_GALLERY_SLUG_LEN);
    if normalized.is_empty() {
        return Err(AppError::BadRequest(
            "slug must contain at least one alphanumeric character".to_string(),
        ));
    }
    Ok(normalized)
}

fn ensure_can_mutate_gallery(ctx: &TenantContext, gallery: &Gallery) -> Result<(), AppError> {
    if gallery.status == GalleryStatus::Published && !has_gallery_publish(ctx) {
        return Err(AppError::Forbidden(
            "Only users with 'content:gallery:publish' (or tenant:admin) can modify a PUBLISHED gallery"
                .to_string(),
        ));
    }
    Ok(())
}

pub async fn list_galleries(
    repo: &dyn GalleryRepository,
    ctx: &TenantContext,
    status: Option<GalleryStatus>,
    include_items: bool,
) -> Result<Vec<Gallery>, AppError> {
    require_gallery_read(ctx)?;
    repo.list(ctx.tenant_id, status, include_items).await
}

pub async fn get_gallery(
    repo: &dyn GalleryRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<Gallery, AppError> {
    require_gallery_read(ctx)?;
    repo.find_by_id(ctx.tenant_id, id, true)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))
}

pub async fn get_gallery_by_slug(
    repo: &dyn GalleryRepository,
    ctx: &TenantContext,
    slug: &str,
) -> Result<Gallery, AppError> {
    require_gallery_read(ctx)?;
    let normalized = validate_gallery_slug(slug)?;
    repo.find_published_by_slug(ctx.tenant_id, &normalized)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Published gallery '{normalized}' not found")))
}

pub async fn create_gallery(
    repo: &dyn GalleryRepository,
    ctx: &TenantContext,
    cmd: CreateGalleryCommand,
    allow_http_urls: bool,
) -> Result<Gallery, AppError> {
    require_gallery_write(ctx)?;

    let title = cmd.title.trim().to_string();
    if title.is_empty() || title.chars().count() > MAX_GALLERY_TITLE_LEN {
        return Err(AppError::BadRequest(format!(
            "title must be between 1 and {MAX_GALLERY_TITLE_LEN} characters"
        )));
    }

    let slug_source = cmd
        .slug
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&title);
    let slug = validate_gallery_slug(slug_source)?;

    let description = validate_optional_text(cmd.description, "description", MAX_GALLERY_TEXT_LEN)?;
    let cover_image_url = match cmd.cover_image_url {
        Some(raw) if !raw.trim().is_empty() => Some(validate_public_url(
            &raw,
            "cover_image_url",
            allow_http_urls,
        )?),
        _ => None,
    };
    let metadata = match cmd.metadata {
        Some(v) => validate_metadata_object(v, "metadata")?,
        None => serde_json::json!({}),
    };

    // Always starts in DRAFT -> does not trigger Deploy Hooks.
    repo.create(CreateGalleryData {
        tenant_id: ctx.tenant_id,
        slug,
        title,
        description,
        cover_image_url,
        display_order: cmd.display_order.unwrap_or(0),
        metadata,
        updated_by: ctx.user_id,
    })
    .await
}

pub async fn update_gallery(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateGalleryCommand,
    allow_http_urls: bool,
) -> Result<Gallery, AppError> {
    require_gallery_write(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))?;

    ensure_can_mutate_gallery(ctx, &existing)?;

    let title = match cmd.title {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_GALLERY_TITLE_LEN {
                return Err(AppError::BadRequest(format!(
                    "title must be between 1 and {MAX_GALLERY_TITLE_LEN} characters"
                )));
            }
            Some(trimmed)
        }
        None => None,
    };

    let slug = match cmd.slug {
        Some(raw) => Some(validate_gallery_slug(&raw)?),
        None => None,
    };

    let description = match cmd.description {
        Some(inner) => Some(validate_optional_text(
            inner,
            "description",
            MAX_GALLERY_TEXT_LEN,
        )?),
        None => None,
    };

    let cover_image_url = match cmd.cover_image_url {
        Some(Some(raw)) if !raw.trim().is_empty() => Some(Some(validate_public_url(
            &raw,
            "cover_image_url",
            allow_http_urls,
        )?)),
        Some(_) => Some(None),
        None => None,
    };

    let metadata = match cmd.metadata {
        Some(v) => Some(validate_metadata_object(v, "metadata")?),
        None => None,
    };

    let updated = repo
        .update(
            ctx.tenant_id,
            id,
            UpdateGalleryData {
                title,
                slug,
                description,
                cover_image_url,
                display_order: cmd.display_order,
                metadata,
                updated_by: ctx.user_id,
            },
        )
        .await?;

    if updated.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUpdated,
            updated.id,
            updated.slug.clone(),
        );
    }

    Ok(updated)
}

pub async fn update_gallery_status(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateGalleryStatusCommand,
) -> Result<Gallery, AppError> {
    require_gallery_publish(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))?;

    if existing.status == cmd.status {
        return repo
            .find_by_id(ctx.tenant_id, id, true)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")));
    }

    let updated = repo
        .update_status(ctx.tenant_id, id, cmd.status, ctx.user_id)
        .await?;

    let event = match (existing.status, updated.status) {
        (GalleryStatus::Draft, GalleryStatus::Published) => Some(WebhookEvent::GalleryPublished),
        (GalleryStatus::Published, GalleryStatus::Draft) => Some(WebhookEvent::GalleryUnpublished),
        _ => None,
    };

    if let Some(ev) = event {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            ev,
            updated.id,
            updated.slug.clone(),
        );
    }

    Ok(updated)
}

pub async fn delete_gallery(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<(), AppError> {
    require_gallery_publish(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))?;

    repo.soft_delete(ctx.tenant_id, id, ctx.user_id).await?;

    if existing.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUnpublished,
            existing.id,
            existing.slug,
        );
    }

    Ok(())
}

pub async fn add_gallery_item(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    gallery_id: Uuid,
    cmd: CreateGalleryItemCommand,
    allow_http_urls: bool,
) -> Result<GalleryItem, AppError> {
    require_gallery_write(ctx)?;

    let gallery = repo
        .find_by_id(ctx.tenant_id, gallery_id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{gallery_id}' not found")))?;

    ensure_can_mutate_gallery(ctx, &gallery)?;

    let image_url = validate_public_url(&cmd.image_url, "image_url", allow_http_urls)?;
    let title = validate_optional_text(cmd.title, "title", MAX_GALLERY_TITLE_LEN)?;
    let caption = validate_optional_text(cmd.caption, "caption", MAX_GALLERY_TEXT_LEN)?;
    let alt_text = validate_optional_text(cmd.alt_text, "alt_text", MAX_GALLERY_ALT_TEXT_LEN)?;
    let metadata = match cmd.metadata {
        Some(v) => validate_metadata_object(v, "metadata")?,
        None => serde_json::json!({}),
    };

    let item = repo
        .create_item(CreateGalleryItemData {
            tenant_id: ctx.tenant_id,
            gallery_id,
            title,
            caption,
            image_url,
            alt_text,
            display_order: cmd.display_order,
            metadata,
        })
        .await?;

    if gallery.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUpdated,
            gallery.id,
            gallery.slug,
        );
    }

    Ok(item)
}

#[allow(clippy::too_many_arguments)]
pub async fn update_gallery_item(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    gallery_id: Uuid,
    item_id: Uuid,
    cmd: UpdateGalleryItemCommand,
    allow_http_urls: bool,
) -> Result<GalleryItem, AppError> {
    require_gallery_write(ctx)?;

    let gallery = repo
        .find_by_id(ctx.tenant_id, gallery_id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{gallery_id}' not found")))?;

    ensure_can_mutate_gallery(ctx, &gallery)?;

    let title = match cmd.title {
        Some(inner) => Some(validate_optional_text(
            inner,
            "title",
            MAX_GALLERY_TITLE_LEN,
        )?),
        None => None,
    };
    let caption = match cmd.caption {
        Some(inner) => Some(validate_optional_text(
            inner,
            "caption",
            MAX_GALLERY_TEXT_LEN,
        )?),
        None => None,
    };
    let image_url = match cmd.image_url {
        Some(raw) => Some(validate_public_url(&raw, "image_url", allow_http_urls)?),
        None => None,
    };
    let alt_text = match cmd.alt_text {
        Some(inner) => Some(validate_optional_text(
            inner,
            "alt_text",
            MAX_GALLERY_ALT_TEXT_LEN,
        )?),
        None => None,
    };
    let metadata = match cmd.metadata {
        Some(v) => Some(validate_metadata_object(v, "metadata")?),
        None => None,
    };

    let item = repo
        .update_item(
            ctx.tenant_id,
            gallery_id,
            item_id,
            UpdateGalleryItemData {
                title,
                caption,
                image_url,
                alt_text,
                display_order: cmd.display_order,
                metadata,
            },
        )
        .await?;

    if gallery.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUpdated,
            gallery.id,
            gallery.slug,
        );
    }

    Ok(item)
}

pub async fn reorder_gallery_items(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    gallery_id: Uuid,
    cmd: ReorderGalleryItemsCommand,
) -> Result<Vec<GalleryItem>, AppError> {
    require_gallery_write(ctx)?;

    if cmd.item_ids.is_empty() {
        return Err(AppError::validation(
            "item_ids must contain at least one item ID",
            Vec::new(),
        ));
    }
    if cmd.item_ids.len() > MAX_REORDER_ITEMS {
        return Err(AppError::validation(
            format!("item_ids cannot exceed {MAX_REORDER_ITEMS} items per request"),
            Vec::new(),
        ));
    }

    let mut seen = HashSet::with_capacity(cmd.item_ids.len());
    for id in &cmd.item_ids {
        if !seen.insert(*id) {
            return Err(AppError::validation(
                format!("Duplicate item_id '{id}' in reorder payload"),
                Vec::new(),
            ));
        }
    }

    let gallery = repo
        .find_by_id(ctx.tenant_id, gallery_id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{gallery_id}' not found")))?;

    ensure_can_mutate_gallery(ctx, &gallery)?;

    let reordered = repo
        .reorder_items(ctx.tenant_id, gallery_id, &cmd.item_ids)
        .await?;

    if gallery.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUpdated,
            gallery.id,
            gallery.slug,
        );
    }

    Ok(reordered)
}

pub async fn delete_gallery_item(
    repo: &dyn GalleryRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    gallery_id: Uuid,
    item_id: Uuid,
) -> Result<(), AppError> {
    require_gallery_write(ctx)?;

    let gallery = repo
        .find_by_id(ctx.tenant_id, gallery_id, false)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Gallery '{gallery_id}' not found")))?;

    ensure_can_mutate_gallery(ctx, &gallery)?;

    repo.soft_delete_item(ctx.tenant_id, gallery_id, item_id)
        .await?;

    if gallery.status == GalleryStatus::Published {
        dispatch_gallery_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::GalleryUpdated,
            gallery.id,
            gallery.slug,
        );
    }

    Ok(())
}
