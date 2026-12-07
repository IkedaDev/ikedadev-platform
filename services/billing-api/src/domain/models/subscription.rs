use super::gateway::GatewayProvider;
use super::plan::BillingInterval;
use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Strict lifecycle state machine for tenant customer subscriptions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SubscriptionStatus {
    Trialing,
    Active,
    PastDue,
    Paused,
    Canceled,
    Expired,
}

impl SubscriptionStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Trialing => "TRIALING",
            Self::Active => "ACTIVE",
            Self::PastDue => "PAST_DUE",
            Self::Paused => "PAUSED",
            Self::Canceled => "CANCELED",
            Self::Expired => "EXPIRED",
        }
    }

    /// Validates allowed transitions in the customer subscription state machine:
    /// - `TRIALING` -> `ACTIVE`, `CANCELED`, `PAST_DUE`
    /// - `ACTIVE` -> `PAST_DUE`, `PAUSED`, `CANCELED`
    /// - `PAST_DUE` -> `ACTIVE`, `CANCELED`, `EXPIRED`
    /// - `PAUSED` -> `ACTIVE`, `CANCELED`
    /// - `CANCELED`, `EXPIRED` -> terminal (no outgoing transitions)
    #[must_use]
    pub const fn can_transition_to(&self, next: Self) -> bool {
        matches!(
            (self, next),
            (
                Self::Trialing,
                Self::Active | Self::Canceled | Self::PastDue
            ) | (Self::Active, Self::PastDue | Self::Paused | Self::Canceled)
                | (Self::PastDue, Self::Active | Self::Canceled | Self::Expired)
                | (Self::Paused, Self::Active | Self::Canceled)
        )
    }

    pub fn transition_to(&self, next: Self) -> Result<Self, AppError> {
        if self.can_transition_to(next) {
            Ok(next)
        } else {
            Err(AppError::Conflict(format!(
                "Invalid subscription status transition from {} to {}",
                self.as_str(),
                next.as_str()
            )))
        }
    }
}

impl fmt::Display for SubscriptionStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SubscriptionStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "TRIALING" => Ok(Self::Trialing),
            "ACTIVE" => Ok(Self::Active),
            "PAST_DUE" => Ok(Self::PastDue),
            "PAUSED" => Ok(Self::Paused),
            "CANCELED" => Ok(Self::Canceled),
            "EXPIRED" => Ok(Self::Expired),
            other => Err(AppError::validation(
                "Invalid subscription status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown subscription status '{other}'"),
                )],
            )),
        }
    }
}

/// Customer subscription belonging to a tenant (e.g., gym member subscription).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Subscription {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub subscription_code: String,
    pub plan_id: Uuid,
    pub client_id: Uuid,
    pub gateway_provider: GatewayProvider,
    pub external_subscription_id: Option<String>,
    pub status: SubscriptionStatus,
    pub amount_snapshot: i64,
    pub discount_amount_snapshot: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub tax_rate_bps: i32,
    pub tax_included: bool,
    pub applied_offer_id: Option<Uuid>,
    pub current_period_start: DateTime<Utc>,
    pub current_period_end: DateTime<Utc>,
    pub grace_period_ends_at: Option<DateTime<Utc>>,
    pub cancel_at_period_end: bool,
    pub canceled_at: Option<DateTime<Utc>>,
    pub paused_at: Option<DateTime<Utc>>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Lifecycle state machine for tenant SaaS subscriptions to IkedaDev Platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PlatformSubscriptionStatus {
    Trialing,
    Active,
    PastDue,
    Suspended,
    Canceled,
}

impl PlatformSubscriptionStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Trialing => "TRIALING",
            Self::Active => "ACTIVE",
            Self::PastDue => "PAST_DUE",
            Self::Suspended => "SUSPENDED",
            Self::Canceled => "CANCELED",
        }
    }

    #[must_use]
    pub const fn can_transition_to(&self, next: Self) -> bool {
        if (*self as u8) == (next as u8) {
            return true;
        }
        matches!(
            (self, next),
            (
                Self::Trialing,
                Self::Active | Self::PastDue | Self::Canceled
            ) | (
                Self::Active,
                Self::PastDue | Self::Suspended | Self::Canceled
            ) | (
                Self::PastDue,
                Self::Active | Self::Suspended | Self::Canceled
            ) | (Self::Suspended, Self::Active | Self::Canceled)
        )
    }

    pub fn transition_to(&self, next: Self) -> Result<Self, AppError> {
        if self.can_transition_to(next) {
            Ok(next)
        } else {
            Err(AppError::Conflict(format!(
                "Invalid platform subscription status transition from {} to {}",
                self.as_str(),
                next.as_str()
            )))
        }
    }
}

impl fmt::Display for PlatformSubscriptionStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for PlatformSubscriptionStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "TRIALING" => Ok(Self::Trialing),
            "ACTIVE" => Ok(Self::Active),
            "PAST_DUE" => Ok(Self::PastDue),
            "SUSPENDED" => Ok(Self::Suspended),
            "CANCELED" => Ok(Self::Canceled),
            other => Err(AppError::validation(
                "Invalid platform subscription status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown platform subscription status '{other}'"),
                )],
            )),
        }
    }
}

/// Provider-agnostic billing collection mode for SaaS platform subscriptions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PlatformBillingMode {
    #[default]
    Invoice,
    AutoRecurring,
}

impl PlatformBillingMode {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Invoice => "INVOICE",
            Self::AutoRecurring => "AUTO_RECURRING",
        }
    }
}

impl fmt::Display for PlatformBillingMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for PlatformBillingMode {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "INVOICE" => Ok(Self::Invoice),
            "AUTO_RECURRING" => Ok(Self::AutoRecurring),
            other => Err(AppError::validation(
                "Invalid platform billing mode",
                [ValidationErrorDetail::new(
                    "billing_mode",
                    format!("Unknown platform billing mode '{other}'"),
                )],
            )),
        }
    }
}

/// SaaS subscription of a tenant towards `ikedadev-platform` (strictly separated from tenant customer subscriptions).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformSubscription {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub plan_code: String,
    pub plan_name: String,
    pub status: PlatformSubscriptionStatus,
    pub billing_interval: BillingInterval,
    pub interval_count: i32,
    pub amount: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub tax_rate_bps: i32,
    pub tax_included: bool,
    pub gateway_provider: GatewayProvider,
    #[serde(default)]
    pub billing_mode: PlatformBillingMode,
    pub external_subscription_id: Option<String>,
    #[serde(default)]
    pub external_subscription_status: Option<String>,
    pub current_period_start: DateTime<Utc>,
    pub current_period_end: DateTime<Utc>,
    pub grace_period_ends_at: Option<DateTime<Utc>>,
    pub entitlements_snapshot: serde_json::Value,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}
