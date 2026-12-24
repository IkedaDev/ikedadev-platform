use crate::application::rbac::{require_billing_read, require_billing_write};
use crate::domain::models::{
    GatewayProvider, Subscription, SubscriptionLifecycleEvent, SubscriptionStatus,
};
use crate::domain::ports::{
    CreateProviderSubscriptionRequest, GatewayCredentials, PaymentGatewayRegistry,
};
use crate::domain::repositories::{
    GatewayConfigRepository, IdempotencyRepository, PlanRepository, SubscriptionRepository,
};
use crate::domain::services::{
    advance_billing_period, generate_subscription_code, hash_request_payload,
};
use chrono::{DateTime, Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateSubscriptionCommand {
    pub plan_id: Uuid,
    pub client_id: Uuid,
    #[serde(default = "default_provider")]
    pub gateway_provider: GatewayProvider,
    /// Optional discount in minor units (e.g., from a future offers-api resolved by BFF). Defaults to 0.
    #[serde(default)]
    pub discount_amount_snapshot: i64,
    /// Optional opaque offer UUID (reserved for future offers-api). Defaults to None.
    #[serde(default)]
    pub applied_offer_id: Option<Uuid>,
    /// Optional override for trial_days (defaults to the plan's `trial_days`).
    #[serde(default)]
    pub trial_days: Option<i32>,
    /// Optional payer email for gateway recurring preapproval creation.
    #[serde(default)]
    pub payer_email: Option<String>,
    /// Optional return URL for gateway preapproval checkout.
    #[serde(default)]
    pub back_url: Option<String>,
    /// If true and gateway supports recurring subscriptions, creates the remote preapproval immediately.
    #[serde(default)]
    pub sync_with_gateway: bool,
    /// Optional explicit start timestamp (defaults to `Utc::now()`).
    #[serde(default)]
    pub starts_at: Option<DateTime<Utc>>,
    #[serde(default = "default_json_obj")]
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CancelSubscriptionCommand {
    #[serde(default)]
    pub cancel_at_period_end: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProcessDueCommand {
    /// Optional reference timestamp (defaults to `Utc::now()`; useful for deterministic testing/backfills).
    #[serde(default)]
    pub as_of: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProcessDueResult {
    pub evaluated: usize,
    pub moved_to_past_due: usize,
    pub moved_to_expired: usize,
    pub moved_to_canceled: usize,
    /// Structured lifecycle events for decoupled downstream notifications (e.g. BFF -> future `email-api`).
    #[serde(default)]
    pub notifications: Vec<SubscriptionLifecycleEvent>,
}

const fn default_provider() -> GatewayProvider {
    GatewayProvider::MercadoPago
}

fn default_json_obj() -> serde_json::Value {
    serde_json::json!({})
}

pub struct SubscriptionUseCases {
    sub_repo: Arc<dyn SubscriptionRepository>,
    plan_repo: Arc<dyn PlanRepository>,
    gateway_repo: Arc<dyn GatewayConfigRepository>,
    idempotency_repo: Arc<dyn IdempotencyRepository>,
    gateways: PaymentGatewayRegistry,
    cipher: Arc<AesGcmSecretCipher>,
    default_mp_base_url: Option<String>,
}

impl SubscriptionUseCases {
    #[must_use]
    pub fn new(
        sub_repo: Arc<dyn SubscriptionRepository>,
        plan_repo: Arc<dyn PlanRepository>,
        gateway_repo: Arc<dyn GatewayConfigRepository>,
        idempotency_repo: Arc<dyn IdempotencyRepository>,
        gateways: PaymentGatewayRegistry,
        cipher: Arc<AesGcmSecretCipher>,
        default_mp_base_url: Option<String>,
    ) -> Self {
        Self {
            sub_repo,
            plan_repo,
            gateway_repo,
            idempotency_repo,
            gateways,
            cipher,
            default_mp_base_url,
        }
    }

    pub async fn create(
        &self,
        ctx: &TenantContext,
        cmd: CreateSubscriptionCommand,
        idempotency_key: Option<&str>,
    ) -> Result<Subscription, AppError> {
        require_billing_write(ctx)?;

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&cmd)?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different request payload".to_string(),
                    ));
                }
                let cached: Subscription =
                    serde_json::from_value(existing.response_body).map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached idempotent subscription: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let plan = self
            .plan_repo
            .find_by_id(ctx.tenant_id, cmd.plan_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription plan not found".to_string()))?;

        if !plan.is_active {
            return Err(AppError::Conflict(
                "Cannot create subscription for an inactive plan".to_string(),
            ));
        }

        if cmd.discount_amount_snapshot < 0 || cmd.discount_amount_snapshot > plan.amount {
            return Err(AppError::validation(
                "Invalid discount_amount_snapshot",
                [ValidationErrorDetail::new(
                    "discount_amount_snapshot",
                    "discount_amount_snapshot must be between 0 and plan amount",
                )],
            ));
        }

        let now = cmd.starts_at.unwrap_or_else(Utc::now);
        let trial_days = cmd.trial_days.unwrap_or(plan.trial_days);
        if trial_days < 0 {
            return Err(AppError::validation(
                "Invalid trial_days",
                [ValidationErrorDetail::new("trial_days", "must be >= 0")],
            ));
        }

        let (status, period_start, period_end) = if trial_days > 0 {
            (
                SubscriptionStatus::Trialing,
                now,
                now + Duration::days(i64::from(trial_days)),
            )
        } else {
            (
                SubscriptionStatus::Active,
                now,
                advance_billing_period(now, plan.billing_interval, plan.interval_count),
            )
        };

        let sub_id = Uuid::new_v4();
        let mut external_subscription_id: Option<String> = None;
        let mut metadata = cmd.metadata;

        if cmd.sync_with_gateway {
            let adapter = self.gateways.resolve(cmd.gateway_provider)?;
            let gw_cfg = self
                .gateway_repo
                .find_active_for_provider(ctx.tenant_id, cmd.gateway_provider, None)
                .await?;
            let creds = match gw_cfg {
                Some(ref cfg) => GatewayCredentials::decrypt_from_config(
                    cfg.environment,
                    &cfg.credentials_encrypted,
                    &self.cipher,
                    self.default_mp_base_url.clone(),
                )?,
                None if cmd.gateway_provider == GatewayProvider::Manual => GatewayCredentials {
                    environment: crate::domain::models::GatewayEnvironment::Production,
                    access_token: None,
                    webhook_secret: None,
                    api_base_url: None,
                    raw: serde_json::json!({}),
                },
                None => {
                    return Err(AppError::NotFound(format!(
                        "No active gateway configuration found for {}",
                        cmd.gateway_provider.as_str()
                    )));
                }
            };

            let currency = CurrencyCode::parse(&plan.currency)?;
            let net_charge = (plan.amount - cmd.discount_amount_snapshot).max(0);
            let gw_res = adapter
                .create_recurring_subscription(
                    &creds,
                    CreateProviderSubscriptionRequest {
                        subscription_id: sub_id,
                        plan_name: plan.name.clone(),
                        payer_email: cmd.payer_email,
                        billing_interval: plan.billing_interval,
                        interval_count: plan.interval_count,
                        amount_minor: net_charge,
                        currency,
                        back_url: cmd.back_url,
                        idempotency_key: idempotency_key.map(ToString::to_string),
                    },
                )
                .await?;

            external_subscription_id = Some(gw_res.external_subscription_id);
            if let Some(url) = gw_res.checkout_url {
                if let Some(obj) = metadata.as_object_mut() {
                    obj.insert("gateway_checkout_url".to_string(), serde_json::json!(url));
                }
            }
        }

        let sub = Subscription {
            id: sub_id,
            tenant_id: ctx.tenant_id,
            subscription_code: generate_subscription_code(now, sub_id),
            plan_id: plan.id,
            client_id: cmd.client_id,
            gateway_provider: cmd.gateway_provider,
            external_subscription_id,
            status,
            amount_snapshot: plan.amount,
            discount_amount_snapshot: cmd.discount_amount_snapshot,
            currency: plan.currency,
            minor_unit_decimals: plan.minor_unit_decimals,
            tax_rate_bps: plan.tax_rate_bps,
            tax_included: plan.tax_included,
            applied_offer_id: cmd.applied_offer_id,
            current_period_start: period_start,
            current_period_end: period_end,
            grace_period_ends_at: None,
            cancel_at_period_end: false,
            canceled_at: None,
            paused_at: None,
            metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created = self.sub_repo.create(ctx.tenant_id, &sub).await?;

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&created).map_err(|e| {
                AppError::InternalServerError(format!("Failed to serialize subscription: {e}"))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(created)
    }

    pub async fn get_by_id(&self, ctx: &TenantContext, id: Uuid) -> Result<Subscription, AppError> {
        require_billing_read(ctx)?;
        self.sub_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))
    }

    pub async fn search(
        &self,
        ctx: &TenantContext,
        criteria: Criteria,
    ) -> Result<(Vec<Subscription>, u64), AppError> {
        require_billing_read(ctx)?;
        self.sub_repo.search(ctx.tenant_id, &criteria).await
    }

    pub async fn pause(&self, ctx: &TenantContext, id: Uuid) -> Result<Subscription, AppError> {
        require_billing_write(ctx)?;
        let mut sub = self
            .sub_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))?;

        sub.status = sub.status.transition_to(SubscriptionStatus::Paused)?;
        sub.paused_at = Some(Utc::now());
        self.sub_repo.update(ctx.tenant_id, &sub).await
    }

    pub async fn resume(&self, ctx: &TenantContext, id: Uuid) -> Result<Subscription, AppError> {
        require_billing_write(ctx)?;
        let mut sub = self
            .sub_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))?;

        sub.status = sub.status.transition_to(SubscriptionStatus::Active)?;
        sub.paused_at = None;
        sub.grace_period_ends_at = None;
        self.sub_repo.update(ctx.tenant_id, &sub).await
    }

    pub async fn cancel(
        &self,
        ctx: &TenantContext,
        id: Uuid,
        cmd: CancelSubscriptionCommand,
    ) -> Result<Subscription, AppError> {
        require_billing_write(ctx)?;
        let mut sub = self
            .sub_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))?;

        if cmd.cancel_at_period_end {
            if matches!(
                sub.status,
                SubscriptionStatus::Canceled | SubscriptionStatus::Expired
            ) {
                return Err(AppError::Conflict(
                    "Subscription is already in a terminal state".to_string(),
                ));
            }
            sub.cancel_at_period_end = true;
        } else {
            sub.status = sub.status.transition_to(SubscriptionStatus::Canceled)?;
            sub.canceled_at = Some(Utc::now());
            sub.cancel_at_period_end = false;

            if let Some(ref ext_id) = sub.external_subscription_id {
                if let Ok(adapter) = self.gateways.resolve(sub.gateway_provider) {
                    if let Ok(Some(gw_cfg)) = self
                        .gateway_repo
                        .find_active_for_provider(ctx.tenant_id, sub.gateway_provider, None)
                        .await
                    {
                        if let Ok(creds) = GatewayCredentials::decrypt_from_config(
                            gw_cfg.environment,
                            &gw_cfg.credentials_encrypted,
                            &self.cipher,
                            self.default_mp_base_url.clone(),
                        ) {
                            let _ = adapter.cancel_recurring_subscription(&creds, ext_id).await;
                        }
                    }
                }
            }
        }

        if let Some(reason) = cmd.reason {
            if let Some(obj) = sub.metadata.as_object_mut() {
                obj.insert("cancellation_reason".to_string(), serde_json::json!(reason));
            }
        }

        self.sub_repo.update(ctx.tenant_id, &sub).await
    }

    /// Evaluates overdue customer subscriptions for the tenant:
    /// - `TRIALING`/`ACTIVE` past `current_period_end`:
    ///   - If `cancel_at_period_end = true` -> transitions to `CANCELED` (non-destructive).
    ///   - Otherwise -> transitions to `PAST_DUE` and sets `grace_period_ends_at` from the plan's `grace_period_days`.
    /// - `PAST_DUE` past `grace_period_ends_at` -> transitions to `EXPIRED` (non-destructive).
    pub async fn process_due(
        &self,
        ctx: &TenantContext,
        cmd: ProcessDueCommand,
    ) -> Result<ProcessDueResult, AppError> {
        require_billing_write(ctx)?;
        let now = cmd.as_of.unwrap_or_else(Utc::now);
        let due_subs = self
            .sub_repo
            .find_due_for_processing(ctx.tenant_id, now)
            .await?;

        let mut result = ProcessDueResult {
            evaluated: due_subs.len(),
            moved_to_past_due: 0,
            moved_to_expired: 0,
            moved_to_canceled: 0,
            notifications: Vec::new(),
        };

        for mut sub in due_subs {
            match sub.status {
                SubscriptionStatus::Trialing | SubscriptionStatus::Active => {
                    if sub.cancel_at_period_end {
                        sub.status = sub.status.transition_to(SubscriptionStatus::Canceled)?;
                        sub.canceled_at = Some(now);
                        let updated = self.sub_repo.update(ctx.tenant_id, &sub).await?;
                        result.moved_to_canceled += 1;
                        result
                            .notifications
                            .push(build_lifecycle_event("subscription.canceled", &updated));
                    } else {
                        let grace_days = self
                            .plan_repo
                            .find_by_id(ctx.tenant_id, sub.plan_id)
                            .await?
                            .map_or(3, |p| p.grace_period_days);
                        sub.status = sub.status.transition_to(SubscriptionStatus::PastDue)?;
                        sub.grace_period_ends_at =
                            Some(now + Duration::days(i64::from(grace_days)));
                        let updated = self.sub_repo.update(ctx.tenant_id, &sub).await?;
                        result.moved_to_past_due += 1;
                        result
                            .notifications
                            .push(build_lifecycle_event("subscription.past_due", &updated));
                    }
                }
                SubscriptionStatus::PastDue => {
                    sub.status = sub.status.transition_to(SubscriptionStatus::Expired)?;
                    let updated = self.sub_repo.update(ctx.tenant_id, &sub).await?;
                    result.moved_to_expired += 1;
                    result
                        .notifications
                        .push(build_lifecycle_event("subscription.expired", &updated));
                }
                _ => {}
            }
        }

        Ok(result)
    }

    /// Lists active/trialing customer subscriptions expiring within `within_days` (clamped 1..=90)
    /// as structured `SubscriptionLifecycleEvent` payloads ready for BFF -> future `email-api`.
    pub async fn list_expiring_soon(
        &self,
        ctx: &TenantContext,
        within_days: i64,
    ) -> Result<Vec<SubscriptionLifecycleEvent>, AppError> {
        require_billing_read(ctx)?;
        let clamped_days = within_days.clamp(1, 90);
        let now = Utc::now();
        let cutoff = now + Duration::days(clamped_days);
        let subs = self
            .sub_repo
            .find_expiring_soon(ctx.tenant_id, now, cutoff)
            .await?;

        Ok(subs
            .iter()
            .map(|sub| build_lifecycle_event("subscription.expiring_soon", sub))
            .collect())
    }
}

fn build_lifecycle_event(event_type: &str, sub: &Subscription) -> SubscriptionLifecycleEvent {
    SubscriptionLifecycleEvent {
        event_type: event_type.to_string(),
        tenant_id: sub.tenant_id,
        subscription_id: sub.id,
        client_id: Some(sub.client_id),
        status: sub.status.as_str().to_string(),
        current_period_end: sub.current_period_end,
        grace_period_ends_at: sub.grace_period_ends_at,
        amount: (sub.amount_snapshot - sub.discount_amount_snapshot).max(0),
        currency: sub.currency.clone(),
        minor_unit_decimals: sub.minor_unit_decimals,
    }
}
