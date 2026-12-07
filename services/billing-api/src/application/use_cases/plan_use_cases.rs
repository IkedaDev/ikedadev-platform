use crate::application::rbac::{require_billing_read, require_billing_write};
use crate::domain::models::{BillingInterval, SubscriptionPlan};
use crate::domain::repositories::PlanRepository;
use chrono::Utc;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::{CurrencyCode, MAX_TAX_RATE_BPS};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreatePlanCommand {
    #[serde(default)]
    pub catalog_item_id: Option<Uuid>,
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub billing_interval: BillingInterval,
    #[serde(default = "default_one")]
    pub interval_count: i32,
    #[serde(default)]
    pub trial_days: i32,
    #[serde(default = "default_grace")]
    pub grace_period_days: i32,
    pub amount: i64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub tax_rate_bps: i32,
    #[serde(default = "default_true")]
    pub tax_included: bool,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default = "default_json_obj")]
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdatePlanCommand {
    pub name: Option<String>,
    pub description: Option<String>,
    pub trial_days: Option<i32>,
    pub grace_period_days: Option<i32>,
    pub amount: Option<i64>,
    pub currency: Option<String>,
    pub tax_rate_bps: Option<i32>,
    pub tax_included: Option<bool>,
    pub is_active: Option<bool>,
    pub metadata: Option<serde_json::Value>,
}

const fn default_one() -> i32 {
    1
}
const fn default_grace() -> i32 {
    3
}
fn default_currency() -> String {
    "CLP".to_string()
}
const fn default_true() -> bool {
    true
}
fn default_json_obj() -> serde_json::Value {
    serde_json::json!({})
}

pub struct PlanUseCases {
    repo: Arc<dyn PlanRepository>,
}

impl PlanUseCases {
    #[must_use]
    pub fn new(repo: Arc<dyn PlanRepository>) -> Self {
        Self { repo }
    }

    pub async fn create(
        &self,
        ctx: &TenantContext,
        cmd: CreatePlanCommand,
    ) -> Result<SubscriptionPlan, AppError> {
        require_billing_write(ctx)?;

        if cmd.code.trim().is_empty() || cmd.name.trim().is_empty() {
            return Err(AppError::validation(
                "Plan code and name are required",
                [ValidationErrorDetail::new(
                    "code",
                    "code and name cannot be empty",
                )],
            ));
        }
        if cmd.interval_count <= 0
            || cmd.trial_days < 0
            || cmd.grace_period_days < 0
            || cmd.amount < 0
        {
            return Err(AppError::validation(
                "Invalid plan numeric parameters",
                [ValidationErrorDetail::new(
                    "amount",
                    "interval_count must be > 0; trial_days, grace_period_days, and amount must be >= 0",
                )],
            ));
        }
        if !(0..=MAX_TAX_RATE_BPS).contains(&cmd.tax_rate_bps) {
            return Err(AppError::validation(
                "Invalid tax_rate_bps",
                [ValidationErrorDetail::new(
                    "tax_rate_bps",
                    "tax_rate_bps must be between 0 and 10000",
                )],
            ));
        }

        let currency = CurrencyCode::parse(&cmd.currency)?;
        let now = Utc::now();

        let plan = SubscriptionPlan {
            id: Uuid::new_v4(),
            tenant_id: ctx.tenant_id,
            catalog_item_id: cmd.catalog_item_id,
            code: cmd.code.trim().to_string(),
            name: cmd.name.trim().to_string(),
            description: cmd.description,
            billing_interval: cmd.billing_interval,
            interval_count: cmd.interval_count,
            trial_days: cmd.trial_days,
            grace_period_days: cmd.grace_period_days,
            amount: cmd.amount,
            minor_unit_decimals: currency.minor_unit_decimals(),
            currency: currency.into_inner(),
            tax_rate_bps: cmd.tax_rate_bps,
            tax_included: cmd.tax_included,
            is_active: cmd.is_active,
            metadata: cmd.metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        self.repo.create(ctx.tenant_id, &plan).await
    }

    pub async fn list(&self, ctx: &TenantContext) -> Result<Vec<SubscriptionPlan>, AppError> {
        require_billing_read(ctx)?;
        self.repo.list(ctx.tenant_id).await
    }

    pub async fn update(
        &self,
        ctx: &TenantContext,
        id: Uuid,
        cmd: UpdatePlanCommand,
    ) -> Result<SubscriptionPlan, AppError> {
        require_billing_write(ctx)?;
        let mut existing = self
            .repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Subscription plan not found".to_string()))?;

        if let Some(name) = cmd.name {
            if name.trim().is_empty() {
                return Err(AppError::validation(
                    "Plan name cannot be empty",
                    [ValidationErrorDetail::new("name", "name cannot be empty")],
                ));
            }
            existing.name = name.trim().to_string();
        }
        if let Some(desc) = cmd.description {
            existing.description = Some(desc);
        }
        if let Some(trial) = cmd.trial_days {
            if trial < 0 {
                return Err(AppError::validation(
                    "Invalid trial_days",
                    [ValidationErrorDetail::new("trial_days", "must be >= 0")],
                ));
            }
            existing.trial_days = trial;
        }
        if let Some(grace) = cmd.grace_period_days {
            if grace < 0 {
                return Err(AppError::validation(
                    "Invalid grace_period_days",
                    [ValidationErrorDetail::new(
                        "grace_period_days",
                        "must be >= 0",
                    )],
                ));
            }
            existing.grace_period_days = grace;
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
        if let Some(tax_inc) = cmd.tax_included {
            existing.tax_included = tax_inc;
        }
        if let Some(active) = cmd.is_active {
            existing.is_active = active;
        }
        if let Some(meta) = cmd.metadata {
            existing.metadata = meta;
        }

        self.repo.update(ctx.tenant_id, &existing).await
    }

    pub async fn delete(&self, ctx: &TenantContext, id: Uuid) -> Result<(), AppError> {
        require_billing_write(ctx)?;
        let deleted = self.repo.soft_delete(ctx.tenant_id, id).await?;
        if !deleted {
            return Err(AppError::NotFound(
                "Subscription plan not found".to_string(),
            ));
        }
        Ok(())
    }
}
