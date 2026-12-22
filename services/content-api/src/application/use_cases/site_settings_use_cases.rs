use crate::application::rbac::{
    require_platform_admin_site_settings, require_sections_publish, require_sections_read,
};
use crate::application::use_cases::webhook_use_cases::dispatch_site_settings_webhooks_async;
use crate::domain::models::{SiteSettingFieldDefinition, SiteSettings, WebhookEvent};
use crate::domain::ports::{SiteSettingsRepository, UpsertSiteSettingsData, WebhookRepository};
use crate::domain::site_settings_services::{
    merge_defaults_preserving_values, validate_and_merge_values, validate_settings_schema,
    validate_template_id,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::WebhookDelayScheduler;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PutSiteSettingsSchemaCommand {
    pub template_id: String,
    #[serde(default)]
    pub schema_version: Option<i32>,
    #[serde(default)]
    pub settings_schema: Vec<SiteSettingFieldDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PatchSiteSettingsCommand {
    pub values: serde_json::Value,
}

/// Returns the active tenant's `site_settings`, or an empty default state if not yet configured.
pub async fn get_site_settings(
    repo: &dyn SiteSettingsRepository,
    ctx: &TenantContext,
) -> Result<SiteSettings, AppError> {
    require_sections_read(ctx)?;
    Ok(repo
        .find_by_tenant(ctx.tenant_id)
        .await?
        .unwrap_or_else(|| SiteSettings::empty(ctx.tenant_id)))
}

/// Defines or updates `template_id`, `schema_version`, and `settings_schema` for the active tenant.
/// Strictly restricted to `platform:admin` + `site_sections` feature.
/// Safely merges field defaults into `values` without overwriting existing tenant customizations.
pub async fn put_site_settings_schema(
    repo: &dyn SiteSettingsRepository,
    ctx: &TenantContext,
    cmd: PutSiteSettingsSchemaCommand,
    allow_http_urls: bool,
) -> Result<SiteSettings, AppError> {
    require_platform_admin_site_settings(ctx)?;

    let template_id = validate_template_id(&cmd.template_id)?;
    let schema_version = cmd.schema_version.unwrap_or(1);
    if schema_version < 1 {
        return Err(AppError::UnprocessableEntity {
            message: "schema_version must be >= 1".to_string(),
            errors: Vec::new(),
        });
    }

    let settings_schema = validate_settings_schema(&cmd.settings_schema, allow_http_urls)?;
    let existing = repo.find_by_tenant(ctx.tenant_id).await?;
    let merged_values = merge_defaults_preserving_values(
        &settings_schema,
        existing.as_ref().map(|e| &e.values),
        None,
        false,
        allow_http_urls,
    )?;

    repo.upsert(UpsertSiteSettingsData {
        tenant_id: ctx.tenant_id,
        template_id,
        schema_version,
        settings_schema,
        values: merged_values,
        updated_by: ctx.user_id,
    })
    .await
}

/// Partially updates `site_settings.values` validated strictly against `settings_schema`,
/// persists the merged values, and triggers SSG Deploy Hooks (`section.updated`).
/// Restricted to `tenant:admin`, `platform:admin`, or `content:sections:publish`.
pub async fn patch_site_settings(
    repo: &dyn SiteSettingsRepository,
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ctx: &TenantContext,
    cmd: PatchSiteSettingsCommand,
    allow_http_urls: bool,
) -> Result<SiteSettings, AppError> {
    require_sections_publish(ctx)?;

    let existing =
        repo.find_by_tenant(ctx.tenant_id)
            .await?
            .ok_or_else(|| AppError::UnprocessableEntity {
                message: "No site_settings schema is configured for this tenant".to_string(),
                errors: Vec::new(),
            })?;

    let merged_values = validate_and_merge_values(
        &existing.settings_schema,
        &existing.values,
        &cmd.values,
        allow_http_urls,
    )?;

    let updated = repo
        .update_values(ctx.tenant_id, merged_values, ctx.user_id)
        .await?;

    dispatch_site_settings_webhooks_async(
        webhook_repo,
        webhook_scheduler,
        ctx.tenant_id,
        WebhookEvent::SectionUpdated,
        updated
            .template_id
            .clone()
            .unwrap_or_else(|| "default".to_string()),
    );

    Ok(updated)
}
