use crate::application::rbac::{
    require_notifications_config_write, require_notifications_read, require_platform_admin,
};
use crate::domain::models::{
    build_credentials_hint, has_header_injection, is_valid_email, EmailProviderConfig,
    EmailProviderConfigPublicView, EmailProviderPublicSettings, EmailProviderSecrets,
    EmailProviderType, NotificationChannel, NotificationScope, ResolvedEmailProvider, SmtpTlsMode,
};
use crate::domain::ports::{EmailProviderConfigRepository, SecretCipher};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Optional environment-level email provider fallback for `NotificationScope::Platform`.
#[derive(Debug, Clone)]
pub struct PlatformEnvEmailFallback {
    pub provider: EmailProviderType,
    pub from_email: String,
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub config_public: EmailProviderPublicSettings,
    pub secrets: EmailProviderSecrets,
    pub credentials_hint: Option<String>,
}

impl PlatformEnvEmailFallback {
    #[must_use]
    pub fn to_resolved(&self) -> ResolvedEmailProvider {
        ResolvedEmailProvider {
            provider: self.provider,
            from_email: self.from_email.clone(),
            from_name: self.from_name.clone(),
            reply_to: self.reply_to.clone(),
            config_public: self.config_public.clone(),
            secrets: self.secrets.clone(),
        }
    }

    #[must_use]
    pub fn to_public_view(&self, tenant_id: Uuid) -> EmailProviderConfigPublicView {
        let now = Utc::now();
        EmailProviderConfigPublicView {
            id: Uuid::nil(),
            tenant_id,
            scope: NotificationScope::Platform,
            channel: NotificationChannel::Email,
            provider: self.provider,
            from_email: self.from_email.clone(),
            from_name: self.from_name.clone(),
            reply_to: self.reply_to.clone(),
            config_public: self.config_public.clone(),
            has_credentials: self.secrets.api_key.is_some()
                || self.secrets.server_token.is_some()
                || self.secrets.smtp_password.is_some(),
            credentials_hint: self.credentials_hint.clone(),
            is_active: true,
            source: "environment".to_string(),
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertEmailProviderConfigCommand {
    pub provider: EmailProviderType,
    pub from_email: String,
    #[serde(default)]
    pub from_name: Option<String>,
    #[serde(default)]
    pub reply_to: Option<String>,
    #[serde(default)]
    pub is_active: Option<bool>,

    // Provider-specific non-sensitive fields
    #[serde(default)]
    pub smtp_host: Option<String>,
    #[serde(default)]
    pub smtp_port: Option<u16>,
    #[serde(default)]
    pub smtp_tls_mode: Option<SmtpTlsMode>,
    #[serde(default)]
    pub smtp_username: Option<String>,
    #[serde(default)]
    pub postmark_message_stream: Option<String>,
    #[serde(default)]
    pub api_base_url: Option<String>,

    // Provider-specific sensitive fields (write-only, encrypted at rest, never echoed back)
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub server_token: Option<String>,
    #[serde(default)]
    pub smtp_password: Option<String>,
}

fn clean_opt(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub async fn get_email_provider_config(
    ctx: &TenantContext,
    scope: NotificationScope,
    repo: &Arc<dyn EmailProviderConfigRepository>,
    platform_fallback: Option<&PlatformEnvEmailFallback>,
) -> Result<Option<EmailProviderConfigPublicView>, AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_read(ctx)?,
    }

    if let Some(cfg) = repo.find_by_scope(ctx.tenant_id, scope).await? {
        return Ok(Some(cfg.to_public_view()));
    }

    if scope == NotificationScope::Platform {
        if let Some(env_cfg) = platform_fallback {
            return Ok(Some(env_cfg.to_public_view(ctx.tenant_id)));
        }
    }

    Ok(None)
}

pub async fn upsert_email_provider_config(
    ctx: &TenantContext,
    scope: NotificationScope,
    cmd: UpsertEmailProviderConfigCommand,
    allow_insecure_smtp: bool,
    repo: &Arc<dyn EmailProviderConfigRepository>,
    cipher: &Arc<dyn SecretCipher>,
) -> Result<EmailProviderConfigPublicView, AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_config_write(ctx)?,
    }

    let from_email = cmd.from_email.trim().to_string();
    if !is_valid_email(&from_email) {
        return Err(AppError::validation(
            "from_email must be a valid email address".to_string(),
            [],
        ));
    }

    let reply_to = clean_opt(cmd.reply_to);
    if let Some(ref rt) = reply_to {
        if !is_valid_email(rt) {
            return Err(AppError::validation(
                "reply_to must be a valid email address".to_string(),
                [],
            ));
        }
    }

    let from_name = clean_opt(cmd.from_name);
    if let Some(ref name) = from_name {
        if name.len() > 120 {
            return Err(AppError::validation(
                "from_name cannot exceed 120 characters".to_string(),
                [],
            ));
        }
        if has_header_injection(name) {
            return Err(AppError::validation(
                "from_name cannot contain CR, LF, or NUL control characters".to_string(),
                [],
            ));
        }
    }

    // Anti-SSRF: tenants must never override upstream provider API base URLs
    if clean_opt(cmd.api_base_url).is_some() {
        return Err(AppError::validation(
            "api_base_url cannot be configured per tenant; it is controlled by server environment"
                .to_string(),
            [],
        ));
    }

    let existing = repo.find_by_scope(ctx.tenant_id, scope).await?;
    let same_provider = existing
        .as_ref()
        .is_some_and(|e| e.provider == cmd.provider);

    let config_public = match cmd.provider {
        EmailProviderType::Resend => EmailProviderPublicSettings::default(),
        EmailProviderType::Postmark => EmailProviderPublicSettings {
            postmark_message_stream: clean_opt(cmd.postmark_message_stream)
                .or_else(|| Some("outbound".to_string())),
            ..Default::default()
        },
        EmailProviderType::Smtp => {
            let smtp_host = clean_opt(cmd.smtp_host).ok_or_else(|| {
                AppError::validation("smtp_host is required for SMTP provider", [])
            })?;
            if has_header_injection(&smtp_host) {
                return Err(AppError::validation(
                    "smtp_host contains invalid control characters".to_string(),
                    [],
                ));
            }
            let smtp_tls_mode = cmd.smtp_tls_mode.unwrap_or(SmtpTlsMode::Starttls);
            if smtp_tls_mode == SmtpTlsMode::None && !allow_insecure_smtp {
                return Err(AppError::validation(
                    "Unencrypted SMTP (tls_mode=NONE) is not allowed; use STARTTLS or TLS",
                    [],
                ));
            }
            let smtp_port = cmd.smtp_port.unwrap_or(match smtp_tls_mode {
                SmtpTlsMode::Starttls => 587,
                SmtpTlsMode::Tls => 465,
                SmtpTlsMode::None => 1025,
            });
            if !allow_insecure_smtp {
                ikeda_core::webhooks::validate_host_dns_not_blocked(&smtp_host, smtp_port).await?;
            }
            EmailProviderPublicSettings {
                smtp_host: Some(smtp_host),
                smtp_port: Some(smtp_port),
                smtp_tls_mode: Some(smtp_tls_mode),
                smtp_username: clean_opt(cmd.smtp_username),
                ..Default::default()
            }
        }
    };

    let new_api_key = clean_opt(cmd.api_key);
    let new_server_token = clean_opt(cmd.server_token);
    let new_smtp_password = clean_opt(cmd.smtp_password);

    let new_secret_provided =
        new_api_key.is_some() || new_server_token.is_some() || new_smtp_password.is_some();

    let (credentials_encrypted, credentials_hint) = if new_secret_provided {
        let secrets = match cmd.provider {
            EmailProviderType::Resend => {
                let key = new_api_key
                    .ok_or_else(|| AppError::validation("api_key is required for Resend", []))?;
                let hint = build_credentials_hint(EmailProviderType::Resend, &key);
                (
                    EmailProviderSecrets {
                        api_key: Some(key),
                        ..Default::default()
                    },
                    Some(hint),
                )
            }
            EmailProviderType::Postmark => {
                let token = new_server_token.or(new_api_key).ok_or_else(|| {
                    AppError::validation("server_token is required for Postmark".to_string(), [])
                })?;
                let hint = build_credentials_hint(EmailProviderType::Postmark, &token);
                (
                    EmailProviderSecrets {
                        server_token: Some(token),
                        ..Default::default()
                    },
                    Some(hint),
                )
            }
            EmailProviderType::Smtp => {
                let pwd = new_smtp_password.ok_or_else(|| {
                    AppError::validation(
                        "smtp_password is required when updating SMTP credentials".to_string(),
                        [],
                    )
                })?;
                let hint = build_credentials_hint(EmailProviderType::Smtp, &pwd);
                (
                    EmailProviderSecrets {
                        smtp_password: Some(pwd),
                        ..Default::default()
                    },
                    Some(hint),
                )
            }
        };

        let json_secret = serde_json::to_string(&secrets.0).map_err(|e| {
            AppError::InternalServerError(format!("Failed to serialize credentials: {e}"))
        })?;
        let encrypted = cipher.encrypt(&json_secret)?;
        (Some(encrypted), secrets.1)
    } else if same_provider {
        // Keep existing encrypted credentials when editing non-secret fields
        let prev = existing.as_ref();
        (
            prev.and_then(|p| p.credentials_encrypted.clone()),
            prev.and_then(|p| p.credentials_hint.clone()),
        )
    } else {
        // New provider without credentials: only valid for unauthenticated SMTP (e.g. local relay)
        match cmd.provider {
            EmailProviderType::Resend => {
                return Err(AppError::validation(
                    "api_key is required when configuring Resend".to_string(),
                    [],
                ));
            }
            EmailProviderType::Postmark => {
                return Err(AppError::validation(
                    "server_token is required when configuring Postmark".to_string(),
                    [],
                ));
            }
            EmailProviderType::Smtp => (None, None),
        }
    };

    let now = Utc::now();
    let entity = EmailProviderConfig {
        id: existing.as_ref().map_or_else(Uuid::new_v4, |e| e.id),
        tenant_id: ctx.tenant_id,
        scope,
        channel: NotificationChannel::Email,
        provider: cmd.provider,
        from_email,
        from_name,
        reply_to,
        config_public,
        credentials_encrypted,
        credentials_hint,
        is_active: cmd.is_active.unwrap_or(true),
        created_at: existing.as_ref().map_or(now, |e| e.created_at),
        updated_at: now,
    };

    let saved = repo.upsert(&entity).await?;
    Ok(saved.to_public_view())
}

pub async fn delete_email_provider_config(
    ctx: &TenantContext,
    scope: NotificationScope,
    repo: &Arc<dyn EmailProviderConfigRepository>,
) -> Result<(), AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_config_write(ctx)?,
    }

    let deleted = repo.delete_by_scope(ctx.tenant_id, scope).await?;
    if !deleted {
        return Err(AppError::NotFound(
            "Email provider configuration not found".to_string(),
        ));
    }
    Ok(())
}

/// Resolves the active `ResolvedEmailProvider` for sending (DB config first, then optional env fallback for `Platform`).
pub async fn resolve_active_provider(
    tenant_id: Uuid,
    scope: NotificationScope,
    repo: &Arc<dyn EmailProviderConfigRepository>,
    cipher: &Arc<dyn SecretCipher>,
    platform_fallback: Option<&PlatformEnvEmailFallback>,
) -> Result<ResolvedEmailProvider, AppError> {
    if let Some(cfg) = repo.find_by_scope(tenant_id, scope).await? {
        if !cfg.is_active {
            return Err(AppError::BadRequest(
                "Email provider configuration is disabled".to_string(),
            ));
        }
        let secrets = match cfg.credentials_encrypted.as_deref() {
            Some(enc) if !enc.is_empty() => {
                let decrypted = cipher.decrypt(enc)?;
                serde_json::from_str::<EmailProviderSecrets>(&decrypted).map_err(|e| {
                    AppError::InternalServerError(format!(
                        "Failed to deserialize decrypted provider credentials: {e}"
                    ))
                })?
            }
            _ => EmailProviderSecrets::default(),
        };

        return Ok(ResolvedEmailProvider {
            provider: cfg.provider,
            from_email: cfg.from_email,
            from_name: cfg.from_name,
            reply_to: cfg.reply_to,
            config_public: cfg.config_public,
            secrets,
        });
    }

    if scope == NotificationScope::Platform {
        if let Some(env_cfg) = platform_fallback {
            return Ok(env_cfg.to_resolved());
        }
    }

    Err(AppError::BadRequest(
        "No active email provider is configured for this scope".to_string(),
    ))
}
