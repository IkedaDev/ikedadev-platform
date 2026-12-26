use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Notification channel (v1: EMAIL; extensible to future channels).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NotificationChannel {
    Email,
}

impl NotificationChannel {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Email => "EMAIL",
        }
    }
}

/// Scope of notification configuration / delivery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NotificationScope {
    /// Platform-to-tenant administrative/operational emails (`platform:admin`).
    Platform,
    /// Tenant-to-team or tenant-to-end-customer emails (`features.notifications`).
    Tenant,
}

impl NotificationScope {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Platform => "PLATFORM",
            Self::Tenant => "TENANT",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "PLATFORM" => Some(Self::Platform),
            "TENANT" => Some(Self::Tenant),
            _ => None,
        }
    }
}

/// Supported email transport providers behind `EmailProviderPort`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EmailProviderType {
    Resend,
    Postmark,
    Smtp,
}

impl EmailProviderType {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Resend => "RESEND",
            Self::Postmark => "POSTMARK",
            Self::Smtp => "SMTP",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "RESEND" => Some(Self::Resend),
            "POSTMARK" => Some(Self::Postmark),
            "SMTP" => Some(Self::Smtp),
            _ => None,
        }
    }
}

/// TLS security mode for SMTP transport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SmtpTlsMode {
    /// Opportunistic/required STARTTLS (typically port 587).
    #[default]
    Starttls,
    /// Implicit TLS/SMTPS wrapper (typically port 465).
    Tls,
    /// Unencrypted SMTP (strictly forbidden unless `ALLOW_INSECURE_SMTP=true` in local dev).
    None,
}

/// Delivery lifecycle status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeliveryStatus {
    Pending,
    Sent,
    Failed,
}

impl DeliveryStatus {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::Sent => "SENT",
            Self::Failed => "FAILED",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "PENDING" => Some(Self::Pending),
            "SENT" => Some(Self::Sent),
            "FAILED" => Some(Self::Failed),
            _ => None,
        }
    }
}

/// Non-sensitive provider settings persisted in `config_public` JSONB.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct EmailProviderPublicSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_tls_mode: Option<SmtpTlsMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub postmark_message_stream: Option<String>,
}

/// Sensitive credentials encrypted at rest via AES-256-GCM.
/// NEVER serialized into HTTP responses or logged.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct EmailProviderSecrets {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_password: Option<String>,
}

impl std::fmt::Debug for EmailProviderSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EmailProviderSecrets")
            .field("has_api_key", &self.api_key.is_some())
            .field("has_server_token", &self.server_token.is_some())
            .field("has_smtp_password", &self.smtp_password.is_some())
            .finish()
    }
}

/// Persisted email provider configuration (internal entity, includes encrypted secret blob).
#[derive(Debug, Clone)]
pub struct EmailProviderConfig {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub scope: NotificationScope,
    pub channel: NotificationChannel,
    pub provider: EmailProviderType,
    pub from_email: String,
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub config_public: EmailProviderPublicSettings,
    pub credentials_encrypted: Option<String>,
    pub credentials_hint: Option<String>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Safe public view of an email provider configuration (secrets strictly redacted).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct EmailProviderConfigPublicView {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub scope: NotificationScope,
    pub channel: NotificationChannel,
    pub provider: EmailProviderType,
    pub from_email: String,
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub config_public: EmailProviderPublicSettings,
    pub has_credentials: bool,
    pub credentials_hint: Option<String>,
    pub is_active: bool,
    pub source: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl EmailProviderConfig {
    #[must_use]
    pub fn to_public_view(&self) -> EmailProviderConfigPublicView {
        EmailProviderConfigPublicView {
            id: self.id,
            tenant_id: self.tenant_id,
            scope: self.scope,
            channel: self.channel,
            provider: self.provider,
            from_email: self.from_email.clone(),
            from_name: self.from_name.clone(),
            reply_to: self.reply_to.clone(),
            config_public: self.config_public.clone(),
            has_credentials: self
                .credentials_encrypted
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            credentials_hint: self.credentials_hint.clone(),
            is_active: self.is_active,
            source: "database".to_string(),
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

/// Resolved runtime email provider configuration ready for transport execution.
#[derive(Debug, Clone)]
pub struct ResolvedEmailProvider {
    pub provider: EmailProviderType,
    pub from_email: String,
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub config_public: EmailProviderPublicSettings,
    pub secrets: EmailProviderSecrets,
}

/// Editor mode for a template (`SIMPLE` HTML/text now, `BLOCKS` reserved for future visual editor).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TemplateEditorMode {
    #[default]
    Simple,
    Blocks,
}

impl TemplateEditorMode {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Simple => "SIMPLE",
            Self::Blocks => "BLOCKS",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "SIMPLE" => Some(Self::Simple),
            "BLOCKS" => Some(Self::Blocks),
            _ => None,
        }
    }
}

/// Domain-agnostic reusable email template persisted in `email_templates`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct EmailTemplate {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub scope: NotificationScope,
    pub channel: String,
    pub key: String,
    pub name: String,
    pub subject: String,
    pub html_body: String,
    pub text_body: Option<String>,
    pub is_active: bool,
    pub editor_mode: TemplateEditorMode,
    pub design_json: Option<serde_json::Value>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Resolved email template returned by `GET /v1/templates` combining the platform
/// system catalog (`Tenant Override -> Platform Default`) and tenant custom templates.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ResolvedEmailTemplate {
    pub id: Option<Uuid>,
    pub key: String,
    pub channel: String,
    pub name: String,
    pub description: Option<String>,
    pub subject: String,
    pub html_body: String,
    pub text_body: Option<String>,
    pub is_system: bool,
    pub is_customized: bool,
    pub is_active: bool,
    pub editor_mode: TemplateEditorMode,
    pub design_json: Option<serde_json::Value>,
    pub required_variables: Vec<String>,
    pub optional_variables: Vec<String>,
    pub sample_variables: serde_json::Value,
    pub metadata: serde_json::Value,
    pub created_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

/// Rendered preview output from `POST /v1/templates/preview` (no email sent).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TemplatePreviewResult {
    pub subject: String,
    pub body_html: String,
    pub body_text: String,
}

/// Delivery record stored in `email_deliveries`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct EmailDelivery {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub scope: NotificationScope,
    pub channel: NotificationChannel,
    pub target_tenant_id: Option<Uuid>,
    pub provider: EmailProviderType,
    pub from_email: String,
    pub to_emails: Vec<String>,
    pub cc_emails: Vec<String>,
    pub bcc_emails: Vec<String>,
    pub reply_to: Option<String>,
    pub subject: String,
    pub template_key: Option<String>,
    pub status: DeliveryStatus,
    pub provider_message_id: Option<String>,
    pub error_message: Option<String>,
    pub idempotency_key: Option<String>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub sent_at: Option<DateTime<Utc>>,
}

/// Normalized outbound email message passed into `EmailProviderPort`.
#[derive(Debug, Clone)]
pub struct OutboundEmailMessage {
    pub from_email: String,
    pub from_name: Option<String>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub reply_to: Option<String>,
    pub subject: String,
    pub html_body: Option<String>,
    pub text_body: Option<String>,
    pub idempotency_key: Option<String>,
}

/// Result returned by an `EmailProviderPort` implementation.
#[derive(Debug, Clone)]
pub struct EmailSendResult {
    pub provider_message_id: Option<String>,
}

/// Computes a safe, non-sensitive masked hint for a secret value (e.g. `re_***7a9f`).
#[must_use]
pub fn build_credentials_hint(provider: EmailProviderType, secret: &str) -> String {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let suffix: String = if chars.len() >= 4 {
        chars[chars.len() - 4..].iter().collect()
    } else {
        "***".to_string()
    };
    match provider {
        EmailProviderType::Resend => format!("re_***{suffix}"),
        EmailProviderType::Postmark => format!("pm_***{suffix}"),
        EmailProviderType::Smtp => format!("smtp_***{suffix}"),
    }
}

/// Returns `true` if `value` contains CR, LF, or NUL bytes that could enable email header injection.
#[must_use]
pub fn has_header_injection(value: &str) -> bool {
    value.chars().any(|c| matches!(c, '\r' | '\n' | '\0'))
}

/// Basic RFC-like email format validation (no whitespace, control chars, or address delimiters;
/// single `@`, non-empty local and domain with dot).
#[must_use]
pub fn is_valid_email(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 254
        || trimmed.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, ',' | ';' | '<' | '>' | '"')
        })
    {
        return false;
    }
    let mut parts = trimmed.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && !domain.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}
