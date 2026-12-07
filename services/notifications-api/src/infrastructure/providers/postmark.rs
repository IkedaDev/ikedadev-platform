use crate::domain::models::{
    EmailProviderType, EmailSendResult, OutboundEmailMessage, ResolvedEmailProvider,
};
use crate::domain::ports::EmailProviderPort;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const DEFAULT_POSTMARK_BASE_URL: &str = "https://api.postmarkapp.com";
const DEFAULT_POSTMARK_STREAM: &str = "outbound";

#[derive(Debug, Clone)]
pub struct PostmarkEmailProvider {
    client: reqwest::Client,
    default_base_url: String,
}

impl PostmarkEmailProvider {
    pub fn new(base_url_override: Option<String>) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| {
                AppError::InternalServerError(format!("Failed to build Postmark HTTP client: {e}"))
            })?;

        let default_base_url = base_url_override
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_POSTMARK_BASE_URL.to_string())
            .trim_end_matches('/')
            .to_string();

        Ok(Self {
            client,
            default_base_url,
        })
    }
}

#[derive(Serialize)]
struct PostmarkSendRequest<'a> {
    #[serde(rename = "From")]
    from: String,
    #[serde(rename = "To")]
    to: String,
    #[serde(rename = "Cc", skip_serializing_if = "Option::is_none")]
    cc: Option<String>,
    #[serde(rename = "Bcc", skip_serializing_if = "Option::is_none")]
    bcc: Option<String>,
    #[serde(rename = "ReplyTo", skip_serializing_if = "Option::is_none")]
    reply_to: Option<&'a str>,
    #[serde(rename = "Subject")]
    subject: &'a str,
    #[serde(rename = "HtmlBody", skip_serializing_if = "Option::is_none")]
    html_body: Option<&'a str>,
    #[serde(rename = "TextBody", skip_serializing_if = "Option::is_none")]
    text_body: Option<&'a str>,
    #[serde(rename = "MessageStream")]
    message_stream: &'a str,
}

#[derive(Deserialize)]
struct PostmarkSendResponse {
    #[serde(rename = "MessageID")]
    message_id: Option<String>,
}

fn format_from(email: &str, name: Option<&str>) -> String {
    match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(display) => format!("{display} <{email}>"),
        None => email.to_string(),
    }
}

#[async_trait]
impl EmailProviderPort for PostmarkEmailProvider {
    fn provider_type(&self) -> EmailProviderType {
        EmailProviderType::Postmark
    }

    async fn send(
        &self,
        provider_cfg: &ResolvedEmailProvider,
        message: &OutboundEmailMessage,
    ) -> Result<EmailSendResult, AppError> {
        let server_token = provider_cfg
            .secrets
            .server_token
            .as_deref()
            .or(provider_cfg.secrets.api_key.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::validation("Postmark server token is not configured", []))?;

        let base_url = provider_cfg
            .config_public
            .api_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.default_base_url)
            .trim_end_matches('/');

        let message_stream = provider_cfg
            .config_public
            .postmark_message_stream
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_POSTMARK_STREAM);

        let url = format!("{base_url}/email");
        let payload = PostmarkSendRequest {
            from: format_from(&message.from_email, message.from_name.as_deref()),
            to: message.to.join(", "),
            cc: (!message.cc.is_empty()).then(|| message.cc.join(", ")),
            bcc: (!message.bcc.is_empty()).then(|| message.bcc.join(", ")),
            reply_to: message.reply_to.as_deref(),
            subject: &message.subject,
            html_body: message.html_body.as_deref(),
            text_body: message.text_body.as_deref(),
            message_stream,
        };

        let resp = self
            .client
            .post(&url)
            .header("X-Postmark-Server-Token", server_token)
            .header("Accept", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| AppError::InternalServerError(format!("Postmark network error: {e}")))?;

        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::InternalServerError(format!(
                "Postmark rejected email (HTTP {}): {}",
                status.as_u16(),
                truncate_error(&body_text)
            )));
        }

        let parsed: PostmarkSendResponse =
            serde_json::from_str(&body_text).unwrap_or(PostmarkSendResponse { message_id: None });
        Ok(EmailSendResult {
            provider_message_id: parsed.message_id,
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
