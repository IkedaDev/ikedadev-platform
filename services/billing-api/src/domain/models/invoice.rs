use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Strict lifecycle state machine for billing invoices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum InvoiceStatus {
    Draft,
    Open,
    PartiallyPaid,
    Paid,
    Void,
    Uncollectible,
    Refunded,
    PartiallyRefunded,
}

impl InvoiceStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "DRAFT",
            Self::Open => "OPEN",
            Self::PartiallyPaid => "PARTIALLY_PAID",
            Self::Paid => "PAID",
            Self::Void => "VOID",
            Self::Uncollectible => "UNCOLLECTIBLE",
            Self::Refunded => "REFUNDED",
            Self::PartiallyRefunded => "PARTIALLY_REFUNDED",
        }
    }

    /// Validates allowed transitions in the invoice state machine:
    /// - `DRAFT` -> `OPEN`, `VOID`
    /// - `OPEN` -> `PARTIALLY_PAID`, `PAID`, `VOID`, `UNCOLLECTIBLE`
    /// - `PARTIALLY_PAID` -> `PARTIALLY_PAID`, `PAID`, `REFUNDED`, `PARTIALLY_REFUNDED`
    ///   (`VOID` is forbidden once payments have been collected)
    /// - `PAID` -> `PAID`, `REFUNDED`, `PARTIALLY_REFUNDED`
    /// - `PARTIALLY_REFUNDED` -> `REFUNDED`, `PARTIALLY_REFUNDED`
    /// - `VOID`, `UNCOLLECTIBLE`, `REFUNDED` -> terminal
    #[must_use]
    pub const fn can_transition_to(&self, next: Self) -> bool {
        matches!(
            (self, next),
            (Self::Draft, Self::Open | Self::Void)
                | (
                    Self::Open,
                    Self::PartiallyPaid | Self::Paid | Self::Void | Self::Uncollectible
                )
                | (
                    Self::PartiallyPaid,
                    Self::PartiallyPaid | Self::Paid | Self::Refunded | Self::PartiallyRefunded
                )
                | (
                    Self::Paid,
                    Self::Paid | Self::Refunded | Self::PartiallyRefunded
                )
                | (
                    Self::PartiallyRefunded,
                    Self::Refunded | Self::PartiallyRefunded
                )
        )
    }

    /// Deterministic status resolution combining `total_amount`, `amount_paid`, and `amount_refunded`.
    #[must_use]
    pub const fn resolve_for_amounts(
        current: Self,
        total_amount: i64,
        amount_paid: i64,
        amount_refunded: i64,
    ) -> Self {
        if amount_refunded > 0 && amount_paid > 0 {
            if amount_refunded >= amount_paid {
                return Self::Refunded;
            }
            return Self::PartiallyRefunded;
        }
        if total_amount == 0 && matches!(current, Self::Open | Self::PartiallyPaid | Self::Paid) {
            return Self::Paid;
        }
        if amount_paid >= total_amount && total_amount > 0 {
            return Self::Paid;
        }
        if amount_paid > 0 {
            return Self::PartiallyPaid;
        }
        current
    }

    pub fn transition_to(&self, next: Self) -> Result<Self, AppError> {
        if self.can_transition_to(next) {
            Ok(next)
        } else {
            Err(AppError::Conflict(format!(
                "Invalid invoice status transition from {} to {}",
                self.as_str(),
                next.as_str()
            )))
        }
    }
}

impl fmt::Display for InvoiceStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for InvoiceStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "DRAFT" => Ok(Self::Draft),
            "OPEN" => Ok(Self::Open),
            "PARTIALLY_PAID" => Ok(Self::PartiallyPaid),
            "PAID" => Ok(Self::Paid),
            "VOID" => Ok(Self::Void),
            "UNCOLLECTIBLE" => Ok(Self::Uncollectible),
            "REFUNDED" => Ok(Self::Refunded),
            "PARTIALLY_REFUNDED" => Ok(Self::PartiallyRefunded),
            other => Err(AppError::validation(
                "Invalid invoice status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown invoice status '{other}'"),
                )],
            )),
        }
    }
}

/// Commercial invoice with frozen monetary snapshots and line items.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Invoice {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub invoice_number: String,
    pub client_id: Option<Uuid>,
    pub subscription_id: Option<Uuid>,
    pub platform_subscription_id: Option<Uuid>,
    pub booking_id: Option<Uuid>,
    pub status: InvoiceStatus,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub subtotal: i64,
    pub discount_total: i64,
    pub tax_total: i64,
    pub total_amount: i64,
    pub amount_paid: i64,
    pub amount_refunded: i64,
    pub due_at: Option<DateTime<Utc>>,
    pub paid_at: Option<DateTime<Utc>>,
    pub voided_at: Option<DateTime<Utc>>,
    pub notes: Option<String>,
    pub metadata: serde_json::Value,
    pub items: Vec<InvoiceItem>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

impl Invoice {
    /// Remaining unpaid balance in integer minor units (never negative).
    #[must_use]
    pub const fn amount_due(&self) -> i64 {
        let diff = self.total_amount.saturating_sub(self.amount_paid);
        if diff < 0 {
            0
        } else {
            diff
        }
    }
}

/// Frozen line item inside an invoice (ready for catalog-api items and future offers-api).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct InvoiceItem {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub invoice_id: Uuid,
    pub source_item_id: Option<Uuid>,
    pub source_variant_id: Option<Uuid>,
    pub applied_offer_id: Option<Uuid>,
    pub description_snapshot: String,
    pub sku_snapshot: Option<String>,
    pub quantity: i32,
    pub unit_price_snapshot: i64,
    pub discount_amount_snapshot: i64,
    pub tax_rate_bps: i32,
    pub tax_included: bool,
    pub line_subtotal: i64,
    pub line_tax: i64,
    pub line_total: i64,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
}
