use crate::application::rbac::{require_notifications_config_write, require_notifications_read};
use crate::domain::models::{EmailTemplate, NotificationScope};
use crate::domain::ports::EmailTemplateRepository;
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateEmailTemplateCommand {
    pub key: String,
    pub name: String,
    pub subject: String,
    pub html_body: String,
    #[serde(default)]
    pub text_body: Option<String>,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateEmailTemplateCommand {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub html_body: Option<String>,
    #[serde(default)]
    pub text_body: Option<String>,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

fn is_valid_template_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 100
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub async fn list_email_templates(
    ctx: &TenantContext,
    scope: NotificationScope,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<Vec<EmailTemplate>, AppError> {
    require_notifications_read(ctx)?;
    repo.list_by_scope(ctx.tenant_id, scope).await
}

pub async fn create_email_template(
    ctx: &TenantContext,
    scope: NotificationScope,
    cmd: CreateEmailTemplateCommand,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<EmailTemplate, AppError> {
    require_notifications_config_write(ctx)?;

    let key = cmd.key.trim().to_string();
    if !is_valid_template_key(&key) {
        return Err(AppError::validation(
            "Template key must be 1..100 characters matching [a-zA-Z0-9._-]".to_string(),
            [],
        ));
    }

    let name = cmd.name.trim().to_string();
    if name.is_empty() || name.len() > 160 {
        return Err(AppError::validation(
            "Template name must be 1..160 characters".to_string(),
            [],
        ));
    }

    let subject = cmd.subject.trim().to_string();
    if subject.is_empty() {
        return Err(AppError::validation(
            "Template subject cannot be empty".to_string(),
            [],
        ));
    }

    let html_body = cmd.html_body.trim().to_string();
    if html_body.is_empty() {
        return Err(AppError::validation(
            "Template html_body cannot be empty".to_string(),
            [],
        ));
    }

    let now = Utc::now();
    let template = EmailTemplate {
        id: Uuid::new_v4(),
        tenant_id: ctx.tenant_id,
        scope,
        key,
        name,
        subject,
        html_body,
        text_body: cmd
            .text_body
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        is_active: cmd.is_active.unwrap_or(true),
        metadata: cmd.metadata.unwrap_or_else(|| serde_json::json!({})),
        created_at: now,
        updated_at: now,
    };

    repo.create(&template).await
}

pub async fn update_email_template(
    ctx: &TenantContext,
    scope: NotificationScope,
    id: Uuid,
    cmd: UpdateEmailTemplateCommand,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<EmailTemplate, AppError> {
    require_notifications_config_write(ctx)?;

    let mut existing = repo
        .find_by_id(ctx.tenant_id, scope, id)
        .await?
        .ok_or_else(|| AppError::NotFound("Email template not found".to_string()))?;

    if let Some(name) = cmd.name {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() || trimmed.len() > 160 {
            return Err(AppError::validation(
                "Template name must be 1..160 characters".to_string(),
                [],
            ));
        }
        existing.name = trimmed;
    }

    if let Some(subject) = cmd.subject {
        let trimmed = subject.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "Template subject cannot be empty".to_string(),
                [],
            ));
        }
        existing.subject = trimmed;
    }

    if let Some(html_body) = cmd.html_body {
        let trimmed = html_body.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "Template html_body cannot be empty".to_string(),
                [],
            ));
        }
        existing.html_body = trimmed;
    }

    if let Some(text_body) = cmd.text_body {
        let trimmed = text_body.trim().to_string();
        existing.text_body = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }

    if let Some(is_active) = cmd.is_active {
        existing.is_active = is_active;
    }

    if let Some(metadata) = cmd.metadata {
        existing.metadata = metadata;
    }

    existing.updated_at = Utc::now();
    repo.update(&existing).await
}

pub async fn delete_email_template(
    ctx: &TenantContext,
    scope: NotificationScope,
    id: Uuid,
    repo: &Arc<dyn EmailTemplateRepository>,
) -> Result<(), AppError> {
    require_notifications_config_write(ctx)?;
    let deleted = repo.soft_delete(ctx.tenant_id, scope, id).await?;
    if !deleted {
        return Err(AppError::NotFound("Email template not found".to_string()));
    }
    Ok(())
}
