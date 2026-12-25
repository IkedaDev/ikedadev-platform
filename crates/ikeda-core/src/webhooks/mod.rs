//! Shared SSG Deploy Hooks engine: anti-SSRF validation, DNS-pinned HTTP delivery,
//! hybrid trigger modes (`IMMEDIATE` | `DEBOUNCED` | `MANUAL`), and Upstash QStash /
//! in-memory delayed flush scheduling.

pub mod dispatcher;
pub mod qstash;
pub mod scheduler;
pub mod ssrf;
pub mod types;

pub use dispatcher::{
    compute_ikeda_webhook_signature, deliver_signed_webhook, deliver_signed_webhook_with_timeout,
    deliver_webhook, deliver_webhook_with_timeout, DEFAULT_WEBHOOK_TIMEOUT,
};
pub use qstash::{
    publish_qstash_delayed, publish_qstash_with_headers, verify_upstash_signature,
    verify_upstash_signature_with_key,
};
pub use scheduler::{
    build_webhook_callback_url, FlushCallback, InMemoryWebhookScheduler, QStashWebhookScheduler,
    QStashWebhookSchedulerConfig, WebhookDelayScheduler,
};
pub use ssrf::{
    build_ssrf_safe_client, is_blocked_ip, validate_host_dns_not_blocked, validate_webhook_events,
    validate_webhook_target_url,
};
pub use types::{
    validate_cooldown_seconds, WebhookDeliveryResult, WebhookFlushItemResult, WebhookFlushPayload,
    WebhookFlushSummary, WebhookTestResult, WebhookTriggerMode, DEFAULT_COOLDOWN_SECONDS,
    MAX_COOLDOWN_SECONDS, MIN_COOLDOWN_SECONDS,
};
