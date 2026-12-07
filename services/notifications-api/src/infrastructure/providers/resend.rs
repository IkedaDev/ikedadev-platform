use crate::domain::models::{
    EmailProviderType, EmailSendResult, OutboundEmailMessage, ResolvedEmailProvider,
};
use crate::domain::ports::EmailProviderPort;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const DEFAULT_RESEND_BASE_URL: &str = "https://api.resend.com";

#[derive(Debug, Clone)]
pub struct ResendEmailProvider {
    client: reqwest::Client,
    default_base_url: String,
}

impl ResendEmailProvider {
    pub fn new(base_url_override: Option<String>) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| {
                AppError::InternalServerError(format!("Failed to build Resend HTTP client: {e}"))
            })?;

        let default_base_url = base_url_override
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_RESEND_BASE_URL.to_string())
            .trim_end_matches('/')
            .to_string();

        Ok(Self {
            client,
            default_base_url,
        })
    }
}

#[derive(Serialize)]
struct ResendSendRequest<'a> {
    from: String,
    to: &'a [String],
    #[serde(skip_serializing_if = "Vec::is_empty")]
    cc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    bcc: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<&'a str>,
    subject: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
}

#[derive(Deserialize)]
struct ResendSendResponse {
    id: Option<String>,
}

fn format_from(email: &str, name: Option<&str>) -> String {
    match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(display) => format!("{display} <{email}>"),
        None => email.to_string(),
    }
}

#[async_trait]
impl EmailProviderPort for ResendEmailProvider {
    fn provider_type(&self) -> EmailProviderType {
        EmailProviderType::Resend
    }

    async fn send(
        &self,
        provider_cfg: &ResolvedEmailProvider,
        message: &OutboundEmailMessage,
    ) -> Result<EmailSendResult, AppError> {
        let api_key = provider_cfg
            .secrets
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::validation("Resend API key is not configured", []))?;

        let base_url = provider_cfg
            .config_public
            .api_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.default_base_url)
            .trim_end_matches('/');

        let url = format!("{base_url}/emails");
        let payload = ResendSendRequest {
            from: format_from(&message.from_email, message.from_name.as_deref()),
            to: &message.to,
            cc: message.cc.clone(),
            bcc: message.bcc.clone(),
            reply_to: message.reply_to.as_deref(),
            subject: &message.subject,
            html: message.html_body.as_deref(),
            text: message.text_body.as_deref(),
        };

        let mut req = self.client.post(&url).bearer_auth(api_key).json(&payload);
        if let Some(key) = message
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            req = req.header("Idempotency-Key", key);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| AppError::InternalServerError(format!("Resend network error: {e}")))?;

        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::InternalServerError(format!(
                "Resend rejected email (HTTP {}): {}",
                status.as_u16(),
                truncate_error(&body_text)
            )));
        }

        let parsed: ResendSendResponse =
            serde_json::from_str(&body_text).unwrap_or(ResendSendResponse { id: None });
        Ok(EmailSendResult {
            provider_message_id: parsed.id,
        })
    }
}

fn truncate_error(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.len() <= 300 {
        trimmed.to_string()
    } else {
        format!("{}...", &trimmed[..300])
    }
}
