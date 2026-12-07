use crate::application::rbac::{require_platform_admin, require_tenant_admin};
use crate::application::use_cases::platform_webhook_use_cases::PlatformWebhookUseCases;
use crate::domain::models::{
    BillingInterval, GatewayProvider, PlatformBillingMode, PlatformSubscription,
    PlatformSubscriptionStatus,
};
use crate::domain::repositories::PlatformSubscriptionRepository;
use crate::domain::services::advance_billing_period;
use chrono::{DateTime, Duration, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::{CurrencyCode, MAX_TAX_RATE_BPS};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreatePlatformSubscriptionCommand {
    /// Target tenant ID (defaults to caller's `tenant_id` if omitted).
    #[serde(default)]
    pub target_tenant_id: Option<Uuid>,
    pub plan_code: String,
    pub plan_name: String,
    #[serde(default = "default_platform_status")]
    pub status: PlatformSubscriptionStatus,
    #[serde(default = "default_interval")]
    pub billing_interval: BillingInterval,
    #[serde(default = "default_one")]
    pub interval_count: i32,
    pub amount: i64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub tax_rate_bps: i32,
    #[serde(default = "default_true")]
    pub tax_included: bool,
    #[serde(default = "default_provider")]
    pub gateway_provider: GatewayProvider,
    #[serde(default)]
    pub external_subscription_id: Option<String>,
    #[serde(default)]
    pub current_period_start: Option<DateTime<Utc>>,
    #[serde(default)]
    pub current_period_end: Option<DateTime<Utc>>,
    #[serde(default)]
    pub grace_period_ends_at: Option<DateTime<Utc>>,
    #[serde(default = "default_json_obj")]
    pub entitlements_snapshot: serde_json::Value,
    #[serde(default = "default_json_obj")]
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdatePlatformSubscriptionCommand {
    /// Target tenant ID (defaults to caller's `tenant_id` if omitted).
    #[serde(default)]
    pub target_tenant_id: Option<Uuid>,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub status: Option<PlatformSubscriptionStatus>,
    pub amount: Option<i64>,
    pub currency: Option<String>,
    pub tax_rate_bps: Option<i32>,
    pub tax_included: Option<bool>,
    pub external_subscription_id: Option<String>,
    pub current_period_start: Option<DateTime<Utc>>,
    pub current_period_end: Option<DateTime<Utc>>,
    pub grace_period_ends_at: Option<DateTime<Utc>>,
    pub entitlements_snapshot: Option<serde_json::Value>,
    pub metadata: Option<serde_json::Value>,
}

const fn default_platform_status() -> PlatformSubscriptionStatus {
    PlatformSubscriptionStatus::Active
}
const fn default_interval() -> BillingInterval {
    BillingInterval::Month
}
const fn default_one() -> i32 {
    1
}
fn default_currency() -> String {
    "USD".to_string()
}
const fn default_true() -> bool {
    true
}
const fn default_provider() -> GatewayProvider {
    GatewayProvider::MercadoPago
}
fn default_json_obj() -> serde_json::Value {
    serde_json::json!({})
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ProcessDuePlatformSubscriptionsCommand {
    /// Grace period in days when moving expired ACTIVE/TRIALING subscriptions to PAST_DUE (default 3, max 30).
    #[serde(default)]
    pub grace_period_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformSubscriptionDueTransition {
    pub subscription_id: Uuid,
    pub tenant_id: Uuid,
    pub plan_code: String,
    pub previous_status: PlatformSubscriptionStatus,
    pub new_status: PlatformSubscriptionStatus,
    pub event: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProcessDuePlatformSubscriptionsResult {
    pub evaluated: usize,
    pub transitioned_to_past_due: usize,
    pub transitioned_to_suspended: usize,
    pub skipped_protected_tenants: usize,
    pub transitions: Vec<PlatformSubscriptionDueTransition>,
}

pub struct PlatformSubscriptionUseCases {
    repo: Arc<dyn PlatformSubscriptionRepository>,
    webhook_uc: Arc<PlatformWebhookUseCases>,
    platform_collector_tenant_id: Option<Uuid>,
}

impl PlatformSubscriptionUseCases {
    #[must_use]
    pub fn new(
        repo: Arc<dyn PlatformSubscriptionRepository>,
        webhook_uc: Arc<PlatformWebhookUseCases>,
    ) -> Self {
        Self {
            repo,
            webhook_uc,
            platform_collector_tenant_id: None,
        }
    }

    #[must_use]
    pub fn with_collector_tenant_id(mut self, collector_tenant_id: Option<Uuid>) -> Self {
        self.platform_collector_tenant_id = collector_tenant_id;
        self
    }

    /// Reads the authenticated tenant's own active SaaS subscription to IkedaDev Platform.
    /// Restricted to `tenant:admin` or `platform:admin` and exempt from commercial `features.billing`.
    pub async fn get_current(&self, ctx: &TenantContext) -> Result<PlatformSubscription, AppError> {
        require_tenant_admin(ctx)?;
        self.repo.find_current(ctx.tenant_id).await?.ok_or_else(|| {
            AppError::NotFound("No platform subscription found for this tenant".to_string())
        })
    }

    /// Lists all tenants' current SaaS platform subscriptions (strictly `platform:admin`).
    pub async fn list_all(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<PlatformSubscription>, AppError> {
        require_platform_admin(ctx)?;
        self.repo.list_all().await
    }

    /// Reads any target tenant's SaaS subscription (strictly restricted to `platform:admin`).
    pub async fn get_by_tenant(
        &self,
        ctx: &TenantContext,
        target_tenant_id: Uuid,
    ) -> Result<PlatformSubscription, AppError> {
        require_platform_admin(ctx)?;
        self.repo
            .find_current(target_tenant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound("No platform subscription found for this tenant".to_string())
            })
    }

    /// Creates a SaaS platform subscription (strictly restricted to `platform:admin`).
    pub async fn create(
        &self,
        ctx: &TenantContext,
        cmd: CreatePlatformSubscriptionCommand,
    ) -> Result<PlatformSubscription, AppError> {
        require_platform_admin(ctx)?;

        if cmd.plan_code.trim().is_empty() || cmd.plan_name.trim().is_empty() {
            return Err(AppError::validation(
                "plan_code and plan_name are required",
                [ValidationErrorDetail::new(
                    "plan_code",
                    "plan_code and plan_name cannot be empty",
                )],
            ));
        }
        if cmd.amount < 0
            || cmd.interval_count <= 0
            || !(0..=MAX_TAX_RATE_BPS).contains(&cmd.tax_rate_bps)
        {
            return Err(AppError::validation(
                "Invalid platform subscription monetary parameters",
                [ValidationErrorDetail::new(
                    "amount",
                    "amount >= 0, interval_count > 0, tax_rate_bps in 0..=10000",
                )],
            ));
        }

        let currency = CurrencyCode::parse(&cmd.currency)?;
        let now = Utc::now();
        let period_start = cmd.current_period_start.unwrap_or(now);
        let period_end = cmd.current_period_end.unwrap_or_else(|| {
            advance_billing_period(period_start, cmd.billing_interval, cmd.interval_count)
        });
        if period_end <= period_start {
            return Err(AppError::validation(
                "Invalid billing period",
                [ValidationErrorDetail::new(
                    "current_period_end",
                    "current_period_end must be strictly after current_period_start",
                )],
            ));
        }

        let target_tenant = cmd.target_tenant_id.unwrap_or(ctx.tenant_id);
        let mut metadata = cmd.metadata;
        if let Some(obj) = metadata.as_object_mut() {
            obj.entry("collector_tenant_id".to_string())
                .or_insert_with(|| serde_json::Value::String(ctx.tenant_id.to_string()));
        }
        let sub = PlatformSubscription {
            id: Uuid::new_v4(),
            tenant_id: target_tenant,
            plan_code: cmd.plan_code.trim().to_string(),
            plan_name: cmd.plan_name.trim().to_string(),
            status: cmd.status,
            billing_interval: cmd.billing_interval,
            interval_count: cmd.interval_count,
            amount: cmd.amount,
            minor_unit_decimals: currency.minor_unit_decimals(),
            currency: currency.into_inner(),
            tax_rate_bps: cmd.tax_rate_bps,
            tax_included: cmd.tax_included,
            gateway_provider: cmd.gateway_provider,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_id: cmd.external_subscription_id,
            external_subscription_status: None,
            current_period_start: period_start,
            current_period_end: period_end,
            grace_period_ends_at: cmd.grace_period_ends_at,
            entitlements_snapshot: cmd.entitlements_snapshot,
            metadata,
            created_at: now,
            updated_at: now,
        };

        let created = self.repo.create(target_tenant, &sub).await?;

        if let Some(event_name) = status_change_event_name(None, created.status) {
            self.webhook_uc
                .dispatch_subscription_status_event(&created, None, event_name)
                .await;
        }

        Ok(created)
    }

    /// Updates a SaaS platform subscription (strictly restricted to `platform:admin`).
    pub async fn update(
        &self,
        ctx: &TenantContext,
        id: Uuid,
        cmd: UpdatePlatformSubscriptionCommand,
    ) -> Result<PlatformSubscription, AppError> {
        require_platform_admin(ctx)?;
        let target_tenant = cmd.target_tenant_id.unwrap_or(ctx.tenant_id);
        let mut existing = self
            .repo
            .find_by_id(target_tenant, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?;
        let previous_status = existing.status;

        if let Some(code) = cmd.plan_code {
            existing.plan_code = code.trim().to_string();
        }
        if let Some(name) = cmd.plan_name {
            existing.plan_name = name.trim().to_string();
        }
        if let Some(next_status) = cmd.status {
            existing.status = existing.status.transition_to(next_status)?;
        }
        if let Some(amount) = cmd.amount {
            if amount < 0 {
                return Err(AppError::validation(
                    "Invalid amount",
                    [ValidationErrorDetail::new("amount", "must be >= 0")],
                ));
            }
            existing.amount = amount;
        }
        if let Some(curr) = cmd.currency {
            let parsed = CurrencyCode::parse(&curr)?;
            existing.minor_unit_decimals = parsed.minor_unit_decimals();
            existing.currency = parsed.into_inner();
        }
        if let Some(tax) = cmd.tax_rate_bps {
            if !(0..=MAX_TAX_RATE_BPS).contains(&tax) {
                return Err(AppError::validation(
                    "Invalid tax_rate_bps",
                    [ValidationErrorDetail::new(
                        "tax_rate_bps",
                        "must be between 0 and 10000",
                    )],
                ));
            }
            existing.tax_rate_bps = tax;
        }
        if let Some(inc) = cmd.tax_included {
            existing.tax_included = inc;
        }
        if let Some(ext) = cmd.external_subscription_id {
            existing.external_subscription_id = Some(ext);
        }
        if let Some(start) = cmd.current_period_start {
            existing.current_period_start = start;
        }
        if let Some(end) = cmd.current_period_end {
            existing.current_period_end = end;
        }
        if existing.current_period_end <= existing.current_period_start {
            return Err(AppError::validation(
                "Invalid period",
                [ValidationErrorDetail::new(
                    "current_period_end",
                    "must be strictly after current_period_start",
                )],
            ));
        }
        if let Some(grace) = cmd.grace_period_ends_at {
            existing.grace_period_ends_at = Some(grace);
        }
        if let Some(ent) = cmd.entitlements_snapshot {
            existing.entitlements_snapshot = ent;
        }
        if let Some(meta) = cmd.metadata {
            existing.metadata = meta;
        }
        if let Some(obj) = existing.metadata.as_object_mut() {
            obj.entry("collector_tenant_id".to_string())
                .or_insert_with(|| serde_json::Value::String(ctx.tenant_id.to_string()));
        }

        let updated = self.repo.update(target_tenant, &existing).await?;

        if let Some(event_name) = status_change_event_name(Some(previous_status), updated.status) {
            self.webhook_uc
                .dispatch_subscription_status_event(&updated, Some(previous_status), event_name)
                .await;
        }

        Ok(updated)
    }

    /// Evaluates all SaaS platform subscriptions across tenants (strictly `platform:admin`,
    /// idempotent, non-destructive):
    /// - Expired `ACTIVE` / `TRIALING` -> `PAST_DUE` (with `grace_period_days`, default 3)
    ///   or directly `SUSPENDED` when `grace_period_days == 0`.
    /// - `PAST_DUE` whose `grace_period_ends_at` (or `current_period_end`) has elapsed -> `SUSPENDED`.
    /// - Never suspends the caller's own tenant or `PLATFORM_COLLECTOR_TENANT_ID`.
    /// - Dispatches signed `platform.subscription.past_due` / `platform.subscription.suspended`
    ///   webhooks (per-tenant hooks + global `BILLING_OUTBOUND_WEBHOOK_URL`).
    pub async fn process_due(
        &self,
        ctx: &TenantContext,
        cmd: ProcessDuePlatformSubscriptionsCommand,
    ) -> Result<ProcessDuePlatformSubscriptionsResult, AppError> {
        require_platform_admin(ctx)?;

        let grace_days = cmd.grace_period_days.unwrap_or(3);
        if !(0..=30).contains(&grace_days) {
            return Err(AppError::validation(
                "Invalid grace_period_days",
                [ValidationErrorDetail::new(
                    "grace_period_days",
                    "must be between 0 and 30",
                )],
            ));
        }

        let now = Utc::now();
        let all_subs = self.repo.list_all().await?;
        let evaluated = all_subs.len();
        let mut transitioned_to_past_due = 0usize;
        let mut transitioned_to_suspended = 0usize;
        let mut skipped_protected_tenants = 0usize;
        let mut transitions = Vec::new();

        for mut sub in all_subs {
            // Anti-self-suspension guardrail: never degrade the platform home/collector tenant
            if sub.tenant_id == ctx.tenant_id
                || self
                    .platform_collector_tenant_id
                    .is_some_and(|cid| cid == sub.tenant_id)
            {
                skipped_protected_tenants += 1;
                continue;
            }

            let previous_status = sub.status;
            let next_target = match sub.status {
                PlatformSubscriptionStatus::Active | PlatformSubscriptionStatus::Trialing
                    if sub.current_period_end <= now =>
                {
                    if grace_days == 0 {
                        sub.grace_period_ends_at = Some(now);
                        Some((
                            PlatformSubscriptionStatus::Suspended,
                            "platform.subscription.suspended",
                        ))
                    } else {
                        sub.grace_period_ends_at = Some(now + Duration::days(grace_days));
                        Some((
                            PlatformSubscriptionStatus::PastDue,
                            "platform.subscription.past_due",
                        ))
                    }
                }
                PlatformSubscriptionStatus::PastDue
                    if sub.grace_period_ends_at.unwrap_or(sub.current_period_end) <= now =>
                {
                    Some((
                        PlatformSubscriptionStatus::Suspended,
                        "platform.subscription.suspended",
                    ))
                }
                _ => None,
            };

            let Some((next_status, event_name)) = next_target else {
                continue;
            };

            sub.status = next_status;
            sub.updated_at = now;
            let updated = self.repo.update(sub.tenant_id, &sub).await?;

            match updated.status {
                PlatformSubscriptionStatus::PastDue => transitioned_to_past_due += 1,
                PlatformSubscriptionStatus::Suspended => transitioned_to_suspended += 1,
                _ => {}
            }

            self.webhook_uc
                .dispatch_subscription_status_event(&updated, Some(previous_status), event_name)
                .await;

            transitions.push(PlatformSubscriptionDueTransition {
                subscription_id: updated.id,
                tenant_id: updated.tenant_id,
                plan_code: updated.plan_code,
                previous_status,
                new_status: updated.status,
                event: event_name.to_string(),
            });
        }

        Ok(ProcessDuePlatformSubscriptionsResult {
            evaluated,
            transitioned_to_past_due,
            transitioned_to_suspended,
            skipped_protected_tenants,
            transitions,
        })
    }
}

fn status_change_event_name(
    previous: Option<PlatformSubscriptionStatus>,
    next: PlatformSubscriptionStatus,
) -> Option<&'static str> {
    if previous == Some(next) {
        return None;
    }
    match next {
        PlatformSubscriptionStatus::PastDue => Some("platform.subscription.past_due"),
        PlatformSubscriptionStatus::Suspended => Some("platform.subscription.suspended"),
        PlatformSubscriptionStatus::Canceled => Some("platform.subscription.canceled"),
        PlatformSubscriptionStatus::Active => match previous {
            Some(
                PlatformSubscriptionStatus::PastDue
                | PlatformSubscriptionStatus::Suspended
                | PlatformSubscriptionStatus::Trialing,
            ) => Some("platform.subscription.reactivated"),
            _ => None,
        },
        PlatformSubscriptionStatus::Trialing => None,
    }
}
