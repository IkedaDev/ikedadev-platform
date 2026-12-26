use crate::application::rbac::{
    require_notifications_config_write, require_notifications_send, require_platform_admin,
};
use crate::application::use_cases::provider_config_use_cases::{
    resolve_active_provider, PlatformEnvEmailFallback,
};
use crate::domain::models::{
    has_header_injection, is_valid_email, DeliveryStatus, EmailDelivery, NotificationChannel,
    NotificationScope, OutboundEmailMessage,
};
use crate::domain::ports::{
    EmailDeliveryRepository, EmailProviderConfigRepository, EmailProviderRegistry,
    EmailTemplateRepository, IdempotencyRepository, SecretCipher,
};
use crate::domain::system_templates::{find_system_email_template, DEFAULT_EMAIL_CHANNEL};
use crate::domain::template_engine::{html_to_plain_text, render_template};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

const MAX_RECIPIENTS_PER_LIST: usize = 50;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SendEmailCommand {
    /// Primary recipients (1..50 valid email addresses).
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    #[serde(default)]
    pub reply_to: Option<String>,

    /// Direct subject (required if `template_key` is omitted).
    #[serde(default)]
    pub subject: Option<String>,
    /// Direct HTML body (at least `html` or `text` required when `template_key` is omitted).
    #[serde(default)]
    pub html: Option<String>,
    /// Direct plain-text body.
    #[serde(default)]
    pub text: Option<String>,

    /// Optional reusable template key stored in `email_templates`.
    #[serde(default)]
    pub template_key: Option<String>,
    /// Variables interpolated into `{{key}}` placeholders when `template_key` is used.
    #[serde(default)]
    pub variables: Option<serde_json::Value>,

    /// Optional target tenant UUID when `scope = PLATFORM` (for audit/filtering).
    #[serde(default)]
    pub target_tenant_id: Option<Uuid>,

    /// Optional idempotency key (can also be provided via `Idempotency-Key` HTTP header).
    #[serde(default)]
    pub idempotency_key: Option<String>,

    /// Arbitrary domain-agnostic metadata stored as JSONB.
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SendTestEmailCommand {
    pub to: String,
}

pub struct SendEmailDeps<'a> {
    pub config_repo: &'a Arc<dyn EmailProviderConfigRepository>,
    pub template_repo: &'a Arc<dyn EmailTemplateRepository>,
    pub delivery_repo: &'a Arc<dyn EmailDeliveryRepository>,
    pub idempotency_repo: &'a Arc<dyn IdempotencyRepository>,
    pub providers: &'a EmailProviderRegistry,
    pub cipher: &'a Arc<dyn SecretCipher>,
    pub platform_fallback: Option<&'a PlatformEnvEmailFallback>,
}

fn validate_recipient_list(field: &str, emails: &[String]) -> Result<Vec<String>, AppError> {
    if emails.len() > MAX_RECIPIENTS_PER_LIST {
        return Err(AppError::validation(
            format!("{field} cannot exceed {MAX_RECIPIENTS_PER_LIST} recipients"),
            [],
        ));
    }
    let mut normalized = Vec::with_capacity(emails.len());
    for raw in emails {
        let trimmed = raw.trim().to_string();
        if !is_valid_email(&trimmed) {
            return Err(AppError::validation(
                format!("Invalid email address in {field}: '{raw}'"),
                [],
            ));
        }
        normalized.push(trimmed);
    }
    Ok(normalized)
}

pub async fn send_email(
    ctx: &TenantContext,
    scope: NotificationScope,
    cmd: SendEmailCommand,
    header_idempotency_key: Option<String>,
    deps: SendEmailDeps<'_>,
) -> Result<EmailDelivery, AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_send(ctx)?,
    }

    let to = validate_recipient_list("to", &cmd.to)?;
    if to.is_empty() {
        return Err(AppError::validation(
            "At least one recipient is required in 'to'".to_string(),
            [],
        ));
    }
    let cc = validate_recipient_list("cc", &cmd.cc)?;
    let bcc = validate_recipient_list("bcc", &cmd.bcc)?;

    let reply_to = cmd
        .reply_to
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref rt) = reply_to {
        if !is_valid_email(rt) {
            return Err(AppError::validation(
                "reply_to must be a valid email address".to_string(),
                [],
            ));
        }
    }

    let idempotency_key = header_idempotency_key
        .or(cmd.idempotency_key)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref key) = idempotency_key {
        if key.len() > 255 {
            return Err(AppError::validation(
                "Idempotency-Key cannot exceed 255 characters".to_string(),
                [],
            ));
        }
        if let Some(existing_delivery_id) = deps
            .idempotency_repo
            .find_delivery_id(ctx.tenant_id, key)
            .await?
        {
            if let Some(existing) = deps
                .delivery_repo
                .find_by_id(ctx.tenant_id, scope, existing_delivery_id)
                .await?
            {
                return Ok(existing);
            }
        }
    }

    let template_key = cmd
        .template_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (subject, html_body, text_body) = if let Some(ref tpl_key) = template_key {
        let vars = cmd.variables.unwrap_or_else(|| serde_json::json!({}));

        // Two-level resolution: Tenant Override -> Platform Default
        if let Some(tpl) = deps
            .template_repo
            .find_by_key(ctx.tenant_id, scope, DEFAULT_EMAIL_CHANNEL, tpl_key)
            .await?
        {
            if !tpl.is_active {
                return Err(AppError::BadRequest(format!(
                    "Email template '{tpl_key}' is disabled"
                )));
            }
            let rendered_subject = render_template(&tpl.subject, &vars, false);
            let rendered_html = render_template(&tpl.html_body, &vars, true);
            let rendered_text = tpl
                .text_body
                .as_deref()
                .map(|t| render_template(t, &vars, false))
                .or_else(|| Some(html_to_plain_text(&rendered_html)));
            (rendered_subject, Some(rendered_html), rendered_text)
        } else if let Some(sys_def) = find_system_email_template(tpl_key) {
            let rendered_subject = render_template(sys_def.default_subject, &vars, false);
            let rendered_html = render_template(sys_def.default_body_html, &vars, true);
            let rendered_text = Some(render_template(sys_def.default_body_text, &vars, false));
            (rendered_subject, Some(rendered_html), rendered_text)
        } else {
            return Err(AppError::NotFound(format!(
                "Email template '{tpl_key}' not found"
            )));
        }
    } else {
        let subj = cmd
            .subject
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::validation(
                    "subject is required when template_key is not provided".to_string(),
                    [],
                )
            })?;
        let html = cmd.html.filter(|s| !s.trim().is_empty());
        let text = cmd.text.filter(|s| !s.trim().is_empty());
        if html.is_none() && text.is_none() {
            return Err(AppError::validation(
                "At least one of 'html' or 'text' body is required".to_string(),
                [],
            ));
        }
        (subj, html, text)
    };

    if has_header_injection(&subject) {
        return Err(AppError::validation(
            "subject cannot contain CR, LF, or NUL control characters".to_string(),
            [],
        ));
    }

    let resolved = resolve_active_provider(
        ctx.tenant_id,
        scope,
        deps.config_repo,
        deps.cipher,
        deps.platform_fallback,
    )
    .await?;

    let adapter = deps.providers.get(resolved.provider).ok_or_else(|| {
        AppError::InternalServerError(format!(
            "No email transport adapter registered for provider '{}'",
            resolved.provider.as_str()
        ))
    })?;

    let effective_reply_to = reply_to.or_else(|| resolved.reply_to.clone());
    let target_tenant_id = match scope {
        NotificationScope::Platform => cmd.target_tenant_id,
        NotificationScope::Tenant => None,
    };

    let pending_delivery = EmailDelivery {
        id: Uuid::new_v4(),
        tenant_id: ctx.tenant_id,
        scope,
        channel: NotificationChannel::Email,
        target_tenant_id,
        provider: resolved.provider,
        from_email: resolved.from_email.clone(),
        to_emails: to.clone(),
        cc_emails: cc.clone(),
        bcc_emails: bcc.clone(),
        reply_to: effective_reply_to.clone(),
        subject: subject.clone(),
        template_key,
        status: DeliveryStatus::Pending,
        provider_message_id: None,
        error_message: None,
        idempotency_key: idempotency_key.clone(),
        metadata: cmd.metadata.unwrap_or_else(|| serde_json::json!({})),
        created_at: Utc::now(),
        sent_at: None,
    };

    let created = deps.delivery_repo.create(&pending_delivery).await?;

    // Atomically reserve idempotency key BEFORE calling the external email provider to prevent TOCTOU double-sends
    if let Some(ref key) = idempotency_key {
        let reserved = deps
            .idempotency_repo
            .try_reserve(ctx.tenant_id, key, created.id)
            .await?;
        if !reserved {
            let _ = deps
                .delivery_repo
                .update_result(
                    ctx.tenant_id,
                    created.id,
                    DeliveryStatus::Failed,
                    None,
                    Some("Duplicate concurrent request with same Idempotency-Key".to_string()),
                    None,
                )
                .await;
            if let Some(winning_id) = deps
                .idempotency_repo
                .find_delivery_id(ctx.tenant_id, key)
                .await?
            {
                if let Some(existing) = deps
                    .delivery_repo
                    .find_by_id(ctx.tenant_id, scope, winning_id)
                    .await?
                {
                    return Ok(existing);
                }
            }
            return Err(AppError::Conflict(
                "A concurrent request with the same Idempotency-Key is already being processed"
                    .to_string(),
            ));
        }
    }

    let outbound = OutboundEmailMessage {
        from_email: resolved.from_email.clone(),
        from_name: resolved.from_name.clone(),
        to,
        cc,
        bcc,
        reply_to: effective_reply_to,
        subject,
        html_body,
        text_body,
        idempotency_key: idempotency_key.clone(),
    };

    match adapter.send(&resolved, &outbound).await {
        Ok(res) => {
            let updated = deps
                .delivery_repo
                .update_result(
                    ctx.tenant_id,
                    created.id,
                    DeliveryStatus::Sent,
                    res.provider_message_id,
                    None,
                    Some(Utc::now()),
                )
                .await?;
            Ok(updated)
        }
        Err(err) => {
            if let Some(ref key) = idempotency_key {
                let _ = deps
                    .idempotency_repo
                    .release(ctx.tenant_id, key, created.id)
                    .await;
            }
            let err_msg = err.to_string();
            let _ = deps
                .delivery_repo
                .update_result(
                    ctx.tenant_id,
                    created.id,
                    DeliveryStatus::Failed,
                    None,
                    Some(err_msg),
                    None,
                )
                .await;
            Err(err)
        }
    }
}

pub async fn send_test_email(
    ctx: &TenantContext,
    scope: NotificationScope,
    cmd: SendTestEmailCommand,
    deps: SendEmailDeps<'_>,
) -> Result<EmailDelivery, AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_config_write(ctx)?,
    }

    let to = cmd.to.trim().to_string();
    if !is_valid_email(&to) {
        return Err(AppError::validation(
            "to must be a valid email address".to_string(),
            [],
        ));
    }

    let scope_label = match scope {
        NotificationScope::Platform => "Plataforma",
        NotificationScope::Tenant => "Negocio",
    };

    let send_cmd = SendEmailCommand {
        to: vec![to],
        cc: Vec::new(),
        bcc: Vec::new(),
        reply_to: None,
        subject: Some(format!(
            "[Prueba] Configuración de correo ({scope_label}) verificada"
        )),
        html: Some(format!(
            "<div style=\"font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a\">\
             <h2 style=\"margin:0 0 12px\">Correo de prueba enviado correctamente</h2>\
             <p style=\"margin:0 0 12px;line-height:1.5\">Esta es una verificación automática de tu proveedor de correo ({scope_label}). Si recibes este mensaje, las credenciales y el remitente están operativos.</p>\
             <p style=\"margin:0;font-size:12px;color:#64748b\">Enviado desde el módulo de notificaciones.</p>\
             </div>"
        )),
        text: Some(format!(
            "Correo de prueba enviado correctamente ({scope_label}). Si recibes este mensaje, tu proveedor de correo está operativo."
        )),
        template_key: None,
        variables: None,
        target_tenant_id: None,
        idempotency_key: None,
        metadata: Some(serde_json::json!({ "kind": "test_email", "scope": scope.as_str() })),
    };

    send_email(ctx, scope, send_cmd, None, deps).await
}
