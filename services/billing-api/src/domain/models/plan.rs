use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Billing cadence unit for recurring subscription plans.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BillingInterval {
    Day,
    Week,
    Month,
    Year,
}

impl BillingInterval {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Day => "DAY",
            Self::Week => "WEEK",
            Self::Month => "MONTH",
            Self::Year => "YEAR",
        }
    }

    /// Maps to Mercado Pago `frequency_type` (`days` or `months`).
    #[must_use]
    pub const fn to_mercadopago_frequency(&self, interval_count: i32) -> (i32, &'static str) {
        match self {
            Self::Day => (interval_count, "days"),
            Self::Week => (interval_count * 7, "days"),
            Self::Month => (interval_count, "months"),
            Self::Year => (interval_count * 12, "months"),
        }
    }
}

impl fmt::Display for BillingInterval {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for BillingInterval {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "DAY" => Ok(Self::Day),
            "WEEK" => Ok(Self::Week),
            "MONTH" => Ok(Self::Month),
            "YEAR" => Ok(Self::Year),
            other => Err(AppError::validation(
                "Invalid billing interval",
                [ValidationErrorDetail::new(
                    "billing_interval",
                    format!("Interval '{other}' is invalid. Expected DAY, WEEK, MONTH, or YEAR"),
                )],
            )),
        }
    }
}

/// Recurring subscription plan defined by a tenant (e.g. gym membership, clinic plan).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SubscriptionPlan {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub catalog_item_id: Option<Uuid>,
    pub code: String,
    pub name: String,
    pub description: Option<String>,
    pub billing_interval: BillingInterval,
    pub interval_count: i32,
    pub trial_days: i32,
    pub grace_period_days: i32,
    pub amount: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub tax_rate_bps: i32,
    pub tax_included: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}
