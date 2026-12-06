use crate::domain::ports::{ScheduledPublishPayload, SchedulerPort};
use async_trait::async_trait;
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::webhooks::{
    publish_qstash_delayed, verify_upstash_signature, verify_upstash_signature_with_key,
};
use reqwest::Client;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct QStashConfig {
    pub base_url: String,
    pub token: String,
    pub current_signing_key: String,
    pub next_signing_key: Option<String>,
    pub callback_url: String,
}

/// Upstash QStash adapter implementing `SchedulerPort` with `Upstash-Signature` verification.
pub struct QStashScheduler {
    client: Client,
    config: QStashConfig,
}

impl QStashScheduler {
    pub fn new(client: Client, config: QStashConfig) -> Self {
        Self { client, config }
    }
}

#[async_trait]
impl SchedulerPort for QStashScheduler {
    async fn schedule_article_publish(
        &self,
        payload: ScheduledPublishPayload,
    ) -> Result<String, AppError> {
        let delay_seconds =
            u64::try_from((payload.scheduled_for - Utc::now()).num_seconds().max(0)).unwrap_or(0);
        publish_qstash_delayed(
            &self.client,
            &self.config.base_url,
            &self.config.token,
            &self.config.callback_url,
            delay_seconds,
            3,
            &payload,
        )
        .await
    }

    fn verify_signature(&self, signature_header: &str, raw_body: &[u8]) -> Result<(), AppError> {
        verify_upstash_signature(
            signature_header,
            raw_body,
            &self.config.current_signing_key,
            self.config.next_signing_key.as_deref(),
        )
    }
}

/// No-op / local dev scheduler when `QSTASH_TOKEN` is not configured.
/// Rejects QStash callbacks unless an explicit signing key is configured.
#[derive(Debug, Clone, Default)]
pub struct NoopScheduler {
    signing_key: Option<String>,
}

impl NoopScheduler {
    pub fn new(signing_key: impl Into<String>) -> Self {
        let key = signing_key.into();
        Self {
            signing_key: if key.trim().is_empty() {
                None
            } else {
                Some(key)
            },
        }
    }

    pub fn with_optional_key(signing_key: Option<String>) -> Self {
        Self {
            signing_key: signing_key.filter(|k| !k.trim().is_empty()),
        }
    }
}

#[async_trait]
impl SchedulerPort for NoopScheduler {
    async fn schedule_article_publish(
        &self,
        payload: ScheduledPublishPayload,
    ) -> Result<String, AppError> {
        tracing::info!(
            tenant_id = %payload.tenant_id,
            article_id = %payload.article_id,
            scheduled_for = %payload.scheduled_for,
            "NoopScheduler recorded scheduled article publish (QSTASH_TOKEN not set)"
        );
        Ok(format!("noop_msg_{}", Uuid::new_v4()))
    }

    fn verify_signature(&self, signature_header: &str, raw_body: &[u8]) -> Result<(), AppError> {
        let Some(ref key) = self.signing_key else {
            return Err(AppError::Unauthorized(
                "QStash callback is disabled".to_string(),
            ));
        };
        if signature_header.trim().is_empty() {
            return Err(AppError::Unauthorized(
                "Missing Upstash-Signature header".to_string(),
            ));
        }
        verify_upstash_signature_with_key(key, signature_header, raw_body)
    }
}
