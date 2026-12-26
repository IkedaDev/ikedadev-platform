use crate::domain::models::{
    EmailProviderType, EmailSendResult, OutboundEmailMessage, ResolvedEmailProvider, SmtpTlsMode,
};
use crate::domain::ports::EmailProviderPort;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use lettre::{
    message::{header::ContentType, Mailbox, MultiPart, SinglePart},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct SmtpEmailProvider {
    allow_insecure_smtp: bool,
}

impl SmtpEmailProvider {
    #[must_use]
    pub fn new(allow_insecure_smtp: bool) -> Self {
        Self {
            allow_insecure_smtp,
        }
    }
}

fn parse_mailbox(email: &str, name: Option<&str>) -> Result<Mailbox, AppError> {
    let addr = email
        .trim()
        .parse()
        .map_err(|_| AppError::validation(format!("Invalid email address: '{email}'"), []))?;
    let display = name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    Ok(Mailbox::new(display, addr))
}

#[async_trait]
impl EmailProviderPort for SmtpEmailProvider {
    fn provider_type(&self) -> EmailProviderType {
        EmailProviderType::Smtp
    }

    async fn send(
        &self,
        provider_cfg: &ResolvedEmailProvider,
        message: &OutboundEmailMessage,
    ) -> Result<EmailSendResult, AppError> {
        let host = provider_cfg
            .config_public
            .smtp_host
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::validation("SMTP host is not configured", []))?;

        let tls_mode = provider_cfg
            .config_public
            .smtp_tls_mode
            .unwrap_or(SmtpTlsMode::Starttls);

        if tls_mode == SmtpTlsMode::None && !self.allow_insecure_smtp {
            return Err(AppError::validation(
                "Unencrypted SMTP (tls_mode=NONE) is disabled; use STARTTLS or TLS (or set ALLOW_INSECURE_SMTP=true in local dev)",
                [],
            ));
        }

        let default_port = match tls_mode {
            SmtpTlsMode::Starttls => 587,
            SmtpTlsMode::Tls => 465,
            SmtpTlsMode::None => 1025,
        };
        let port = provider_cfg.config_public.smtp_port.unwrap_or(default_port);

        crate::application::use_cases::provider_config_use_cases::validate_smtp_host_ssrf(
            host,
            port,
            self.allow_insecure_smtp,
        )
        .await?;

        let mut builder = Message::builder()
            .from(parse_mailbox(
                &message.from_email,
                message.from_name.as_deref(),
            )?)
            .subject(&message.subject);

        if let Some(reply_to) = message
            .reply_to
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            builder = builder.reply_to(parse_mailbox(reply_to, None)?);
        }

        for to in &message.to {
            builder = builder.to(parse_mailbox(to, None)?);
        }
        for cc in &message.cc {
            builder = builder.cc(parse_mailbox(cc, None)?);
        }
        for bcc in &message.bcc {
            builder = builder.bcc(parse_mailbox(bcc, None)?);
        }

        let email = match (message.html_body.as_deref(), message.text_body.as_deref()) {
            (Some(html), Some(text)) => builder.multipart(
                MultiPart::alternative()
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_PLAIN)
                            .body(text.to_string()),
                    )
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_HTML)
                            .body(html.to_string()),
                    ),
            ),
            (Some(html), None) => builder
                .header(ContentType::TEXT_HTML)
                .body(html.to_string()),
            (None, Some(text)) => builder
                .header(ContentType::TEXT_PLAIN)
                .body(text.to_string()),
            (None, None) => {
                return Err(AppError::validation(
                    "Email must contain html or text body".to_string(),
                    [],
                ));
            }
        }
        .map_err(|e| AppError::validation(format!("Failed to compose email message: {e}"), []))?;

        let mut transport_builder = match tls_mode {
            SmtpTlsMode::Starttls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)
                .map_err(|e| {
                    AppError::InternalServerError(format!(
                        "Failed to configure SMTP STARTTLS transport: {e}"
                    ))
                })?
                .port(port),
            SmtpTlsMode::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(host)
                .map_err(|e| {
                    AppError::InternalServerError(format!(
                        "Failed to configure SMTP TLS transport: {e}"
                    ))
                })?
                .port(port),
            SmtpTlsMode::None => {
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host).port(port)
            }
        }
        .timeout(Some(Duration::from_secs(12)));

        if let Some(username) = provider_cfg
            .config_public
            .smtp_username
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let password = provider_cfg
                .secrets
                .smtp_password
                .clone()
                .unwrap_or_default();
            transport_builder =
                transport_builder.credentials(Credentials::new(username.to_string(), password));
        }

        let transport = transport_builder.build();
        let response = transport
            .send(email)
            .await
            .map_err(|e| AppError::InternalServerError(format!("SMTP send error: {e}")))?;

        let msg_id = response
            .message()
            .next()
            .map(|line| line.trim().to_string())
            .filter(|s| !s.is_empty());

        Ok(EmailSendResult {
            provider_message_id: msg_id,
        })
    }
}
