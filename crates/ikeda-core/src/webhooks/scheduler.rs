use crate::error::AppError;
use crate::webhooks::qstash::{
    publish_qstash_delayed, verify_upstash_signature, verify_upstash_signature_with_key,
};
use crate::webhooks::types::WebhookFlushPayload;
use async_trait::async_trait;
use reqwest::Client;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// Builds a full callback URL respecting `RouterOptions::mount_prefix` (standalone vs monolith).
#[must_use]
pub fn build_webhook_callback_url(
    public_base_url: &str,
    mount_prefix: &str,
    relative_path: &str,
) -> String {
    let base = public_base_url.trim_end_matches('/');
    let prefix = mount_prefix.trim_end_matches('/');
    let path = relative_path.trim_start_matches('/');
    if !prefix.is_empty() && !base.ends_with(prefix) {
        format!("{base}{prefix}/{path}")
    } else {
        format!("{base}/{path}")
    }
}

/// Port for scheduling delayed Deploy Hook flushes (debounce/coalescing)
/// and verifying incoming scheduler callbacks.
#[async_trait]
pub trait WebhookDelayScheduler: Send + Sync {
    /// Schedules a delayed flush for `payload` after `delay_seconds`.
    async fn schedule_flush(
        &self,
        payload: WebhookFlushPayload,
        delay_seconds: u64,
    ) -> Result<(), AppError>;

    /// Verifies the `Upstash-Signature` header against the raw callback body.
    fn verify_callback_signature(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<(), AppError>;
}

/// Configuration for [`QStashWebhookScheduler`].
#[derive(Clone)]
pub struct QStashWebhookSchedulerConfig {
    pub base_url: String,
    pub token: String,
    pub current_signing_key: String,
    pub next_signing_key: Option<String>,
    pub callback_url: String,
}

impl std::fmt::Debug for QStashWebhookSchedulerConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QStashWebhookSchedulerConfig")
            .field("base_url", &self.base_url)
            .field("token", &"[REDACTED]")
            .field("current_signing_key", &"[REDACTED]")
            .field(
                "next_signing_key",
                &self.next_signing_key.as_ref().map(|_| "[REDACTED]"),
            )
            .field("callback_url", &self.callback_url)
            .finish()
    }
}

/// Upstash QStash implementation of [`WebhookDelayScheduler`].
pub struct QStashWebhookScheduler {
    client: Client,
    config: QStashWebhookSchedulerConfig,
}

impl QStashWebhookScheduler {
    #[must_use]
    pub fn new(client: Client, config: QStashWebhookSchedulerConfig) -> Self {
        Self { client, config }
    }
}

#[async_trait]
impl WebhookDelayScheduler for QStashWebhookScheduler {
    async fn schedule_flush(
        &self,
        payload: WebhookFlushPayload,
        delay_seconds: u64,
    ) -> Result<(), AppError> {
        let _msg_id = publish_qstash_delayed(
            &self.client,
            &self.config.base_url,
            &self.config.token,
            &self.config.callback_url,
            delay_seconds,
            3,
            &payload,
        )
        .await?;
        Ok(())
    }

    fn verify_callback_signature(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<(), AppError> {
        verify_upstash_signature(
            signature_header,
            raw_body,
            &self.config.current_signing_key,
            self.config.next_signing_key.as_deref(),
        )
    }
}

/// In-process async callback executed when a local debounced timer expires.
pub type FlushCallback =
    Arc<dyn Fn(WebhookFlushPayload) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// Fallback in-memory [`WebhookDelayScheduler`] for local dev / K3s when `QSTASH_TOKEN` is not set.
/// Spawns a `tokio::time::sleep` task that invokes the service's own flush handler in-process.
pub struct InMemoryWebhookScheduler {
    on_due: FlushCallback,
    signing_key: Option<String>,
}

impl InMemoryWebhookScheduler {
    #[must_use]
    pub fn new(on_due: FlushCallback, signing_key: Option<String>) -> Self {
        Self {
            on_due,
            signing_key: signing_key.filter(|k| !k.trim().is_empty()),
        }
    }

    /// Creates a no-op in-memory scheduler suitable for unit tests.
    #[must_use]
    pub fn noop(signing_key: Option<String>) -> Self {
        Self::new(Arc::new(|_| Box::pin(async {})), signing_key)
    }
}

#[async_trait]
impl WebhookDelayScheduler for InMemoryWebhookScheduler {
    async fn schedule_flush(
        &self,
        payload: WebhookFlushPayload,
        delay_seconds: u64,
    ) -> Result<(), AppError> {
        let callback = self.on_due.clone();
        tracing::info!(
            tenant_id = %payload.tenant_id,
            webhook_id = %payload.webhook_id,
            delay_seconds,
            "InMemoryWebhookScheduler scheduled local debounced flush"
        );
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(delay_seconds)).await;
            callback(payload).await;
        });
        Ok(())
    }

    fn verify_callback_signature(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<(), AppError> {
        let Some(ref key) = self.signing_key else {
            return Err(AppError::Unauthorized(
                "QStash webhook flush callback is disabled".to_string(),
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
