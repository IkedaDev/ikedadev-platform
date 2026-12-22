use crate::application::rbac::{require_offers_webhooks_read, require_offers_webhooks_write};
use crate::domain::models::{
    OfferType, OfferWebhook, OfferWebhookEvent, ALLOWED_OFFER_WEBHOOK_EVENTS,
};
use crate::domain::repositories::{
    CreateOfferWebhookData, OfferWebhookRepository, ScheduledFlushDecision, UpdateOfferWebhookData,
};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::{
    deliver_webhook, validate_cooldown_seconds, validate_webhook_events,
    validate_webhook_target_url, WebhookDelayScheduler, WebhookFlushItemResult,
    WebhookFlushPayload, WebhookFlushSummary, WebhookTestResult, WebhookTriggerMode,
    DEFAULT_COOLDOWN_SECONDS,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Returns `true` only when an offer is a public automatic promotion (`PROMOTION` + `is_public = true`).
/// Private coupons (`COUPON`) and non-public promotions never trigger storefront Deploy Hooks.
#[must_use]
pub const fn is_public_promotion(offer_type: OfferType, is_public: bool) -> bool {
    matches!(offer_type, OfferType::Promotion) && is_public
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateOfferWebhookCommand {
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
pub struct UpdateOfferWebhookCommand {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

pub async fn create_webhook(
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
    cmd: CreateOfferWebhookCommand,
) -> Result<OfferWebhook, AppError> {
    require_offers_webhooks_write(ctx)?;

    let name = cmd.name.trim().to_string();
    if name.is_empty() || name.len() > 150 {
        return Err(AppError::BadRequest(
            "Webhook name must be between 1 and 150 characters".to_string(),
        ));
    }

    let target_url = validate_webhook_target_url(&cmd.target_url)?;
    let events = match cmd.events {
        Some(ev) => validate_webhook_events(&ev, ALLOWED_OFFER_WEBHOOK_EVENTS)?,
        None => ALLOWED_OFFER_WEBHOOK_EVENTS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
    };
    let trigger_mode = cmd.trigger_mode.unwrap_or(WebhookTriggerMode::Debounced);
    let cooldown_seconds =
        validate_cooldown_seconds(cmd.cooldown_seconds.unwrap_or(DEFAULT_COOLDOWN_SECONDS))?;

    repo.create(CreateOfferWebhookData {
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
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
) -> Result<Vec<OfferWebhook>, AppError> {
    require_offers_webhooks_read(ctx)?;
    repo.list(ctx.tenant_id).await
}

pub async fn update_webhook(
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateOfferWebhookCommand,
) -> Result<OfferWebhook, AppError> {
    require_offers_webhooks_write(ctx)?;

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
        Some(ev) => Some(validate_webhook_events(&ev, ALLOWED_OFFER_WEBHOOK_EVENTS)?),
        None => None,
    };

    let cooldown_seconds = match cmd.cooldown_seconds {
        Some(secs) => Some(validate_cooldown_seconds(secs)?),
        None => None,
    };

    repo.update(
        ctx.tenant_id,
        id,
        UpdateOfferWebhookData {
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
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<(), AppError> {
    require_offers_webhooks_write(ctx)?;
    repo.soft_delete(ctx.tenant_id, id).await
}

pub async fn test_webhook(
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<WebhookTestResult, AppError> {
    require_offers_webhooks_write(ctx)?;

    let webhook = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Webhook '{id}' not found")))?;

    let safe_url = validate_webhook_target_url(&webhook.target_url)?;
    let payload = serde_json::json!({
        "event": "webhook.test",
        "service": "offers",
        "tenant_id": ctx.tenant_id,
        "webhook_id": webhook.id,
        "timestamp": Utc::now().to_rfc3339(),
    });

    let delivery = deliver_webhook(&safe_url, &payload).await;
    if let Some(ref err) = delivery.error {
        tracing::warn!(webhook_id = %webhook.id, error = %err, "Offers deploy hook test delivery failed");
    }

    repo.record_delivery(ctx.tenant_id, webhook.id, delivery.status_code)
        .await?;

    Ok(WebhookTestResult {
        webhook_id: webhook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
    })
}

async fn deliver_claimed_webhook(
    repo: &dyn OfferWebhookRepository,
    hook: OfferWebhook,
    flushed_changes: i32,
    trigger_reason: &str,
) -> WebhookFlushItemResult {
    let payload = serde_json::json!({
        "event": "offer.flush",
        "service": "offers",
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
            "Offers deploy hook flush delivery failed"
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
            "Failed to record offer webhook flush delivery status"
        );
    }

    WebhookFlushItemResult {
        webhook_id: hook.id,
        status_code: delivery.status_code,
        ok: delivery.ok,
        flushed_changes,
    }
}

pub async fn flush_all_webhooks(
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
) -> Result<WebhookFlushSummary, AppError> {
    require_offers_webhooks_write(ctx)?;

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

pub async fn flush_webhook_by_id(
    repo: &dyn OfferWebhookRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<WebhookFlushSummary, AppError> {
    require_offers_webhooks_write(ctx)?;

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

pub async fn execute_scheduled_flush(
    repo: &dyn OfferWebhookRepository,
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
                    "Failed to schedule deferred offer webhook flush; compensating scheduled_for"
                );
                if let Err(comp_err) = repo
                    .clear_scheduled_for(payload.tenant_id, payload.webhook_id, Some(scheduled_for))
                    .await
                {
                    tracing::warn!(
                        tenant_id = %payload.tenant_id,
                        webhook_id = %payload.webhook_id,
                        error = %comp_err,
                        "Failed to compensate scheduled_for after deferred offer schedule error"
                    );
                }
                return Err(err);
            }
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                delay_seconds,
                "Deferred offer webhook flush due to sliding debounce activity"
            );
        }
        ScheduledFlushDecision::AlreadyDeferred => {
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                "Duplicate/retry offer webhook callback already covered by active deferral (no-op)"
            );
        }
        ScheduledFlushDecision::AlreadyFlushed => {
            tracing::info!(
                tenant_id = %payload.tenant_id,
                webhook_id = %payload.webhook_id,
                "Scheduled offer webhook flush was already published (no-op)"
            );
        }
    }

    Ok(WebhookFlushSummary {
        flushed_count: results.len(),
        results,
    })
}

pub async fn handle_qstash_flush_callback(
    repo: &dyn OfferWebhookRepository,
    scheduler: &dyn WebhookDelayScheduler,
    signature_header: &str,
    raw_body: &[u8],
) -> Result<WebhookFlushSummary, AppError> {
    scheduler.verify_callback_signature(signature_header, raw_body)?;
    let payload: WebhookFlushPayload = serde_json::from_slice(raw_body)
        .map_err(|e| AppError::BadRequest(format!("Invalid webhook flush payload: {e}")))?;

    execute_scheduled_flush(repo, scheduler, payload).await
}

/// Fires/queues all active offer Deploy Hooks subscribed to `event` asynchronously (non-blocking).
pub fn dispatch_offer_webhooks_async(
    webhook_repo: Arc<dyn OfferWebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: OfferWebhookEvent,
    resource_id: Uuid,
) {
    tokio::spawn(async move {
        let event_name = event.as_str();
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
                    "Failed to load offer webhooks for dispatch"
                );
                return;
            }
        };

        let immediate_payload = serde_json::json!({
            "event": event_name,
            "service": "offers",
            "tenant_id": tenant_id,
            "resource_id": resource_id,
            "timestamp": Utc::now().to_rfc3339(),
        });

        for hook in hooks {
            match hook.trigger_mode {
                WebhookTriggerMode::Immediate => {
                    let delivery = deliver_webhook(&hook.target_url, &immediate_payload).await;
                    if let Some(ref err) = delivery.error {
                        tracing::warn!(
                            webhook_id = %hook.id,
                            event = event_name,
                            error = %err,
                            "Immediate offer deploy hook delivery failed"
                        );
                    }
                    if let Err(err) = webhook_repo
                        .record_delivery(tenant_id, hook.id, delivery.status_code)
                        .await
                    {
                        tracing::warn!(
                            webhook_id = %hook.id,
                            error = %err,
                            "Failed to record offer webhook delivery status"
                        );
                    }
                }
                WebhookTriggerMode::Manual => {
                    if let Err(err) = webhook_repo.mark_pending(tenant_id, hook.id).await {
                        tracing::warn!(
                            webhook_id = %hook.id,
                            event = event_name,
                            error = %err,
                            "Failed to mark manual offer deploy hook pending"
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
                                    "Failed to schedule debounced offer deploy hook flush; clearing scheduled_for so subsequent changes can re-schedule"
                                );
                                if let Err(comp_err) = webhook_repo
                                    .clear_scheduled_for(tenant_id, hook.id, None)
                                    .await
                                {
                                    tracing::warn!(
                                        tenant_id = %tenant_id,
                                        webhook_id = %hook.id,
                                        error = %comp_err,
                                        "Failed to clear scheduled_for after initial offer schedule error"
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
                                "Failed to mark debounced offer deploy hook pending"
                            );
                        }
                    }
                }
            }
        }
    });
}

/// Dispatches offer webhooks ONLY if `should_dispatch` is `true` (i.e. public automatic promotion).
pub fn maybe_dispatch_offer_webhooks_async(
    webhook_repo: Arc<dyn OfferWebhookRepository>,
    webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    tenant_id: Uuid,
    event: OfferWebhookEvent,
    resource_id: Uuid,
    should_dispatch: bool,
) {
    if should_dispatch {
        dispatch_offer_webhooks_async(
            webhook_repo,
            webhook_scheduler,
            tenant_id,
            event,
            resource_id,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct StatefulWebhookRepo {
        hooks: Mutex<Vec<OfferWebhook>>,
        recorded_deliveries: Mutex<Vec<(Uuid, i16)>>,
    }

    impl StatefulWebhookRepo {
        fn with_hooks(hooks: Vec<OfferWebhook>) -> Self {
            Self {
                hooks: Mutex::new(hooks),
                recorded_deliveries: Mutex::new(vec![]),
            }
        }
    }

    #[async_trait]
    impl OfferWebhookRepository for StatefulWebhookRepo {
        async fn create(&self, data: CreateOfferWebhookData) -> Result<OfferWebhook, AppError> {
            let hook = OfferWebhook {
                id: Uuid::new_v4(),
                tenant_id: data.tenant_id,
                name: data.name,
                target_url: data.target_url,
                events: data.events,
                is_active: data.is_active,
                trigger_mode: data.trigger_mode,
                cooldown_seconds: data.cooldown_seconds,
                pending_since: None,
                pending_changes_count: 0,
                last_triggered_at: None,
                last_status_code: None,
                created_at: Utc::now(),
                updated_at: Utc::now(),
                deleted_at: None,
            };
            self.hooks.lock().unwrap().push(hook.clone());
            Ok(hook)
        }
        async fn list(&self, tenant_id: Uuid) -> Result<Vec<OfferWebhook>, AppError> {
            Ok(self
                .hooks
                .lock()
                .unwrap()
                .iter()
                .filter(|h| h.tenant_id == tenant_id && h.deleted_at.is_none())
                .cloned()
                .collect())
        }
        async fn find_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<OfferWebhook>, AppError> {
            Ok(self
                .hooks
                .lock()
                .unwrap()
                .iter()
                .find(|h| h.id == id && h.tenant_id == tenant_id && h.deleted_at.is_none())
                .cloned())
        }
        async fn find_active_for_event(
            &self,
            tenant_id: Uuid,
            event_name: &str,
        ) -> Result<Vec<OfferWebhook>, AppError> {
            Ok(self
                .hooks
                .lock()
                .unwrap()
                .iter()
                .filter(|h| {
                    h.tenant_id == tenant_id
                        && h.deleted_at.is_none()
                        && h.is_active
                        && h.events.iter().any(|e| e == event_name)
                })
                .cloned()
                .collect())
        }
        async fn update(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: UpdateOfferWebhookData,
        ) -> Result<OfferWebhook, AppError> {
            unimplemented!()
        }
        async fn record_delivery(
            &self,
            _tenant_id: Uuid,
            id: Uuid,
            status_code: i16,
        ) -> Result<(), AppError> {
            self.recorded_deliveries
                .lock()
                .unwrap()
                .push((id, status_code));
            Ok(())
        }
        async fn mark_pending(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<(bool, i32)>, AppError> {
            let mut guard = self.hooks.lock().unwrap();
            let Some(hook) = guard
                .iter_mut()
                .find(|h| h.id == id && h.tenant_id == tenant_id && h.is_active)
            else {
                return Ok(None);
            };
            let first = hook.pending_since.is_none();
            if first {
                hook.pending_since = Some(Utc::now());
            }
            hook.pending_changes_count += 1;
            Ok(Some((first, hook.cooldown_seconds)))
        }
        async fn claim_or_defer_scheduled_flush(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<ScheduledFlushDecision, AppError> {
            match self.claim_pending_by_id(tenant_id, id).await? {
                Some((webhook, flushed_changes)) => Ok(ScheduledFlushDecision::Claimed {
                    webhook,
                    flushed_changes,
                }),
                None => Ok(ScheduledFlushDecision::AlreadyFlushed),
            }
        }
        async fn clear_scheduled_for(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _expected_scheduled_for: Option<chrono::DateTime<Utc>>,
        ) -> Result<(), AppError> {
            Ok(())
        }
        async fn claim_pending_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<(OfferWebhook, i32)>, AppError> {
            let mut guard = self.hooks.lock().unwrap();
            let Some(hook) = guard.iter_mut().find(|h| {
                h.id == id && h.tenant_id == tenant_id && h.is_active && h.pending_since.is_some()
            }) else {
                return Ok(None);
            };
            let count = hook.pending_changes_count;
            hook.pending_since = None;
            hook.pending_changes_count = 0;
            Ok(Some((hook.clone(), count)))
        }
        async fn claim_all_pending(
            &self,
            tenant_id: Uuid,
        ) -> Result<Vec<(OfferWebhook, i32)>, AppError> {
            let mut guard = self.hooks.lock().unwrap();
            let mut out = Vec::new();
            for hook in guard.iter_mut() {
                if hook.tenant_id == tenant_id && hook.is_active && hook.pending_since.is_some() {
                    let count = hook.pending_changes_count;
                    hook.pending_since = None;
                    hook.pending_changes_count = 0;
                    out.push((hook.clone(), count));
                }
            }
            Ok(out)
        }
        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            Ok(())
        }
    }

    struct CountingScheduler {
        scheduled: AtomicUsize,
    }

    #[async_trait]
    impl WebhookDelayScheduler for CountingScheduler {
        async fn schedule_flush(
            &self,
            _payload: WebhookFlushPayload,
            _delay_seconds: u64,
        ) -> Result<(), AppError> {
            self.scheduled.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn verify_callback_signature(
            &self,
            _signature_header: &str,
            _raw_body: &[u8],
        ) -> Result<(), AppError> {
            Ok(())
        }
    }

    fn make_hook(tid: Uuid, mode: WebhookTriggerMode) -> OfferWebhook {
        OfferWebhook {
            id: Uuid::new_v4(),
            tenant_id: tid,
            name: format!("Hook {mode}"),
            target_url: "https://localhost/blocked-for-fast-test".to_string(),
            events: vec![
                "offer.created".to_string(),
                "offer.updated".to_string(),
                "offer.deleted".to_string(),
            ],
            is_active: true,
            trigger_mode: mode,
            cooldown_seconds: 120,
            pending_since: None,
            pending_changes_count: 0,
            last_triggered_at: None,
            last_status_code: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            deleted_at: None,
        }
    }

    #[test]
    fn selective_dispatch_predicate_only_triggers_for_public_promotions() {
        assert!(is_public_promotion(OfferType::Promotion, true));
        assert!(!is_public_promotion(OfferType::Promotion, false));
        assert!(!is_public_promotion(OfferType::Coupon, false));
        assert!(!is_public_promotion(OfferType::Coupon, true));
    }

    #[tokio::test]
    async fn staff_with_offers_write_cannot_manage_webhooks() {
        let tid = Uuid::new_v4();
        let staff = TenantContext::new(tid).with_scopes(vec!["offers:write".to_string()]);
        let repo = StatefulWebhookRepo::with_hooks(vec![]);
        let res = create_webhook(
            &repo,
            &staff,
            CreateOfferWebhookCommand {
                name: "CF Pages".to_string(),
                target_url: "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/1"
                    .to_string(),
                events: None,
                is_active: Some(true),
                trigger_mode: Some(WebhookTriggerMode::Debounced),
                cooldown_seconds: Some(120),
            },
        )
        .await;
        assert!(matches!(res, Err(AppError::Forbidden(_))));
    }

    #[tokio::test]
    async fn modes_immediate_debounced_manual_and_coupon_no_fire() {
        let tid = Uuid::new_v4();
        let imm_hook = make_hook(tid, WebhookTriggerMode::Immediate);
        let deb_hook = make_hook(tid, WebhookTriggerMode::Debounced);
        let man_hook = make_hook(tid, WebhookTriggerMode::Manual);
        let imm_id = imm_hook.id;
        let deb_id = deb_hook.id;
        let man_id = man_hook.id;

        let repo = Arc::new(StatefulWebhookRepo::with_hooks(vec![
            imm_hook, deb_hook, man_hook,
        ]));
        let scheduler = Arc::new(CountingScheduler {
            scheduled: AtomicUsize::new(0),
        });

        // Coupon mutation must NOT dispatch or increment pending counts
        maybe_dispatch_offer_webhooks_async(
            repo.clone(),
            scheduler.clone(),
            tid,
            OfferWebhookEvent::Created,
            Uuid::new_v4(),
            is_public_promotion(OfferType::Coupon, false),
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_eq!(scheduler.scheduled.load(Ordering::SeqCst), 0);
        assert!(repo.recorded_deliveries.lock().unwrap().is_empty());
        assert_eq!(
            repo.hooks
                .lock()
                .unwrap()
                .iter()
                .map(|h| h.pending_changes_count)
                .sum::<i32>(),
            0
        );

        // 3 rapid public promotion mutations
        for _ in 0..3 {
            maybe_dispatch_offer_webhooks_async(
                repo.clone(),
                scheduler.clone(),
                tid,
                OfferWebhookEvent::Updated,
                Uuid::new_v4(),
                is_public_promotion(OfferType::Promotion, true),
            );
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;

        // IMMEDIATE delivered 3 times; DEBOUNCED scheduled once with count 3; MANUAL not scheduled with count 3
        assert_eq!(scheduler.scheduled.load(Ordering::SeqCst), 1);
        let imm_deliveries = repo
            .recorded_deliveries
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, _)| *id == imm_id)
            .count();
        assert_eq!(imm_deliveries, 3);
        {
            let hooks = repo.hooks.lock().unwrap();
            let deb = hooks.iter().find(|h| h.id == deb_id).unwrap();
            let man = hooks.iter().find(|h| h.id == man_id).unwrap();
            assert_eq!(deb.pending_changes_count, 3);
            assert_eq!(man.pending_changes_count, 3);
        }

        // Atomic flush claims DEBOUNCED + MANUAL once; subsequent scheduled callback is a no-op
        let admin = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);
        let summary = flush_all_webhooks(repo.as_ref(), &admin).await.unwrap();
        assert_eq!(summary.flushed_count, 2);
        let cb_res = execute_scheduled_flush(
            repo.as_ref(),
            scheduler.as_ref(),
            WebhookFlushPayload {
                tenant_id: tid,
                webhook_id: deb_id,
            },
        )
        .await
        .unwrap();
        assert_eq!(cb_res.flushed_count, 0);
    }
}
