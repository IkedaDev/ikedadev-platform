use crate::application::rbac::{
    has_sections_publish, is_platform_admin, require_sections_publish, require_sections_read,
    require_sections_write,
};
use crate::application::use_cases::webhook_use_cases::dispatch_section_webhooks_async;
use crate::domain::models::{SectionFieldDefinition, SectionStatus, SiteSection, WebhookEvent};
use crate::domain::ports::{
    CreateSectionData, SectionRepository, UpdateSectionData, WebhookRepository,
};
use crate::domain::section_services::{
    normalize_section_key, validate_and_sanitize_content, validate_fields_schema,
};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::WebhookDelayScheduler;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateSectionCommand {
    pub section_key: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub display_order: Option<i32>,
    #[serde(default)]
    pub fields_schema: Vec<SectionFieldDefinition>,
    #[serde(default)]
    pub content: Option<serde_json::Value>,
    #[serde(default)]
    pub is_structure_locked: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateSectionCommand {
    pub section_key: Option<String>,
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::application::deserialize_double_option"
    )]
    pub description: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub fields_schema: Option<Vec<SectionFieldDefinition>>,
    pub content: Option<serde_json::Value>,
    pub is_structure_locked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateSectionStatusCommand {
    pub status: SectionStatus,
}

fn parse_actor_uuid(ctx: &TenantContext) -> Option<Uuid> {
    ctx.user_id
}

pub async fn create_section(
    repo: &dyn SectionRepository,
    ctx: &TenantContext,
    cmd: CreateSectionCommand,
    allow_http_urls: bool,
) -> Result<SiteSection, AppError> {
    require_sections_publish(ctx)?;

    let title = cmd.title.trim().to_string();
    if title.is_empty() || title.len() > 255 {
        return Err(AppError::BadRequest(
            "title must be between 1 and 255 characters".to_string(),
        ));
    }

    let section_key = normalize_section_key(&cmd.section_key)?;
    let fields_schema = validate_fields_schema(&cmd.fields_schema)?;

    let is_structure_locked = match cmd.is_structure_locked {
        Some(true) => {
            if !is_platform_admin(ctx) {
                return Err(AppError::Forbidden(
                    "Only platform:admin can lock section structure".to_string(),
                ));
            }
            true
        }
        Some(false) | None => false,
    };

    let raw_content = cmd.content.unwrap_or_else(|| serde_json::json!({}));
    let content =
        validate_and_sanitize_content(&fields_schema, &raw_content, false, allow_http_urls)?;

    let description = cmd
        .description
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());

    repo.create(CreateSectionData {
        tenant_id: ctx.tenant_id,
        section_key,
        title,
        description,
        display_order: cmd.display_order.unwrap_or(0),
        fields_schema,
        content,
        is_structure_locked,
        updated_by: parse_actor_uuid(ctx),
    })
    .await
}

pub async fn list_sections(
    repo: &dyn SectionRepository,
    ctx: &TenantContext,
    status: Option<SectionStatus>,
) -> Result<Vec<SiteSection>, AppError> {
    require_sections_read(ctx)?;
    repo.list(ctx.tenant_id, status).await
}

pub async fn get_section(
    repo: &dyn SectionRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<SiteSection, AppError> {
    require_sections_read(ctx)?;
    repo.find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))
}

/// Fetches a section by `section_key`. Returns ONLY `PUBLISHED` sections (404 if `DRAFT`)
/// so public Astro sites never accidentally render unpublished drafts.
pub async fn get_section_by_key(
    repo: &dyn SectionRepository,
    ctx: &TenantContext,
    raw_key: &str,
) -> Result<SiteSection, AppError> {
    require_sections_read(ctx)?;
    let key = normalize_section_key(raw_key)?;
    let section = repo
        .find_by_key(ctx.tenant_id, &key)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Published section '{key}' not found")))?;

    if section.status != SectionStatus::Published {
        return Err(AppError::NotFound(format!(
            "Published section '{key}' not found"
        )));
    }

    Ok(section)
}

#[allow(clippy::too_many_arguments)]
pub async fn update_section(
    repo: &dyn SectionRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateSectionCommand,
    allow_http_urls: bool,
) -> Result<SiteSection, AppError> {
    require_sections_write(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))?;

    let can_publish = has_sections_publish(ctx);
    let platform_admin = is_platform_admin(ctx);

    let touches_admin_metadata = cmd.section_key.is_some()
        || cmd.title.is_some()
        || cmd.description.is_some()
        || cmd.display_order.is_some()
        || cmd.fields_schema.is_some()
        || cmd.is_structure_locked.is_some();

    // Staff (content:write without content:publish) can ONLY edit `content` of `DRAFT` sections.
    if !can_publish {
        if existing.status != SectionStatus::Draft {
            return Err(AppError::Forbidden(
                "Only content:publish / tenant:admin can edit published sections".to_string(),
            ));
        }
        if touches_admin_metadata {
            return Err(AppError::Forbidden(
                "Only content:publish / tenant:admin can modify section structure or metadata"
                    .to_string(),
            ));
        }
    }

    // Only platform:admin can toggle `is_structure_locked`.
    if let Some(new_lock) = cmd.is_structure_locked {
        if new_lock != existing.is_structure_locked && !platform_admin {
            return Err(AppError::Forbidden(
                "Only platform:admin can change is_structure_locked".to_string(),
            ));
        }
    }

    // When `is_structure_locked == true`, only platform:admin may alter `fields_schema` or `section_key`.
    if existing.is_structure_locked
        && !platform_admin
        && (cmd.fields_schema.is_some() || cmd.section_key.is_some())
    {
        return Err(AppError::Forbidden(
            "Section structure is locked; only platform:admin can modify section_key or fields_schema"
                .to_string(),
        ));
    }

    let section_key = match cmd.section_key {
        Some(raw) => Some(normalize_section_key(&raw)?),
        None => None,
    };

    let title = match cmd.title {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() || trimmed.len() > 255 {
                return Err(AppError::BadRequest(
                    "title must be between 1 and 255 characters".to_string(),
                ));
            }
            Some(trimmed)
        }
        None => None,
    };

    let description = cmd
        .description
        .map(|opt| opt.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()));

    let validated_schema = match cmd.fields_schema {
        Some(schema) => Some(validate_fields_schema(&schema)?),
        None => None,
    };

    let effective_schema = validated_schema
        .as_deref()
        .unwrap_or(&existing.fields_schema);
    let enforce_required = existing.status == SectionStatus::Published;

    let content = match cmd.content {
        Some(raw_content) => Some(validate_and_sanitize_content(
            effective_schema,
            &raw_content,
            enforce_required,
            allow_http_urls,
        )?),
        None => {
            // If schema changed on an existing section, re-sanitize existing content against new schema
            if validated_schema.is_some() {
                Some(validate_and_sanitize_content(
                    effective_schema,
                    &existing.content,
                    enforce_required,
                    allow_http_urls,
                )?)
            } else {
                None
            }
        }
    };

    let updated = repo
        .update(
            ctx.tenant_id,
            id,
            UpdateSectionData {
                section_key,
                title,
                description,
                display_order: cmd.display_order,
                fields_schema: validated_schema,
                content,
                is_structure_locked: cmd.is_structure_locked,
                updated_by: parse_actor_uuid(ctx),
            },
        )
        .await?;

    if updated.status == SectionStatus::Published {
        dispatch_section_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::SectionUpdated,
            updated.id,
            updated.section_key.clone(),
        );
    }

    Ok(updated)
}

pub async fn update_section_status(
    repo: &dyn SectionRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateSectionStatusCommand,
    allow_http_urls: bool,
) -> Result<SiteSection, AppError> {
    require_sections_publish(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))?;

    if existing.is_structure_locked && cmd.status == SectionStatus::Draft && !is_platform_admin(ctx)
    {
        return Err(AppError::Forbidden(
            "Section structure is locked; only platform:admin can unpublish this section"
                .to_string(),
        ));
    }

    if cmd.status == SectionStatus::Published {
        // Validate all required fields and sanitize content before publishing
        validate_and_sanitize_content(
            &existing.fields_schema,
            &existing.content,
            true,
            allow_http_urls,
        )?;
    }

    let published_at = match cmd.status {
        SectionStatus::Published => Some(existing.published_at.unwrap_or_else(Utc::now)),
        SectionStatus::Draft => existing.published_at,
    };

    let updated = repo
        .update_status(
            ctx.tenant_id,
            id,
            cmd.status,
            published_at,
            parse_actor_uuid(ctx),
        )
        .await?;

    match (existing.status, updated.status) {
        (SectionStatus::Draft, SectionStatus::Published) => {
            dispatch_section_webhooks_async(
                webhook_repo,
                webhook_scheduler,
                ctx.tenant_id,
                WebhookEvent::SectionPublished,
                updated.id,
                updated.section_key.clone(),
            );
        }
        (SectionStatus::Published, SectionStatus::Draft) => {
            dispatch_section_webhooks_async(
                webhook_repo,
                webhook_scheduler,
                ctx.tenant_id,
                WebhookEvent::SectionUnpublished,
                updated.id,
                updated.section_key.clone(),
            );
        }
        _ => {}
    }

    Ok(updated)
}

pub async fn delete_section(
    repo: &dyn SectionRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<(), AppError> {
    require_sections_publish(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))?;

    if existing.is_structure_locked && !is_platform_admin(ctx) {
        return Err(AppError::Forbidden(
            "Section structure is locked; only platform:admin can delete this section".to_string(),
        ));
    }

    repo.soft_delete(ctx.tenant_id, id).await?;

    if existing.status == SectionStatus::Published {
        dispatch_section_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            ctx.tenant_id,
            WebhookEvent::SectionUnpublished,
            existing.id,
            existing.section_key,
        );
    }

    Ok(())
}
