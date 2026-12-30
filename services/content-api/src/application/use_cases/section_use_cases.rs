use crate::application::rbac::{
    has_sections_publish, is_platform_admin, require_platform_admin_sections,
    require_sections_publish, require_sections_read, require_sections_write,
};
use crate::application::use_cases::webhook_use_cases::{
    dispatch_section_webhooks_async, dispatch_site_settings_webhooks_async,
};
use crate::domain::models::{
    ImportSectionsResult, SectionFieldDefinition, SectionImportMode, SectionStatus, SiteSection,
    SiteSectionBlueprint, SiteSectionBlueprintItem, SiteSettingsBlueprint, WebhookEvent,
    MAX_BLUEPRINT_SECTIONS, SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
};
use crate::domain::ports::{
    CreateSectionData, ImportSectionPreparedItem, SectionRepository, SiteSettingsRepository,
    UpdateSectionData, UpsertSiteSettingsData, WebhookRepository,
};
use crate::domain::section_services::{
    normalize_section_key, validate_and_sanitize_content, validate_fields_schema,
};
use crate::domain::site_settings_services::{
    merge_defaults_preserving_values, validate_settings_schema, validate_template_id,
};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::WebhookDelayScheduler;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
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

const fn default_include_content() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImportSectionsCommand {
    #[serde(alias = "schemaVersion")]
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default)]
    pub mode: SectionImportMode,
    #[serde(default = "default_include_content")]
    pub include_content: bool,
    #[serde(default)]
    pub overwrite_existing_content: bool,
    /// When `true`, suppresses automatic SSG Deploy Hook webhook dispatching for this import
    /// (used by the site orchestrator when it triggers a single deterministic build itself).
    #[serde(default)]
    pub skip_webhooks: bool,
    pub sections: Vec<SiteSectionBlueprintItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<SiteSettingsBlueprint>,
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

/// Exports all non-deleted `site_sections` of the active tenant as a portable JSON blueprint (`schema_version: 1`).
/// Also includes `settings` when the tenant has `site_settings` configured.
/// Restricted strictly to `platform:admin` + `site_sections` feature.
pub async fn export_sections(
    repo: &dyn SectionRepository,
    site_settings_repo: &dyn SiteSettingsRepository,
    ctx: &TenantContext,
    include_content: bool,
) -> Result<SiteSectionBlueprint, AppError> {
    require_platform_admin_sections(ctx)?;

    let sections = repo.list(ctx.tenant_id, None).await?;
    let items = sections
        .into_iter()
        .map(|s| SiteSectionBlueprintItem {
            section_key: s.section_key,
            title: s.title,
            description: s.description,
            display_order: s.display_order,
            fields_schema: s.fields_schema,
            content: if include_content {
                Some(s.content)
            } else {
                None
            },
            status: s.status,
            is_structure_locked: s.is_structure_locked,
        })
        .collect();

    let settings = site_settings_repo
        .find_by_tenant(ctx.tenant_id)
        .await?
        .map(|s| SiteSettingsBlueprint {
            template_id: s.template_id.unwrap_or_else(|| "default".to_string()),
            schema_version: Some(s.schema_version),
            schema: s.settings_schema,
            values: if include_content {
                Some(s.values)
            } else {
                None
            },
        });

    Ok(SiteSectionBlueprint {
        schema_version: SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
        template: settings.as_ref().map(|s| s.template_id.clone()),
        exported_at: Utc::now(),
        sections: items,
        settings,
    })
}

fn unprocessable(message: impl Into<String>) -> AppError {
    AppError::UnprocessableEntity {
        message: message.into(),
        errors: Vec::new(),
    }
}

/// Atomically imports a JSON blueprint (`schema_version: 1`) into the active tenant's `site_sections`.
/// Restricted strictly to `platform:admin` + `site_sections` feature.
/// Never deletes existing sections; in `SYNC_SCHEMA` preserves live client `content` unless
/// `overwrite_existing_content == true`.
#[allow(clippy::too_many_arguments)]
pub async fn import_sections(
    repo: &dyn SectionRepository,
    site_settings_repo: &dyn SiteSettingsRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    cmd: ImportSectionsCommand,
    allow_http_urls: bool,
) -> Result<ImportSectionsResult, AppError> {
    require_platform_admin_sections(ctx)?;

    if cmd.schema_version != SITE_SECTION_BLUEPRINT_SCHEMA_VERSION {
        return Err(unprocessable(format!(
            "Unsupported blueprint schema_version {}; expected {SITE_SECTION_BLUEPRINT_SCHEMA_VERSION}",
            cmd.schema_version
        )));
    }

    if cmd.sections.is_empty() {
        return Err(unprocessable("Blueprint must contain at least 1 section"));
    }

    if cmd.sections.len() > MAX_BLUEPRINT_SECTIONS {
        return Err(unprocessable(format!(
            "Blueprint cannot exceed {MAX_BLUEPRINT_SECTIONS} sections"
        )));
    }

    // Pre-validate optional blueprint `settings` before any DB writes so invalid schemas fail atomically.
    let prepared_settings = if let Some(bp_settings) = cmd.settings {
        let template_id = validate_template_id(&bp_settings.template_id)?;
        let schema_version = bp_settings.schema_version.unwrap_or(1);
        if schema_version < 1 {
            return Err(unprocessable("settings.schema_version must be >= 1"));
        }
        let validated_schema = validate_settings_schema(&bp_settings.schema, allow_http_urls)?;
        let existing_settings = site_settings_repo.find_by_tenant(ctx.tenant_id).await?;
        let seed_values = if cmd.include_content || cmd.overwrite_existing_content {
            bp_settings.values.as_ref()
        } else {
            None
        };
        let merged_values = merge_defaults_preserving_values(
            &validated_schema,
            existing_settings.as_ref().map(|e| &e.values),
            seed_values,
            cmd.overwrite_existing_content,
            allow_http_urls,
        )?;
        Some(UpsertSiteSettingsData {
            tenant_id: ctx.tenant_id,
            template_id,
            schema_version,
            settings_schema: validated_schema,
            values: merged_values,
            updated_by: parse_actor_uuid(ctx),
        })
    } else {
        None
    };

    let mut seen_keys = HashSet::with_capacity(cmd.sections.len());
    let mut prepared = Vec::with_capacity(cmd.sections.len());

    for (idx, item) in cmd.sections.into_iter().enumerate() {
        let section_key = normalize_section_key(&item.section_key)
            .map_err(|e| unprocessable(format!("sections[{idx}].section_key: {e}")))?;

        if !seen_keys.insert(section_key.clone()) {
            return Err(unprocessable(format!(
                "Duplicate section_key '{section_key}' inside blueprint"
            )));
        }

        let title = item.title.trim().to_string();
        if title.is_empty() || title.len() > 255 {
            return Err(unprocessable(format!(
                "sections[{idx}] ('{section_key}'): title must be between 1 and 255 characters"
            )));
        }

        let description = item
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());

        let fields_schema = validate_fields_schema(&item.fields_schema)
            .map_err(|e| unprocessable(format!("sections[{idx}] ('{section_key}'): {e}")))?;

        let has_required_fields = fields_schema.iter().any(|f| f.required);
        let (new_status, new_content) = if cmd.include_content {
            let raw_content = item
                .content
                .clone()
                .unwrap_or_else(|| serde_json::json!({}));
            let enforce_required = item.status == SectionStatus::Published;
            let clean = validate_and_sanitize_content(
                &fields_schema,
                &raw_content,
                enforce_required,
                allow_http_urls,
            )
            .map_err(|e| unprocessable(format!("sections[{idx}] ('{section_key}'): {e}")))?;
            (item.status, clean)
        } else {
            // Without initial content, avoid creating an empty PUBLISHED section when required fields exist.
            let safe_status = if item.status == SectionStatus::Published && has_required_fields {
                SectionStatus::Draft
            } else {
                item.status
            };
            (safe_status, serde_json::json!({}))
        };

        // Pre-validate overwrite content when explicitly requested so invalid URLs/richtext fail before DB writes.
        if cmd.overwrite_existing_content && cmd.mode == SectionImportMode::SyncSchema {
            let raw_overwrite = item
                .content
                .clone()
                .unwrap_or_else(|| serde_json::json!({}));
            validate_and_sanitize_content(&fields_schema, &raw_overwrite, false, allow_http_urls)
                .map_err(|e| unprocessable(format!("sections[{idx}] ('{section_key}'): {e}")))?;
        }

        prepared.push(ImportSectionPreparedItem {
            section_key,
            title,
            description,
            display_order: item.display_order,
            fields_schema,
            new_content,
            new_status,
            raw_overwrite_content: item.content,
            is_structure_locked: item.is_structure_locked,
        });
    }

    let outcome = repo
        .import_blueprint(
            ctx.tenant_id,
            cmd.mode,
            cmd.overwrite_existing_content,
            allow_http_urls,
            parse_actor_uuid(ctx),
            prepared,
        )
        .await?;

    let mut dispatched_webhook = false;
    if !cmd.skip_webhooks {
        if let Some((section_id, section_key)) = outcome.published_webhook_target {
            dispatch_section_webhooks_async(
                webhook_repo.clone(),
                webhook_scheduler.clone(),
                ctx.tenant_id,
                WebhookEvent::SectionUpdated,
                section_id,
                section_key,
            );
            dispatched_webhook = true;
        }
    }

    if let Some(settings_data) = prepared_settings {
        let template_id = settings_data.template_id.clone();
        site_settings_repo.upsert(settings_data).await?;
        if !cmd.skip_webhooks && !dispatched_webhook {
            dispatch_site_settings_webhooks_async(
                webhook_repo,
                webhook_scheduler,
                ctx.tenant_id,
                WebhookEvent::SectionUpdated,
                template_id,
            );
        }
    }

    Ok(outcome.result)
}
