use crate::application::rbac::{require_notifications_config_write, require_notifications_read};
use crate::domain::models::{
    has_header_injection, EmailTemplate, NotificationScope, ResolvedEmailTemplate,
    TemplateEditorMode, TemplatePreviewResult,
};
use crate::domain::ports::EmailTemplateRepository;
use crate::domain::system_templates::{
    find_system_email_template, system_email_templates, SystemEmailTemplateDef,
    DEFAULT_EMAIL_CHANNEL,
};
use crate::domain::template_engine::{
    extract_template_variables, html_to_plain_text, render_template, sanitize_email_html,
};
use chrono::Utc;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertEmailTemplateCommand {
    /// Human-readable display name. Optional when overriding a system template (defaults to system name).
    #[serde(default)]
    pub name: Option<String>,
    /// Email subject (supports `{{variable}}` placeholders).
    pub subject: String,
    /// HTML body (sanitized with `ammonia` before persistence; supports `{{variable}}` placeholders).
    pub html_body: String,
    /// Optional plain-text body (auto-generated fallback used when omitted).
    #[serde(default)]
    pub text_body: Option<String>,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub editor_mode: Option<TemplateEditorMode>,
    /// Optional structured block tree for future visual block editor (`BLOCKS` mode).
    #[serde(default)]
    pub design_json: Option<Value>,
    #[serde(default)]
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PreviewEmailTemplateCommand {
    /// Optional template key to resolve (Tenant Override -> Platform Default).
    /// Any inline `subject` / `html_body` / `text_body` provided alongside overrides the stored draft for live preview.
    #[serde(default)]
    pub template_key: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub html_body: Option<String>,
    #[serde(default)]
    pub text_body: Option<String>,
    /// Sample variables to interpolate into `{{variable}}` placeholders.
    #[serde(default)]
    pub variables: Option<Value>,
}

/// Validates that `template_key` matches `[a-zA-Z0-9._-]` (1..=100 chars) and is not the reserved `"preview"` route segment.
pub fn validate_template_key(raw: &str) -> Result<String, AppError> {
    let key = raw.trim();
    let valid_chars = !key.is_empty()
        && key.len() <= 100
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    if !valid_chars {
        return Err(AppError::validation(
            "template_key must be 1..100 characters matching [a-zA-Z0-9._-]".to_string(),
            [ValidationErrorDetail::new(
                "template_key",
                "Formato inválido",
            )],
        ));
    }
    if key.eq_ignore_ascii_case("preview") {
        return Err(AppError::validation(
            "template_key 'preview' is reserved and cannot be used".to_string(),
            [ValidationErrorDetail::new(
                "template_key",
                "Clave reservada",
            )],
        ));
    }
    Ok(key.to_string())
}

fn to_resolved_system(
    def: &SystemEmailTemplateDef,
    override_row: Option<EmailTemplate>,
) -> ResolvedEmailTemplate {
    let required_variables = def
        .required_variables
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let optional_variables = def
        .optional_variables
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let sample_variables = def.sample_variables_json();

    if let Some(row) = override_row {
        ResolvedEmailTemplate {
            id: Some(row.id),
            key: row.key,
            channel: row.channel,
            name: row.name,
            description: Some(def.description.to_string()),
            subject: row.subject,
            html_body: row.html_body,
            text_body: row.text_body,
            is_system: true,
            is_customized: true,
            is_active: row.is_active,
            editor_mode: row.editor_mode,
            design_json: row.design_json,
            required_variables,
            optional_variables,
            sample_variables,
            metadata: row.metadata,
            created_at: Some(row.created_at),
            updated_at: Some(row.updated_at),
        }
    } else {
        ResolvedEmailTemplate {
            id: None,
            key: def.key.to_string(),
            channel: def.channel.to_string(),
            name: def.name.to_string(),
            description: Some(def.description.to_string()),
            subject: def.default_subject.to_string(),
            html_body: def.default_body_html.to_string(),
            text_body: Some(def.default_body_text.to_string()),
            is_system: true,
            is_customized: false,
            is_active: true,
            editor_mode: TemplateEditorMode::Simple,
            design_json: None,
            required_variables,
            optional_variables,
            sample_variables,
            metadata: serde_json::json!({}),
            created_at: None,
            updated_at: None,
        }
    }
}

fn to_resolved_custom(row: EmailTemplate) -> ResolvedEmailTemplate {
    ResolvedEmailTemplate {
        id: Some(row.id),
        key: row.key,
        channel: row.channel,
        name: row.name,
        description: None,
        subject: row.subject,
        html_body: row.html_body,
        text_body: row.text_body,
        is_system: false,
        is_customized: true,
        is_active: row.is_active,
        editor_mode: row.editor_mode,
        design_json: row.design_json,
        required_variables: Vec::new(),
        optional_variables: Vec::new(),
        sample_variables: serde_json::json!({}),
        metadata: row.metadata,
        created_at: Some(row.created_at),
        updated_at: Some(row.updated_at),
    }
}

/// Lists all resolved email templates for the tenant:
/// 1. Every reserved system template (`Tenant Override -> Platform Default`, with `is_customized` flag).
/// 2. All custom tenant-created templates (`is_system = false`).
pub async fn list_email_templates(
    ctx: &TenantContext,
    scope: NotificationScope,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<Vec<ResolvedEmailTemplate>, AppError> {
    require_notifications_read(ctx)?;

    let stored = repo.list_by_scope(ctx.tenant_id, scope).await?;
    let mut stored_by_key: HashMap<String, EmailTemplate> = HashMap::new();
    let mut custom_rows: Vec<EmailTemplate> = Vec::new();

    let system_keys: HashSet<&'static str> =
        system_email_templates().iter().map(|def| def.key).collect();

    for row in stored {
        if row.channel != DEFAULT_EMAIL_CHANNEL {
            continue;
        }
        if system_keys.contains(row.key.as_str()) {
            stored_by_key.insert(row.key.clone(), row);
        } else {
            custom_rows.push(row);
        }
    }

    let mut result = Vec::with_capacity(system_email_templates().len() + custom_rows.len());
    for def in system_email_templates() {
        let override_row = stored_by_key.remove(def.key);
        result.push(to_resolved_system(def, override_row));
    }
    for row in custom_rows {
        result.push(to_resolved_custom(row));
    }

    Ok(result)
}

/// Creates or updates a tenant override (for system templates) or a custom template by `template_key`.
///
/// Security & AppSec invariants:
/// - Sanitizes `html_body` with `ammonia` FIRST (preserving valid `href="{{var}}"` placeholders).
/// - Validates all `required_variables` AFTER sanitization so stripped XSS cannot satisfy requirements.
pub async fn upsert_email_template_by_key(
    ctx: &TenantContext,
    scope: NotificationScope,
    raw_key: &str,
    cmd: UpsertEmailTemplateCommand,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<ResolvedEmailTemplate, AppError> {
    require_notifications_config_write(ctx)?;

    let key = validate_template_key(raw_key)?;
    let system_def = find_system_email_template(&key);

    let name = match cmd.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => {
            if n.len() > 160 {
                return Err(AppError::validation(
                    "El nombre de la plantilla no puede superar 160 caracteres".to_string(),
                    [ValidationErrorDetail::new("name", "Máximo 160 caracteres")],
                ));
            }
            n.to_string()
        }
        None => {
            if let Some(def) = system_def {
                def.name.to_string()
            } else {
                return Err(AppError::validation(
                    "El nombre de la plantilla es obligatorio".to_string(),
                    [ValidationErrorDetail::new("name", "Campo obligatorio")],
                ));
            }
        }
    };

    let subject = cmd.subject.trim().to_string();
    if subject.is_empty() || subject.len() > 300 {
        return Err(AppError::validation(
            "El asunto debe tener entre 1 y 300 caracteres".to_string(),
            [ValidationErrorDetail::new(
                "subject",
                "Entre 1 y 300 caracteres",
            )],
        ));
    }
    if has_header_injection(&subject) {
        return Err(AppError::validation(
            "El asunto no puede contener saltos de línea ni caracteres de control".to_string(),
            [ValidationErrorDetail::new(
                "subject",
                "Caracteres de control no permitidos",
            )],
        ));
    }

    // 1. Sanitize HTML BEFORE validating required variables
    let sanitized_html = sanitize_email_html(&cmd.html_body).trim().to_string();
    if sanitized_html.is_empty() {
        return Err(AppError::validation(
            "El cuerpo HTML no puede quedar vacío tras la sanitización".to_string(),
            [ValidationErrorDetail::new(
                "html_body",
                "Contenido HTML requerido",
            )],
        ));
    }

    // 2. Enforce required_variables on system templates AFTER sanitization
    if let Some(def) = system_def {
        let mut present = extract_template_variables(&subject);
        present.extend(extract_template_variables(&sanitized_html));

        let missing: Vec<&str> = def
            .required_variables
            .iter()
            .copied()
            .filter(|req| !present.contains(*req))
            .collect();

        if !missing.is_empty() {
            let missing_formatted: Vec<String> =
                missing.iter().map(|v| format!("{{{{{v}}}}}")).collect();
            return Err(AppError::validation(
                format!(
                    "Faltan variables obligatorias en la plantilla '{}': {}",
                    def.key,
                    missing_formatted.join(", ")
                ),
                [
                    ValidationErrorDetail::new("missing_variables", missing.join(", "))
                        .with_code("missing_required_variables"),
                ],
            ));
        }
    }

    let text_body = cmd
        .text_body
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let now = Utc::now();
    let template = EmailTemplate {
        id: Uuid::new_v4(),
        tenant_id: ctx.tenant_id,
        scope,
        channel: DEFAULT_EMAIL_CHANNEL.to_string(),
        key,
        name,
        subject,
        html_body: sanitized_html,
        text_body,
        is_active: cmd.is_active.unwrap_or(true),
        editor_mode: cmd.editor_mode.unwrap_or_default(),
        design_json: cmd.design_json,
        metadata: cmd.metadata.unwrap_or_else(|| serde_json::json!({})),
        created_at: now,
        updated_at: now,
    };

    let saved = repo.upsert_by_key(&template).await?;
    Ok(match system_def {
        Some(def) => to_resolved_system(def, Some(saved)),
        None => to_resolved_custom(saved),
    })
}

/// Restores a system template to its platform default (soft-deletes tenant override, idempotent)
/// or soft-deletes a custom tenant template (`404` if not found).
pub async fn delete_email_template_by_key(
    ctx: &TenantContext,
    scope: NotificationScope,
    raw_key: &str,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<(), AppError> {
    require_notifications_config_write(ctx)?;
    let key = validate_template_key(raw_key)?;

    let deleted = repo
        .soft_delete_by_key(ctx.tenant_id, scope, DEFAULT_EMAIL_CHANNEL, &key)
        .await?;

    if !deleted && find_system_email_template(&key).is_none() {
        return Err(AppError::NotFound(format!(
            "Email template '{key}' not found"
        )));
    }
    Ok(())
}

/// Merges sample variables with caller-provided variables (caller wins).
fn merge_preview_variables(base: Value, override_vars: Option<Value>) -> Value {
    let mut map = match base {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    if let Some(Value::Object(extra)) = override_vars {
        for (k, v) in extra {
            map.insert(k, v);
        }
    }
    Value::Object(map)
}

/// Renders a sanitized live preview of a template without sending any email or mutating DB.
pub async fn preview_email_template(
    ctx: &TenantContext,
    scope: NotificationScope,
    cmd: PreviewEmailTemplateCommand,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<TemplatePreviewResult, AppError> {
    require_notifications_read(ctx)?;

    let (base_subject, base_html, base_text, sample_defaults) =
        if let Some(ref raw_key) = cmd.template_key {
            let key = validate_template_key(raw_key)?;
            let sys_def = find_system_email_template(&key);
            let stored = repo
                .find_by_key(ctx.tenant_id, scope, DEFAULT_EMAIL_CHANNEL, &key)
                .await?;

            let defaults = sys_def
                .map(SystemEmailTemplateDef::sample_variables_json)
                .unwrap_or_else(|| serde_json::json!({}));

            match (stored, sys_def) {
                (Some(row), _) => (
                    Some(row.subject),
                    Some(row.html_body),
                    row.text_body,
                    defaults,
                ),
                (None, Some(def)) => (
                    Some(def.default_subject.to_string()),
                    Some(def.default_body_html.to_string()),
                    Some(def.default_body_text.to_string()),
                    defaults,
                ),
                (None, None) => {
                    if cmd.subject.is_none() || cmd.html_body.is_none() {
                        return Err(AppError::NotFound(format!(
                            "Email template '{key}' not found"
                        )));
                    }
                    (None, None, None, defaults)
                }
            }
        } else {
            (None, None, None, serde_json::json!({}))
        };

    let raw_subject = cmd
        .subject
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(base_subject)
        .ok_or_else(|| {
            AppError::validation(
                "subject or template_key is required for preview".to_string(),
                [],
            )
        })?;

    let raw_html = cmd
        .html_body
        .filter(|s| !s.trim().is_empty())
        .or(base_html)
        .ok_or_else(|| {
            AppError::validation(
                "html_body or template_key is required for preview".to_string(),
                [],
            )
        })?;

    let raw_text = cmd
        .text_body
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(base_text);

    let vars = merge_preview_variables(sample_defaults, cmd.variables);
    let sanitized_html = sanitize_email_html(&raw_html);

    let rendered_subject = render_template(&raw_subject, &vars, false);
    let rendered_html = render_template(&sanitized_html, &vars, true);
    let rendered_text = match raw_text {
        Some(t) => render_template(&t, &vars, false),
        None => html_to_plain_text(&rendered_html),
    };

    Ok(TemplatePreviewResult {
        subject: rendered_subject,
        body_html: rendered_html,
        body_text: rendered_text,
    })
}
