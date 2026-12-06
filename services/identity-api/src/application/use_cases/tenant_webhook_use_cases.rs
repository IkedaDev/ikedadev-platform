use crate::domain::models::{
    validate_tenant_webhook_cooldown, validate_tenant_webhook_trigger_mode, TenantWebhook,
    TenantWebhookEvent, ALLOWED_TENANT_WEBHOOK_EVENTS, DEFAULT_TENANT_WEBHOOK_COOLDOWN_SECONDS,
    MIN_TENANT_WEBHOOK_COOLDOWN_SECONDS,
};
use crate::domain::repositories::{
    CreateTenantWebhookData, TenantWebhookRepository, UpdateTenantWebhookData,
};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::webhooks::{
    deliver_webhook, validate_webhook_events, validate_webhook_target_url, WebhookDelayScheduler,
    WebhookFlushItemResult, WebhookFlushPayload, WebhookFlushSummary, WebhookTestResult,
    WebhookTriggerMode,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateTenantWebhookCommand {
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
pub struct UpdateTenantWebhookCommand {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

pub async fn create_tenant_webhook(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
    cmd: CreateTenantWebhookCommand,
) -> Result<TenantWebhook, AppError> {
    let name = cmd.name.trim().to_string();
    if name.is_empty() || name.len() > 150 {
        return Err(AppError::BadRequest(
            "Webhook name must be between 1 and 150 characters".to_string(),
        ));
    }

    let target_url = validate_webhook_target_url(&cmd.target_url)?;
    let events = match cmd.events {
        Some(ev) => validate_webhook_events(&ev, ALLOWED_TENANT_WEBHOOK_EVENTS)?,
        None => vec![TenantWebhookEvent::FeaturesUpdated.as_str().to_string()],
    };
    let trigger_mode = validate_tenant_webhook_trigger_mode(
        cmd.trigger_mode.unwrap_or(WebhookTriggerMode::Debounced),
    )?;
    let cooldown_seconds = validate_tenant_webhook_cooldown(
        cmd.cooldown_seconds
            .unwrap_or(DEFAULT_TENANT_WEBHOOK_COOLDOWN_SECONDS),
    )?;

    repo.create(CreateTenantWebhookData {
        tenant_id: target_tenant_id,
        name,
        target_url,
        events,
        is_active: cmd.is_active.unwrap_or(true),
        trigger_mode,
        cooldown_seconds,
    })
    .await
}

pub async fn list_tenant_webhooks(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
) -> Result<Vec<TenantWebhook>, AppError> {
    repo.list(target_tenant_id).await
}

pub async fn update_tenant_webhook(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
    id: Uuid,
    cmd: UpdateTenantWebhookCommand,
) -> Result<TenantWebhook, AppError> {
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
        Some(ev) => Some(validate_webhook_events(&ev, ALLOWED_TENANT_WEBHOOK_EVENTS)?),
        None => None,
    };

    let trigger_mode = match cmd.trigger_mode {
        Some(m) => Some(validate_tenant_webhook_trigger_mode(m)?),
        None => None,
    };

    let cooldown_seconds = match cmd.cooldown_seconds {
        Some(secs) => Some(validate_tenant_webhook_cooldown(secs)?),
        None => None,
    };

    repo.update(
        target_tenant_id,
        id,
        UpdateTenantWebhookData {
            name,
            target_url,
            events,
            is_active: cmd.is_active,
            trigger_mode,
            cooldown_seconds,
        },
    )
    .await
}

pub async fn delete_tenant_webhook(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
    id: Uuid,
) -> Result<(), AppError> {
    repo.soft_delete(target_tenant_id, id).await
}

pub async fn test_tenant_webhook(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
    id: Uuid,
) -> Result<WebhookTestResult, AppError> {
    let webhook = repo
        .find_by_id(target_tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Tenant webhook '{id}' not found")))?;

    let safe_url = validate_webhook_target_url(&webhook.target_url)?;
    let payload = serde_json::json!({
        "event": "webhook.test",
        "service": "identity",
        "tenant_id": target_tenant_id,
        "webhook_id": webhook.id,
        "timestamp": Utc::now().to_rfc3339(),
    });

    let delivery = deliver_webhook(&safe_url, &payload).await;
    if let Some(ref err) = delivery.error {
        tracing::warn!(
            tenant_id = %target_tenant_id,
            webhook_id = %webhook.id,
            error = %err,
            "Tenant lifecycle deploy hook test delivery failed"
        );
    }

    repo.record_delivery(target_tenant_id, webhook.id, delivery.status_code)
        .await?;

    Ok(WebhookTestResult {
        webhook_id: webhook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
    })
}

async fn deliver_claimed_webhook(
    repo: &dyn TenantWebhookRepository,
    hook: TenantWebhook,
    flushed_changes: i32,
    trigger_reason: &str,
) -> WebhookFlushItemResult {
    let payload = serde_json::json!({
        "event": "tenant.lifecycle.flush",
        "service": "identity",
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
            "Tenant lifecycle deploy hook flush delivery failed"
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
            "Failed to record tenant webhook flush delivery status"
        );
    }

    WebhookFlushItemResult {
        webhook_id: hook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
        flushed_changes,
    }
}

pub async fn flush_all_tenant_webhooks(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
) -> Result<WebhookFlushSummary, AppError> {
    let claimed = repo.claim_all_pending(target_tenant_id).await?;
    let mut results = Vec::with_capacity(claimed.len());
    for (hook, flushed_changes) in claimed {
        results.push(deliver_claimed_webhook(repo, hook, flushed_changes, "manual").await);
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

pub async fn flush_tenant_webhook_by_id(
    repo: &dyn TenantWebhookRepository,
    target_tenant_id: Uuid,
    id: Uuid,
) -> Result<WebhookFlushSummary, AppError> {
    if repo.find_by_id(target_tenant_id, id).await?.is_none() {
        return Err(AppError::NotFound(format!(
            "Tenant webhook '{id}' not found"
        )));
    }

    let mut results = Vec::new();
    if let Some((hook, flushed_changes)) = repo.claim_pending_by_id(target_tenant_id, id).await? {
        results.push(deliver_claimed_webhook(repo, hook, flushed_changes, "manual").await);
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

pub async fn execute_scheduled_flush(
    repo: &dyn TenantWebhookRepository,
    payload: WebhookFlushPayload,
) -> Result<WebhookFlushSummary, AppError> {
    let mut results = Vec::new();
    if let Some((hook, flushed_changes)) = repo
        .claim_pending_by_id(payload.tenant_id, payload.webhook_id)
        .await?
    {
        results.push(deliver_claimed_webhook(repo, hook, flushed_changes, "debounced").await);
    } else {
        tracing::info!(
            tenant_id = %payload.tenant_id,
            webhook_id = %payload.webhook_id,
            "Scheduled tenant lifecycle webhook flush was already published (no-op)"
        );
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

pub async fn handle_qstash_flush_callback(
    repo: &dyn TenantWebhookRepository,
    scheduler: &dyn WebhookDelayScheduler,
    signature_header: &str,
    raw_body: &[u8],
) -> Result<WebhookFlushSummary, AppError> {
    scheduler.verify_callback_signature(signature_header, raw_body)?;
    let payload: WebhookFlushPayload = serde_json::from_slice(raw_body)
        .map_err(|e| AppError::BadRequest(format!("Invalid webhook flush payload: {e}")))?;

    execute_scheduled_flush(repo, payload).await
}

/// Core coalescing dispatcher for `tenant.features.updated` / `tenant.status.updated`.
/// Never fails the caller; logs warnings on scheduler errors while preserving `pending_since`
/// for manual flush recovery. Always enforces at least `70s` delay on `DEBOUNCED` schedules.
pub async fn enqueue_tenant_lifecycle_event(
    webhook_repo: Arc<dyn TenantWebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    target_tenant_id: Uuid,
    event: TenantWebhookEvent,
) {
    let event_name = event.as_str();
    let hooks = match webhook_repo
        .find_active_for_event(target_tenant_id, event_name)
        .await
    {
        Ok(h) => h,
        Err(err) => {
            tracing::warn!(
                tenant_id = %target_tenant_id,
                event = event_name,
                error = %err,
                "Failed to load tenant lifecycle webhooks for dispatch"
            );
            return;
        }
    };

    for hook in hooks {
        match hook.trigger_mode {
            WebhookTriggerMode::Manual => {
                if let Err(err) = webhook_repo.mark_pending(target_tenant_id, hook.id).await {
                    tracing::warn!(
                        tenant_id = %target_tenant_id,
                        webhook_id = %hook.id,
                        event = event_name,
                        error = %err,
                        "Failed to mark manual tenant webhook pending"
                    );
                }
            }
            WebhookTriggerMode::Debounced | WebhookTriggerMode::Immediate => {
                match webhook_repo.mark_pending(target_tenant_id, hook.id).await {
                    Ok(Some((true, cooldown_secs))) => {
                        let safe_delay =
                            u64::try_from(cooldown_secs.max(MIN_TENANT_WEBHOOK_COOLDOWN_SECONDS))
                                .unwrap_or(90);
                        let flush_payload = WebhookFlushPayload {
                            tenant_id: target_tenant_id,
                            webhook_id: hook.id,
                        };
                        if let Err(err) = webhook_scheduler
                            .schedule_flush(flush_payload, safe_delay)
                            .await
                        {
                            tracing::warn!(
                                tenant_id = %target_tenant_id,
                                webhook_id = %hook.id,
                                event = event_name,
                                error = %err,
                                "Failed to schedule debounced tenant lifecycle webhook flush; pending_since retained for manual recovery"
                            );
                        }
                    }
                    Ok(Some((false, _))) | Ok(None) => {}
                    Err(err) => {
                        tracing::warn!(
                            tenant_id = %target_tenant_id,
                            webhook_id = %hook.id,
                            event = event_name,
                            error = %err,
                            "Failed to mark debounced tenant webhook pending"
                        );
                    }
                }
            }
        }
    }
}

/// Fire-and-forget asynchronous dispatcher invoked after `PATCH /v1/tenants/{id}` commits.
pub fn dispatch_tenant_lifecycle_event_async(
    webhook_repo: Arc<dyn TenantWebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    target_tenant_id: Uuid,
    event: TenantWebhookEvent,
) {
    tokio::spawn(async move {
        enqueue_tenant_lifecycle_event(webhook_repo, webhook_scheduler, target_tenant_id, event)
            .await;
    });
}
