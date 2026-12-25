use super::gateway::GatewayProvider;
use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PaymentTransactionStatus {
    Pending,
    Authorized,
    Approved,
    Rejected,
    Canceled,
    Refunded,
    Chargeback,
}

impl PaymentTransactionStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::Authorized => "AUTHORIZED",
            Self::Approved => "APPROVED",
            Self::Rejected => "REJECTED",
            Self::Canceled => "CANCELED",
            Self::Refunded => "REFUNDED",
            Self::Chargeback => "CHARGEBACK",
        }
    }
}

impl fmt::Display for PaymentTransactionStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for PaymentTransactionStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "PENDING" | "IN_PROCESS" | "IN_MEDIATION" => Ok(Self::Pending),
            "AUTHORIZED" => Ok(Self::Authorized),
            "APPROVED" => Ok(Self::Approved),
            "REJECTED" => Ok(Self::Rejected),
            "CANCELED" | "CANCELLED" => Ok(Self::Canceled),
            "REFUNDED" => Ok(Self::Refunded),
            "CHARGEBACK" | "CHARGED_BACK" => Ok(Self::Chargeback),
            other => Err(AppError::validation(
                "Invalid payment transaction status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown payment transaction status '{other}'"),
                )],
            )),
        }
    }
}

/// Agnostic payment origin supporting gateways, offline manual tenders, and future vouchers/giftcards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PaymentSource {
    #[default]
    Gateway,
    Manual,
    Voucher,
    Giftcard,
    Credit,
}

impl PaymentSource {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Gateway => "GATEWAY",
            Self::Manual => "MANUAL",
            Self::Voucher => "VOUCHER",
            Self::Giftcard => "GIFTCARD",
            Self::Credit => "CREDIT",
        }
    }

    /// Validates coherence between `GatewayProvider` and `PaymentSource`:
    /// - External gateways (e.g. `MERCADOPAGO`) must use `GATEWAY`.
    /// - `MANUAL` provider must use `MANUAL`, `VOUCHER`, `GIFTCARD`, or `CREDIT`.
    pub fn validate_for_provider(self, provider: GatewayProvider) -> Result<(), AppError> {
        match (provider, self) {
            (GatewayProvider::Manual, Self::Gateway) => Err(AppError::validation(
                "Invalid payment_source for MANUAL provider",
                [ValidationErrorDetail::new(
                    "payment_source",
                    "Manual payments must use MANUAL, VOUCHER, GIFTCARD, or CREDIT",
                )],
            )),
            (p, src) if p != GatewayProvider::Manual && src != Self::Gateway => {
                Err(AppError::validation(
                    "Invalid payment_source for external payment gateway",
                    [ValidationErrorDetail::new(
                        "payment_source",
                        format!("Provider {} requires payment_source GATEWAY", p.as_str()),
                    )],
                ))
            }
            _ => Ok(()),
        }
    }
}

impl fmt::Display for PaymentSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for PaymentSource {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "GATEWAY" => Ok(Self::Gateway),
            "MANUAL" => Ok(Self::Manual),
            "VOUCHER" => Ok(Self::Voucher),
            "GIFTCARD" => Ok(Self::Giftcard),
            "CREDIT" => Ok(Self::Credit),
            other => Err(AppError::validation(
                "Invalid payment source",
                [ValidationErrorDetail::new(
                    "payment_source",
                    format!("Unknown payment source '{other}'"),
                )],
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PaymentTransaction {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub invoice_id: Uuid,
    pub gateway_provider: GatewayProvider,
    #[serde(default)]
    pub payment_source: PaymentSource,
    pub external_payment_id: Option<String>,
    pub external_preference_id: Option<String>,
    pub checkout_url: Option<String>,
    pub status: PaymentTransactionStatus,
    pub amount: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub payment_method_type: Option<String>,
    #[serde(default)]
    pub reference: Option<String>,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub raw_provider_payload: serde_json::Value,
    pub processed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Multi-currency financial summary row for tenant end-customer billing (excludes SaaS platform invoices).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CurrencyBillingSummary {
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub collected_in_period: i64,
    pub pending_amount: i64,
    pub overdue_amount: i64,
    pub open_invoices_count: i64,
    pub partially_paid_invoices_count: i64,
    pub paid_invoices_count: i64,
    pub overdue_invoices_count: i64,
    pub active_subscriptions_count: i64,
    pub past_due_subscriptions_count: i64,
}

/// Financial KPI summary grouped by currency for a calendar month (`YYYY-MM`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct BillingSummary {
    pub period: String,
    pub period_start: DateTime<Utc>,
    pub period_end: DateTime<Utc>,
    pub currencies: Vec<CurrencyBillingSummary>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RefundStatus {
    Pending,
    Approved,
    Rejected,
}

impl RefundStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::Approved => "APPROVED",
            Self::Rejected => "REJECTED",
        }
    }
}

impl fmt::Display for RefundStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for RefundStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "PENDING" => Ok(Self::Pending),
            "APPROVED" => Ok(Self::Approved),
            "REJECTED" => Ok(Self::Rejected),
            other => Err(AppError::validation(
                "Invalid refund status",
                [ValidationErrorDetail::new(
                    "status",
                    format!("Unknown refund status '{other}'"),
                )],
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PaymentRefund {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub payment_transaction_id: Uuid,
    pub external_refund_id: Option<String>,
    pub amount: i64,
    pub currency: String,
    pub minor_unit_decimals: i16,
    pub reason: Option<String>,
    pub status: RefundStatus,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WebhookProcessingStatus {
    Received,
    Processed,
    Ignored,
    Failed,
}

impl WebhookProcessingStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Received => "RECEIVED",
            Self::Processed => "PROCESSED",
            Self::Ignored => "IGNORED",
            Self::Failed => "FAILED",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct GatewayWebhookEvent {
    pub id: Uuid,
    pub tenant_id: Option<Uuid>,
    pub provider: GatewayProvider,
    pub provider_event_id: String,
    pub event_type: String,
    pub signature_valid: bool,
    pub processing_status: WebhookProcessingStatus,
    pub payload: serde_json::Value,
    pub error_message: Option<String>,
    pub received_at: DateTime<Utc>,
    pub processed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct IdempotencyRecord {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub idempotency_key: String,
    pub request_hash: String,
    pub response_status: i16,
    pub response_body: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

/// Minimal pre-RLS context returned by `resolve_billing_webhook_context`.
#[derive(Debug, Clone)]
pub struct ResolvedWebhookContext {
    pub tenant_id: Uuid,
    pub invoice_id: Option<Uuid>,
    pub subscription_id: Option<Uuid>,
    pub platform_subscription_id: Option<Uuid>,
}
