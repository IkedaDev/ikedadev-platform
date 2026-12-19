use crate::application::rbac::{require_webhooks_read, require_webhooks_write};
use crate::domain::models::{PublishWebhook, WebhookEvent};
use crate::domain::ports::{
    CreateWebhookData, ScheduledFlushDecision, UpdateWebhookData, WebhookRepository,
};
use crate::domain::services::{validate_webhook_events, validate_webhook_target_url};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::{
    deliver_webhook, validate_cooldown_seconds, WebhookDelayScheduler, WebhookFlushItemResult,
    WebhookFlushPayload, WebhookFlushSummary, WebhookTestResult, WebhookTriggerMode,
    DEFAULT_COOLDOWN_SECONDS,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateWebhookCommand {
    pub name: String,
    pub target_url: String,
    #[serde(default)]
    pub events: Option<Vec<String>>,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub trigger_mode: Option<WebhookTriggerMode>,
    #[serde(default)]
    pub cooldown_seconds: Option<i32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateWebhookCommand {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

fn validate_webhook_events_against_features(
    ctx: &TenantContext,
    events: &[String],
) -> Result<(), AppError> {
    for ev in events {
        if ev.starts_with("article.") {
            ctx.require_feature("blog")?;
        } else if ev.starts_with("section.") {
            ctx.require_feature("site_sections")?;
        } else if ev.starts_with("gallery.") {
            ctx.require_feature("gallery")?;
        }
    }
    Ok(())
}

fn default_webhook_events_for_context(ctx: &TenantContext) -> Vec<String> {
    let mut events = Vec::new();
    if ctx.has_feature("blog") {
        events.extend([
            "article.published".to_string(),
            "article.updated".to_string(),
            "article.unpublished".to_string(),
        ]);
    }
    if ctx.has_feature("site_sections") {
        events.extend([
            "section.published".to_string(),
            "section.updated".to_string(),
            "section.unpublished".to_string(),
        ]);
    }
    if ctx.has_feature("gallery") {
        events.extend([
            "gallery.published".to_string(),
            "gallery.updated".to_string(),
            "gallery.unpublished".to_string(),
        ]);
    }
    events
}

pub async fn create_webhook(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
    cmd: CreateWebhookCommand,
) -> Result<PublishWebhook, AppError> {
    require_webhooks_write(ctx)?;

    let name = cmd.name.trim().to_string();
    if name.is_empty() || name.len() > 150 {
        return Err(AppError::BadRequest(
            "Webhook name must be between 1 and 150 characters".to_string(),
        ));
    }

    let target_url = validate_webhook_target_url(&cmd.target_url)?;
    let events = match cmd.events {
        Some(ev) => {
            let validated = validate_webhook_events(&ev)?;
            validate_webhook_events_against_features(ctx, &validated)?;
            validated
        }
        None => default_webhook_events_for_context(ctx),
    };
    let trigger_mode = cmd.trigger_mode.unwrap_or(WebhookTriggerMode::Debounced);
    let cooldown_seconds =
        validate_cooldown_seconds(cmd.cooldown_seconds.unwrap_or(DEFAULT_COOLDOWN_SECONDS))?;

    repo.create(CreateWebhookData {
        tenant_id: ctx.tenant_id,
        name,
        target_url,
        events,
        is_active: cmd.is_active.unwrap_or(true),
        trigger_mode,
        cooldown_seconds,
    })
    .await
}

pub async fn list_webhooks(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
) -> Result<Vec<PublishWebhook>, AppError> {
    require_webhooks_read(ctx)?;
    repo.list(ctx.tenant_id).await
}

pub async fn update_webhook(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateWebhookCommand,
) -> Result<PublishWebhook, AppError> {
    require_webhooks_write(ctx)?;

    let name = match cmd.name {
        Some(raw) => {
            let n = raw.trim().to_string();
            if n.is_empty() || n.len() > 150 {
                return Err(AppError::BadRequest(
                    "Webhook name must be between 1 and 150 characters".to_string(),
                ));
            }
            Some(n)
        }
        None => None,
    };

    let target_url = match cmd.target_url {
        Some(raw) => Some(validate_webhook_target_url(&raw)?),
        None => None,
    };

    let events = match cmd.events {
        Some(ev) => {
            let validated = validate_webhook_events(&ev)?;
            validate_webhook_events_against_features(ctx, &validated)?;
            Some(validated)
        }
        None => None,
    };

    let cooldown_seconds = match cmd.cooldown_seconds {
        Some(secs) => Some(validate_cooldown_seconds(secs)?),
        None => None,
    };

    repo.update(
        ctx.tenant_id,
        id,
        UpdateWebhookData {
            name,
            target_url,
            events,
            is_active: cmd.is_active,
            trigger_mode: cmd.trigger_mode,
            cooldown_seconds,
        },
    )
    .await
}

pub async fn delete_webhook(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<(), AppError> {
    require_webhooks_write(ctx)?;
    repo.soft_delete(ctx.tenant_id, id).await
}

/// Sends a test POST request to a configured Deploy Hook and records the status code.
pub async fn test_webhook(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<WebhookTestResult, AppError> {
    require_webhooks_write(ctx)?;

    let webhook = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Webhook '{id}' not found")))?;

    // Validate upfront so SSRF-blocked URLs return 400 directly on manual test
    let safe_url = validate_webhook_target_url(&webhook.target_url)?;
    let payload = serde_json::json!({
        "event": "webhook.test",
        "service": "content",
        "tenant_id": ctx.tenant_id,
        "webhook_id": webhook.id,
        "timestamp": Utc::now().to_rfc3339(),
    });

    let delivery = deliver_webhook(&safe_url, &payload).await;
    if let Some(ref err) = delivery.error {
        tracing::warn!(webhook_id = %webhook.id, error = %err, "Deploy hook test delivery failed");
    }

    repo.record_delivery(ctx.tenant_id, webhook.id, delivery.status_code)
        .await?;

    Ok(WebhookTestResult {
        webhook_id: webhook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
    })
}

/// Atomically claims and delivers a single claimed webhook, always recording `last_triggered_at`
/// and `last_status_code` (both on success and on HTTP/network failure).
async fn deliver_claimed_webhook(
    repo: &dyn WebhookRepository,
    hook: PublishWebhook,
    flushed_changes: i32,
    trigger_reason: &str,
) -> WebhookFlushItemResult {
    let payload = serde_json::json!({
        "event": "content.flush",
        "service": "content",
        "trigger": trigger_reason,
        "tenant_id": hook.tenant_id,
        "webhook_id": hook.id,
        "flushed_changes": flushed_changes,
        "timestamp": Utc::now().to_rfc3339(),
    });

    let delivery = deliver_webhook(&hook.target_url, &payload).await;
    if let Some(ref err) = delivery.error {
        tracing::warn!(
            tenant_id = %hook.tenant_id,
            webhook_id = %hook.id,
            status_code = delivery.status_code,
            error = %err,
            "Content deploy hook flush delivery failed"
        );
    }

    if let Err(err) = repo
        .record_delivery(hook.tenant_id, hook.id, delivery.status_code)
        .await
    {
        tracing::warn!(
            tenant_id = %hook.tenant_id,
            webhook_id = %hook.id,
            error = %err,
            "Failed to record content webhook flush delivery status"
        );
    }

    WebhookFlushItemResult {
        webhook_id: hook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
        flushed_changes,
    }
}

/// Manually flushes all pending active Deploy Hooks for the authenticated tenant.
pub async fn flush_all_webhooks(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
) -> Result<WebhookFlushSummary, AppError> {
    require_webhooks_write(ctx)?;

    let claimed = repo.claim_all_pending(ctx.tenant_id).await?;
    let mut results = Vec::with_capacity(claimed.len());
    for (hook, flushed_changes) in claimed {
        results.push(deliver_claimed_webhook(repo, hook, flushed_changes, "manual").await);
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

/// Manually flushes a single pending Deploy Hook for the authenticated tenant.
pub async fn flush_webhook_by_id(
    repo: &dyn WebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<WebhookFlushSummary, AppError> {
    require_webhooks_write(ctx)?;

    // Ensure webhook exists for this tenant (404 if missing)
    if repo.find_by_id(ctx.tenant_id, id).await?.is_none() {
        return Err(AppError::NotFound(format!("Webhook '{id}' not found")));
    }

    let mut results = Vec::new();
    if let Some((hook, flushed_changes)) = repo.claim_pending_by_id(ctx.tenant_id, id).await? {
        results.push(deliver_claimed_webhook(repo, hook, flushed_changes, "manual").await);
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

/// Executes an atomic claim-or-defer evaluation for a delayed flush (invoked by QStash callback or local timer).
/// If additional changes arrived within the sliding window, defers once and schedules a new flush;
/// if scheduling fails, compensates `scheduled_for = NULL` and returns the error so QStash retries.
pub async fn execute_scheduled_flush(
    repo: &dyn WebhookRepository,
    scheduler: &dyn WebhookDelayScheduler,
    payload: WebhookFlushPayload,
) -> Result<WebhookFlushSummary, AppError> {
    let mut results = Vec::new();
    match repo
        .claim_or_defer_scheduled_flush(payload.tenant_id, payload.webhook_id)
        .await?
    {
        ScheduledFlushDecision::Claimed {
            webhook,
            flushed_changes,
        } => {
            results
                .push(deliver_claimed_webhook(repo, webhook, flushed_changes, "debounced").await);
        }
        ScheduledFlushDecision::Defer {
            delay_seconds,
            scheduled_for,
        } => {
            if let Err(err) = scheduler
                .schedule_flush(payload.clone(), delay_seconds)
                .await
            {
                tracing::warn!(
                    tenant_id = %payload.tenant_id,
                    webhook_id = %payload.webhook_id,
                    delay_seconds,
                    error = %err,
                    "Failed to schedule deferred content webhook flush; compensating scheduled_for"
                );
                if let Err(comp_err) = repo
                    .clear_scheduled_for(payload.tenant_id, payload.webhook_id, Some(scheduled_for))
                    .await
                {
                    tracing::warn!(
                        tenant_id = %payload.tenant_id,
                        webhook_id = %payload.webhook_id,
                        error = %comp_err,
                        "Failed to compensate scheduled_for after deferred schedule error"
                    );
                }
                return Err(err);
            }
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                delay_seconds,
                "Deferred content webhook flush due to sliding debounce activity"
            );
        }
        ScheduledFlushDecision::AlreadyDeferred => {
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                "Duplicate/retry content webhook callback already covered by active deferral (no-op)"
            );
        }
        ScheduledFlushDecision::AlreadyFlushed => {
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                "Scheduled content webhook flush was already published (no-op)"
            );
        }
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

/// Handles the signed Upstash QStash callback (`POST /v1/internal/qstash/flush-webhooks`).
pub async fn handle_qstash_flush_callback(
    repo: &dyn WebhookRepository,
    scheduler: &dyn WebhookDelayScheduler,
    signature_header: &str,
    raw_body: &[u8],
) -> Result<WebhookFlushSummary, AppError> {
    scheduler.verify_callback_signature(signature_header, raw_body)?;
    let payload: WebhookFlushPayload = serde_json::from_slice(raw_body)
        .map_err(|e| AppError::BadRequest(format!("Invalid webhook flush payload: {e}")))?;

    execute_scheduled_flush(repo, scheduler, payload).await
}

/// Core hybrid event handler executed asynchronously (fire-and-forget, never blocks mutations).
async fn handle_event_for_hooks(
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event_name: &'static str,
    immediate_payload: serde_json::Value,
) {
    let hooks = match webhook_repo
        .find_active_for_event(tenant_id, event_name)
        .await
    {
        Ok(h) => h,
        Err(err) => {
            tracing::warn!(
                tenant_id = %tenant_id,
                event = event_name,
                error = %err,
                "Failed to load publish webhooks for dispatch"
            );
            return;
        }
    };

    for hook in hooks {
        match hook.trigger_mode {
            WebhookTriggerMode::Immediate => {
                let delivery = deliver_webhook(&hook.target_url, &immediate_payload).await;
                if let Some(ref err) = delivery.error {
                    tracing::warn!(
                        webhook_id = %hook.id,
                        event = event_name,
                        error = %err,
                        "Immediate deploy hook delivery failed"
                    );
                }
                if let Err(err) = webhook_repo
                    .record_delivery(tenant_id, hook.id, delivery.status_code)
                    .await
                {
                    tracing::warn!(
                        webhook_id = %hook.id,
                        error = %err,
                        "Failed to record webhook delivery status"
                    );
                }
            }
            WebhookTriggerMode::Manual => {
                if let Err(err) = webhook_repo.mark_pending(tenant_id, hook.id).await {
                    tracing::warn!(
                        webhook_id = %hook.id,
                        event = event_name,
                        error = %err,
                        "Failed to mark manual deploy hook pending"
                    );
                }
            }
            WebhookTriggerMode::Debounced => {
                match webhook_repo.mark_pending(tenant_id, hook.id).await {
                    Ok(Some((true, cooldown_secs))) => {
                        let delay = u64::try_from(cooldown_secs.max(1)).unwrap_or(300);
                        let flush_payload = WebhookFlushPayload {
                            tenant_id,
                            webhook_id: hook.id,
                        };
                        if let Err(err) =
                            webhook_scheduler.schedule_flush(flush_payload, delay).await
                        {
                            tracing::warn!(
                                tenant_id = %tenant_id,
                                webhook_id = %hook.id,
                                event = event_name,
                                error = %err,
                                "Failed to schedule debounced deploy hook flush; clearing scheduled_for so subsequent changes can re-schedule"
                            );
                            if let Err(comp_err) = webhook_repo
                                .clear_scheduled_for(tenant_id, hook.id, None)
                                .await
                            {
                                tracing::warn!(
                                    tenant_id = %tenant_id,
                                    webhook_id = %hook.id,
                                    error = %comp_err,
                                    "Failed to clear scheduled_for after initial schedule error"
                                );
                            }
                        }
                    }
                    Ok(Some((false, _))) | Ok(None) => {}
                    Err(err) => {
                        tracing::warn!(
                            webhook_id = %hook.id,
                            event = event_name,
                            error = %err,
                            "Failed to mark debounced deploy hook pending"
                        );
                    }
                }
            }
        }
    }
}

/// Fires/queues all active tenant Deploy Hooks subscribed to an article `event` asynchronously.
pub fn dispatch_deploy_hooks(
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: WebhookEvent,
    article_id: Uuid,
    slug: String,
) {
    tokio::spawn(async move {
        let event_name = event.as_str();
        let payload = serde_json::json!({
            "event": event_name,
            "service": "content",
            "tenant_id": tenant_id,
            "article_id": article_id,
            "slug": slug,
            "timestamp": Utc::now().to_rfc3339(),
        });
        handle_event_for_hooks(
            webhook_repo,
            webhook_scheduler,
            tenant_id,
            event_name,
            payload,
        )
        .await;
    });
}

/// Fires/queues all active tenant Deploy Hooks subscribed to a `section.*` event asynchronously.
pub fn dispatch_section_webhooks_async(
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: WebhookEvent,
    section_id: Uuid,
    section_key: String,
) {
    tokio::spawn(async move {
        let event_name = event.as_str();
        let payload = serde_json::json!({
            "event": event_name,
            "service": "content",
            "tenant_id": tenant_id,
            "section_id": section_id,
            "section_key": section_key,
            "timestamp": Utc::now().to_rfc3339(),
        });
        handle_event_for_hooks(
            webhook_repo,
            webhook_scheduler,
            tenant_id,
            event_name,
            payload,
        )
        .await;
    });
}

/// Fires/queues all active tenant Deploy Hooks subscribed to `section.updated`
/// when template design settings (`site_settings`) are updated.
pub fn dispatch_site_settings_webhooks_async(
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: WebhookEvent,
    template_id: String,
) {
    tokio::spawn(async move {
        let event_name = event.as_str();
        let payload = serde_json::json!({
            "event": event_name,
            "service": "content",
            "tenant_id": tenant_id,
            "resource": "site_settings",
            "template_id": template_id,
            "timestamp": Utc::now().to_rfc3339(),
        });
        handle_event_for_hooks(
            webhook_repo,
            webhook_scheduler,
            tenant_id,
            event_name,
            payload,
        )
        .await;
    });
}

/// Fires/queues all active tenant Deploy Hooks subscribed to a `gallery.*` event asynchronously.
pub fn dispatch_gallery_webhooks_async(
    webhook_repo: Arc<dyn WebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: WebhookEvent,
    gallery_id: Uuid,
    slug: String,
) {
    tokio::spawn(async move {
        let event_name = event.as_str();
        let payload = serde_json::json!({
            "event": event_name,
            "service": "content",
            "tenant_id": tenant_id,
            "gallery_id": gallery_id,
            "slug": slug,
            "timestamp": Utc::now().to_rfc3339(),
        });
        handle_event_for_hooks(
            webhook_repo,
            webhook_scheduler,
            tenant_id,
            event_name,
            payload,
        )
        .await;
    });
}
