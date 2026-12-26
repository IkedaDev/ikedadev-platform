use crate::application::rbac::require_platform_admin;
use crate::domain::models::{
    PlatformBillingWebhook, PlatformBillingWebhookPublicView, PlatformBillingWebhookTestResult,
    PlatformSubscription, PlatformSubscriptionStatus, ALLOWED_PLATFORM_BILLING_WEBHOOK_EVENTS,
};
use crate::domain::repositories::PlatformBillingWebhookRepository;
use chrono::Utc;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::{
    compute_ikeda_webhook_signature, deliver_signed_webhook, publish_qstash_with_headers,
    validate_webhook_events, validate_webhook_target_url, WebhookDeliveryResult,
    DEFAULT_WEBHOOK_TIMEOUT,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreatePlatformBillingWebhookCommand {
    pub name: String,
    pub target_url: String,
    #[serde(default)]
    pub signing_secret: Option<String>,
    #[serde(default = "default_platform_webhook_events")]
    pub events: Vec<String>,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdatePlatformBillingWebhookCommand {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub signing_secret: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
}

fn default_platform_webhook_events() -> Vec<String> {
    vec![
        "platform.subscription.past_due".to_string(),
        "platform.subscription.suspended".to_string(),
        "platform.subscription.reactivated".to_string(),
    ]
}

const fn default_true() -> bool {
    true
}

const DEFAULT_QSTASH_BASE_URL: &str = "https://qstash.upstash.io/v2/publish";
/// 3 retries with exponential backoff (15s, 30s, 60s = 105s total), staying strictly within
/// the 300-second anti-replay window of `verifyIkedaWebhookSignature` in `portal/bff`.
const QSTASH_GLOBAL_OUTBOUND_RETRIES: u8 = 3;
const QSTASH_GLOBAL_OUTBOUND_RETRY_DELAY: &str = "pow(2, retried) * 15";

pub struct PlatformWebhookUseCases {
    repo: Arc<dyn PlatformBillingWebhookRepository>,
    allow_insecure_http: bool,
    global_outbound_url: Option<String>,
    global_outbound_secret: Option<String>,
    qstash_token: Option<String>,
    qstash_base_url: String,
    dev_http_client: reqwest::Client,
}

impl PlatformWebhookUseCases {
    #[must_use]
    pub fn new(repo: Arc<dyn PlatformBillingWebhookRepository>, allow_insecure_http: bool) -> Self {
        let dev_http_client = reqwest::Client::builder()
            .timeout(DEFAULT_WEBHOOK_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            repo,
            allow_insecure_http,
            global_outbound_url: None,
            global_outbound_secret: None,
            qstash_token: None,
            qstash_base_url: DEFAULT_QSTASH_BASE_URL.to_string(),
            dev_http_client,
        }
    }

    #[must_use]
    pub fn with_global_outbound(mut self, url: Option<String>, secret: Option<String>) -> Self {
        self.global_outbound_url = url.filter(|s| !s.trim().is_empty());
        self.global_outbound_secret = secret.filter(|s| !s.trim().is_empty());
        self
    }

    #[must_use]
    pub fn with_qstash(mut self, token: Option<String>, base_url: Option<String>) -> Self {
        self.qstash_token = token
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(url) = base_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
        {
            self.qstash_base_url = url;
        }
        self
    }

    fn is_allowed_dev_http(&self, raw_url: &str) -> bool {
        if !self.allow_insecure_http {
            return false;
        }
        let Ok(parsed) = url::Url::parse(raw_url) else {
            return false;
        };
        if parsed.scheme() != "http" || !parsed.username().is_empty() || parsed.password().is_some()
        {
            return false;
        }
        matches!(
            parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
            Some("127.0.0.1" | "localhost" | "portal-bff" | "host.docker.internal")
        )
    }

    fn validate_url(&self, raw_url: &str) -> Result<String, AppError> {
        let trimmed = raw_url.trim();
        if self.is_allowed_dev_http(trimmed) {
            return Ok(trimmed.to_string());
        }
        validate_webhook_target_url(trimmed)
    }

    async fn deliver_global_outbound(
        &self,
        target_url: &str,
        signing_secret: Option<&str>,
        event_name: &str,
        payload: &serde_json::Value,
    ) -> WebhookDeliveryResult {
        if let Some(ref qstash_token) = self.qstash_token {
            if !self.is_allowed_dev_http(target_url) {
                let raw_body = match serde_json::to_vec(payload) {
                    Ok(b) => b,
                    Err(err) => {
                        return WebhookDeliveryResult {
                            status_code: 0,
                            ok: false,
                            error: Some(format!("Failed to serialize payload: {err}")),
                        };
                    }
                };
                let timestamp = Utc::now().timestamp();
                let ts_str = timestamp.to_string();
                let sig = signing_secret
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|secret| compute_ikeda_webhook_signature(secret, timestamp, &raw_body))
                    .filter(|s| !s.is_empty());

                let mut forward_headers: Vec<(&str, &str)> = vec![
                    ("User-Agent", "ikeda-platform-billing-hooks/1.0"),
                    ("X-Ikeda-Timestamp", ts_str.as_str()),
                    ("X-Ikeda-Event", event_name),
                ];
                if let Some(ref signature) = sig {
                    forward_headers.push(("X-Ikeda-Signature", signature.as_str()));
                }

                match publish_qstash_with_headers(
                    &self.dev_http_client,
                    &self.qstash_base_url,
                    qstash_token,
                    target_url,
                    QSTASH_GLOBAL_OUTBOUND_RETRIES,
                    Some(QSTASH_GLOBAL_OUTBOUND_RETRY_DELAY),
                    &forward_headers,
                    raw_body,
                )
                .await
                {
                    Ok(message_id) => {
                        tracing::info!(
                            event = event_name,
                            qstash_message_id = %message_id,
                            "Published global BILLING_OUTBOUND_WEBHOOK_URL event via QStash"
                        );
                        return WebhookDeliveryResult {
                            status_code: 202,
                            ok: true,
                            error: None,
                        };
                    }
                    Err(err) => {
                        tracing::warn!(
                            event = event_name,
                            error = %err,
                            "QStash publish for BILLING_OUTBOUND_WEBHOOK_URL failed; falling back to direct delivery"
                        );
                    }
                }
            }
        }

        self.deliver_payload(target_url, signing_secret, event_name, payload)
            .await
    }

    async fn deliver_payload(
        &self,
        target_url: &str,
        signing_secret: Option<&str>,
        event_name: &str,
        payload: &serde_json::Value,
    ) -> WebhookDeliveryResult {
        if self.is_allowed_dev_http(target_url) {
            let raw_body = match serde_json::to_vec(payload) {
                Ok(b) => b,
                Err(err) => {
                    return WebhookDeliveryResult {
                        status_code: 0,
                        ok: false,
                        error: Some(format!("Failed to serialize payload: {err}")),
                    };
                }
            };
            let timestamp = Utc::now().timestamp();
            let mut req = self
                .dev_http_client
                .post(target_url)
                .header("User-Agent", "ikeda-platform-billing-hooks/1.0")
                .header("Content-Type", "application/json")
                .header("X-Ikeda-Timestamp", timestamp.to_string())
                .header("X-Ikeda-Event", event_name);
            if let Some(secret) = signing_secret.map(str::trim).filter(|s| !s.is_empty()) {
                let sig = compute_ikeda_webhook_signature(secret, timestamp, &raw_body);
                if !sig.is_empty() {
                    req = req.header("X-Ikeda-Signature", sig);
                }
            }
            return match req.body(raw_body).send().await {
                Ok(res) => {
                    let code = i16::try_from(res.status().as_u16()).unwrap_or(500);
                    let ok = (200..300).contains(&code);
                    WebhookDeliveryResult {
                        status_code: code,
                        ok,
                        error: if ok {
                            None
                        } else {
                            Some(format!("Webhook responded with HTTP {code}"))
                        },
                    }
                }
                Err(err) => WebhookDeliveryResult {
                    status_code: 0,
                    ok: false,
                    error: Some(err.to_string()),
                },
            };
        }

        deliver_signed_webhook(target_url, payload, signing_secret, Some(event_name)).await
    }

    pub async fn list_for_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
    ) -> Result<Vec<PlatformBillingWebhookPublicView>, AppError> {
        require_platform_admin(ctx)?;
        let hooks = self.repo.list(target_tenant_id).await?;
        Ok(hooks.into_iter().map(Into::into).collect())
    }

    pub async fn create_for_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
        cmd: CreatePlatformBillingWebhookCommand,
    ) -> Result<PlatformBillingWebhookPublicView, AppError> {
        require_platform_admin(ctx)?;
        let name = cmd.name.trim();
        if name.is_empty() || name.len() > 150 {
            return Err(AppError::validation(
                "Invalid webhook name",
                [ValidationErrorDetail::new(
                    "name",
                    "name must be between 1 and 150 characters",
                )],
            ));
        }

        let target_url = self.validate_url(&cmd.target_url)?;
        let events = validate_webhook_events(&cmd.events, ALLOWED_PLATFORM_BILLING_WEBHOOK_EVENTS)?;
        let signing_secret = cmd
            .signing_secret
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let now = Utc::now();
        let hook = PlatformBillingWebhook {
            id: Uuid::new_v4(),
            tenant_id: target_tenant_id,
            name: name.to_string(),
            target_url,
            signing_secret,
            events,
            is_active: cmd.is_active,
            last_triggered_at: None,
            last_status_code: None,
            last_error: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created = self.repo.create(target_tenant_id, &hook).await?;
        Ok(created.into())
    }

    pub async fn update_for_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
        webhook_id: Uuid,
        cmd: UpdatePlatformBillingWebhookCommand,
    ) -> Result<PlatformBillingWebhookPublicView, AppError> {
        require_platform_admin(ctx)?;
        let mut existing = self
            .repo
            .find_by_id(target_tenant_id, webhook_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform billing webhook not found".to_string()))?;

        if let Some(name) = cmd.name {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.len() > 150 {
                return Err(AppError::validation(
                    "Invalid webhook name",
                    [ValidationErrorDetail::new(
                        "name",
                        "name must be between 1 and 150 characters",
                    )],
                ));
            }
            existing.name = trimmed.to_string();
        }
        if let Some(url) = cmd.target_url {
            existing.target_url = self.validate_url(&url)?;
        }
        if let Some(secret) = cmd.signing_secret {
            let trimmed = secret.trim();
            existing.signing_secret = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        if let Some(events) = cmd.events {
            existing.events =
                validate_webhook_events(&events, ALLOWED_PLATFORM_BILLING_WEBHOOK_EVENTS)?;
        }
        if let Some(active) = cmd.is_active {
            existing.is_active = active;
        }

        let updated = self.repo.update(target_tenant_id, &existing).await?;
        Ok(updated.into())
    }

    pub async fn delete_for_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
        webhook_id: Uuid,
    ) -> Result<(), AppError> {
        require_platform_admin(ctx)?;
        let deleted = self.repo.soft_delete(target_tenant_id, webhook_id).await?;
        if !deleted {
            return Err(AppError::NotFound(
                "Platform billing webhook not found".to_string(),
            ));
        }
        Ok(())
    }

    pub async fn test_for_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
        webhook_id: Uuid,
    ) -> Result<PlatformBillingWebhookTestResult, AppError> {
        require_platform_admin(ctx)?;
        let hook = self
            .repo
            .find_by_id(target_tenant_id, webhook_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform billing webhook not found".to_string()))?;

        let event_name = "platform.subscription.test";
        let payload = serde_json::json!({
            "event": event_name,
            "test": true,
            "occurred_at": Utc::now().to_rfc3339(),
            "tenant_id": target_tenant_id,
            "webhook_id": hook.id,
            "site_action": "noop",
            "non_destructive": true,
        });

        let result = self
            .deliver_payload(
                &hook.target_url,
                hook.signing_secret.as_deref(),
                event_name,
                &payload,
            )
            .await;

        let _ = self
            .repo
            .record_delivery(
                target_tenant_id,
                hook.id,
                result.status_code,
                result.error.as_deref(),
            )
            .await;

        Ok(PlatformBillingWebhookTestResult {
            ok: result.ok,
            status_code: result.status_code,
            event: event_name.to_string(),
            error: result.error,
        })
    }

    /// Dispatches a signed platform subscription lifecycle event to all active
    /// `platform_billing_webhooks` configured for `sub.tenant_id`.
    /// Never fails the caller's transaction: delivery errors are recorded per webhook.
    pub async fn dispatch_subscription_status_event(
        &self,
        sub: &PlatformSubscription,
        previous_status: Option<PlatformSubscriptionStatus>,
        event_name: &str,
    ) {
        let hooks = match self
            .repo
            .list_active_for_event(sub.tenant_id, event_name)
            .await
        {
            Ok(list) => list,
            Err(err) => {
                tracing::warn!(
                    tenant_id = %sub.tenant_id,
                    event = event_name,
                    error = %err,
                    "Failed to query platform_billing_webhooks for event dispatch"
                );
                Vec::new()
            }
        };

        if hooks.is_empty() && self.global_outbound_url.is_none() {
            return;
        }

        let site_action = match event_name {
            "platform.subscription.suspended" | "platform.subscription.canceled" => "suspend",
            "platform.subscription.reactivated" => "activate",
            "platform.subscription.past_due" | "platform.subscription.expiring_soon" => "warn",
            _ => "noop",
        };

        let payload = serde_json::json!({
            "event": event_name,
            "occurred_at": Utc::now().to_rfc3339(),
            "tenant_id": sub.tenant_id,
            "subscription_id": sub.id,
            "plan_code": sub.plan_code,
            "plan_name": sub.plan_name,
            "previous_status": previous_status.map(|s| s.as_str()),
            "status": sub.status.as_str(),
            "current_period_end": sub.current_period_end.to_rfc3339(),
            "grace_period_ends_at": sub.grace_period_ends_at.map(|d| d.to_rfc3339()),
            "amount": sub.amount,
            "currency": sub.currency,
            "minor_unit_decimals": sub.minor_unit_decimals,
            "site_action": site_action,
            "non_destructive": true,
        });

        // Deliver the global platform outbound webhook (e.g. portal/bff
        // `POST /internal/webhooks/billing`) FIRST so `tenants.status` and
        // `suspension_reasons` in `identity-api` are synchronized before any
        // per-tenant `platform_billing_webhooks` (e.g. Cloudflare hooks) run.
        if let Some(ref global_url) = self.global_outbound_url {
            let result = self
                .deliver_global_outbound(
                    global_url,
                    self.global_outbound_secret.as_deref(),
                    event_name,
                    &payload,
                )
                .await;
            if !result.ok {
                tracing::warn!(
                    tenant_id = %sub.tenant_id,
                    event = event_name,
                    status_code = result.status_code,
                    error = ?result.error,
                    "Global BILLING_OUTBOUND_WEBHOOK_URL delivery failed"
                );
            }
        }

        for hook in hooks {
            let result = self
                .deliver_payload(
                    &hook.target_url,
                    hook.signing_secret.as_deref(),
                    event_name,
                    &payload,
                )
                .await;

            let _ = self
                .repo
                .record_delivery(
                    sub.tenant_id,
                    hook.id,
                    result.status_code,
                    result.error.as_deref(),
                )
                .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::models::{BillingInterval, GatewayProvider, PlatformBillingMode};
    use async_trait::async_trait;
    use axum::{extract::State, routing::post, Router};
    use chrono::Duration;
    use tokio::sync::Mutex;

    struct StaticHooksRepo {
        hooks: Vec<PlatformBillingWebhook>,
    }

    #[async_trait]
    impl PlatformBillingWebhookRepository for StaticHooksRepo {
        async fn list(&self, _tenant_id: Uuid) -> Result<Vec<PlatformBillingWebhook>, AppError> {
            Ok(self.hooks.clone())
        }

        async fn list_active_for_event(
            &self,
            _tenant_id: Uuid,
            _event: &str,
        ) -> Result<Vec<PlatformBillingWebhook>, AppError> {
            Ok(self.hooks.clone())
        }

        async fn find_by_id(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
        ) -> Result<Option<PlatformBillingWebhook>, AppError> {
            Ok(None)
        }

        async fn create(
            &self,
            _tenant_id: Uuid,
            hook: &PlatformBillingWebhook,
        ) -> Result<PlatformBillingWebhook, AppError> {
            Ok(hook.clone())
        }

        async fn update(
            &self,
            _tenant_id: Uuid,
            hook: &PlatformBillingWebhook,
        ) -> Result<PlatformBillingWebhook, AppError> {
            Ok(hook.clone())
        }

        async fn record_delivery(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _status_code: i16,
            _error: Option<&str>,
        ) -> Result<(), AppError> {
            Ok(())
        }

        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    #[tokio::test]
    async fn dispatch_subscription_status_event_delivers_global_outbound_before_tenant_hooks() {
        let log: Arc<Mutex<Vec<&'static str>>> = Arc::new(Mutex::new(Vec::new()));
        let app = Router::new()
            .route(
                "/global",
                post(
                    |State(log): State<Arc<Mutex<Vec<&'static str>>>>| async move {
                        log.lock().await.push("global");
                        axum::http::StatusCode::OK
                    },
                ),
            )
            .route(
                "/tenant",
                post(
                    |State(log): State<Arc<Mutex<Vec<&'static str>>>>| async move {
                        log.lock().await.push("tenant");
                        axum::http::StatusCode::OK
                    },
                ),
            )
            .with_state(log.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id = Uuid::new_v4();
        let now = Utc::now();
        let hook = PlatformBillingWebhook {
            id: Uuid::new_v4(),
            tenant_id,
            name: "Tenant Hook".to_string(),
            target_url: format!("http://{addr}/tenant"),
            signing_secret: None,
            events: vec!["platform.subscription.suspended".to_string()],
            is_active: true,
            last_triggered_at: None,
            last_status_code: None,
            last_error: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        let sub = PlatformSubscription {
            id: Uuid::new_v4(),
            tenant_id,
            plan_code: "PRO".to_string(),
            plan_name: "Pro Plan".to_string(),
            status: PlatformSubscriptionStatus::Suspended,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 29990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 0,
            tax_included: true,
            gateway_provider: GatewayProvider::Manual,
            billing_mode: PlatformBillingMode::default(),
            external_subscription_id: None,
            external_subscription_status: None,
            current_period_start: now - Duration::days(30),
            current_period_end: now,
            grace_period_ends_at: None,
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
        };

        let uc =
            PlatformWebhookUseCases::new(Arc::new(StaticHooksRepo { hooks: vec![hook] }), true)
                .with_global_outbound(
                    Some(format!("http://{addr}/global")),
                    Some("super-secret-signing-key-12345".to_string()),
                );

        uc.dispatch_subscription_status_event(
            &sub,
            Some(PlatformSubscriptionStatus::Active),
            "platform.subscription.suspended",
        )
        .await;

        server.abort();
        let calls = log.lock().await.clone();
        assert_eq!(calls, vec!["global", "tenant"]);
    }

    #[tokio::test]
    async fn dispatch_global_outbound_routes_through_qstash_with_forwarded_hmac_headers() {
        #[derive(Default)]
        struct Captured {
            auth: Option<String>,
            retries: Option<String>,
            retry_delay: Option<String>,
            fwd_sig: Option<String>,
            fwd_ts: Option<String>,
            fwd_event: Option<String>,
            body: Vec<u8>,
        }

        let captured = Arc::new(Mutex::new(Captured::default()));
        let app = Router::new()
            .route(
                "/v2/publish/{*target}",
                post(
                    |State(cap): State<Arc<Mutex<Captured>>>,
                     headers: axum::http::HeaderMap,
                     body: axum::body::Bytes| async move {
                        let mut c = cap.lock().await;
                        c.auth = headers
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.retries = headers
                            .get("upstash-retries")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.retry_delay = headers
                            .get("upstash-retry-delay")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.fwd_sig = headers
                            .get("upstash-forward-x-ikeda-signature")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.fwd_ts = headers
                            .get("upstash-forward-x-ikeda-timestamp")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.fwd_event = headers
                            .get("upstash-forward-x-ikeda-event")
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                        c.body = body.to_vec();
                        (
                            axum::http::StatusCode::ACCEPTED,
                            axum::Json(serde_json::json!({ "messageId": "msg_test_123" })),
                        )
                    },
                ),
            )
            .with_state(captured.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let now = Utc::now();
        let sub = PlatformSubscription {
            id: Uuid::new_v4(),
            tenant_id: Uuid::new_v4(),
            plan_code: "PRO".to_string(),
            plan_name: "Pro Plan".to_string(),
            status: PlatformSubscriptionStatus::Active,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 29990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 0,
            tax_included: true,
            gateway_provider: GatewayProvider::Manual,
            billing_mode: PlatformBillingMode::default(),
            external_subscription_id: None,
            external_subscription_status: None,
            current_period_start: now - Duration::days(30),
            current_period_end: now,
            grace_period_ends_at: None,
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
        };

        let secret = "super-secret-signing-key-12345";
        let uc = PlatformWebhookUseCases::new(Arc::new(StaticHooksRepo { hooks: vec![] }), false)
            .with_global_outbound(
                Some("https://bff.example.com/internal/webhooks/billing".to_string()),
                Some(secret.to_string()),
            )
            .with_qstash(
                Some("qstash-test-token".to_string()),
                Some(format!("http://{addr}/v2/publish")),
            );

        uc.dispatch_subscription_status_event(
            &sub,
            Some(PlatformSubscriptionStatus::Suspended),
            "platform.subscription.reactivated",
        )
        .await;

        server.abort();
        let c = captured.lock().await;
        assert_eq!(c.auth.as_deref(), Some("Bearer qstash-test-token"));
        assert_eq!(c.retries.as_deref(), Some("3"));
        assert_eq!(c.retry_delay.as_deref(), Some("pow(2, retried) * 15"));
        assert_eq!(
            c.fwd_event.as_deref(),
            Some("platform.subscription.reactivated")
        );
        let ts: i64 = c.fwd_ts.as_deref().unwrap().parse().unwrap();
        let expected_sig = compute_ikeda_webhook_signature(secret, ts, &c.body);
        assert_eq!(c.fwd_sig.as_deref(), Some(expected_sig.as_str()));
    }
}
