use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Status of a persisted offer redemption in the ledger.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RedemptionStatus {
    Applied,
    Reversed,
}

impl RedemptionStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Applied => "APPLIED",
            Self::Reversed => "REVERSED",
        }
    }
}

impl fmt::Display for RedemptionStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for RedemptionStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "APPLIED" => Ok(Self::Applied),
            "REVERSED" => Ok(Self::Reversed),
            other => Err(AppError::validation(
                "Invalid redemption status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown redemption status '{other}'; expected APPLIED or REVERSED"),
                )],
            )),
        }
    }
}

/// Opaque domain reference type linked to a redemption.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RedemptionReferenceType {
    Invoice,
    Booking,
    Subscription,
    Order,
}

impl RedemptionReferenceType {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Invoice => "INVOICE",
            Self::Booking => "BOOKING",
            Self::Subscription => "SUBSCRIPTION",
            Self::Order => "ORDER",
        }
    }
}

impl fmt::Display for RedemptionReferenceType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for RedemptionReferenceType {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "INVOICE" => Ok(Self::Invoice),
            "BOOKING" => Ok(Self::Booking),
            "SUBSCRIPTION" => Ok(Self::Subscription),
            "ORDER" => Ok(Self::Order),
            other => Err(AppError::validation(
                "Invalid reference type",
                [ValidationErrorDetail::new(
                    "reference_type",
                    format!(
                        "Unknown reference_type '{other}'; expected INVOICE, BOOKING, SUBSCRIPTION or ORDER"
                    ),
                )],
            )),
        }
    }
}

/// Immutable (append-mostly) redemption ledger entry with monetary & condition snapshots.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct OfferRedemption {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub offer_id: Uuid,
    pub idempotency_key: String,
    pub client_id: Option<Uuid>,
    pub reference_type: RedemptionReferenceType,
    pub reference_id: Option<Uuid>,
    pub currency: String,
    pub discount_amount_snapshot: i64,
    pub subtotal_snapshot: i64,
    pub coupon_code_snapshot: Option<String>,
    pub evaluated_at: DateTime<Utc>,
    pub schedule_at: Option<DateTime<Utc>>,
    pub conditions_snapshot: serde_json::Value,
    pub status: RedemptionStatus,
    pub reversed_at: Option<DateTime<Utc>>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
}
