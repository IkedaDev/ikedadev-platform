use crate::domain::models::BillingInterval;
use chrono::{DateTime, Duration, Months, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::{
    calculate_line_monetary_breakdown, ensure_consistent_currency, CurrencyCode, MonetaryBreakdown,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

/// Input line item for creating an invoice with immutable snapshots.
///
/// Ready for `catalog-api` items (`source_item_id`, `source_variant_id`) and a future
/// `offers-api` (`discount_amount_snapshot`, `applied_offer_id`) with zero coupling.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct InvoiceItemInput {
    #[serde(default)]
    pub source_item_id: Option<Uuid>,
    #[serde(default)]
    pub source_variant_id: Option<Uuid>,
    #[serde(default)]
    pub applied_offer_id: Option<Uuid>,
    pub description_snapshot: String,
    #[serde(default)]
    pub sku_snapshot: Option<String>,
    #[serde(default = "default_quantity")]
    pub quantity: i32,
    pub unit_price_snapshot: i64,
    #[serde(default)]
    pub discount_amount_snapshot: i64,
    #[serde(default)]
    pub tax_rate_bps: i32,
    #[serde(default = "default_tax_included")]
    pub tax_included: bool,
    /// Optional per-line currency for explicit consistency validation against invoice currency.
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

const fn default_quantity() -> i32 {
    1
}

const fn default_tax_included() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalculatedInvoiceTotals {
    pub currency: CurrencyCode,
    pub minor_unit_decimals: i16,
    pub line_breakdowns: Vec<MonetaryBreakdown>,
    pub subtotal: i64,
    pub discount_total: i64,
    pub tax_total: i64,
    pub total_amount: i64,
}

/// Validates and calculates immutable monetary totals for an invoice in integer minor units.
pub fn calculate_invoice_totals(
    currency_raw: &str,
    items: &[InvoiceItemInput],
) -> Result<CalculatedInvoiceTotals, AppError> {
    if items.is_empty() {
        return Err(AppError::validation(
            "Invoice must contain at least one item",
            [ValidationErrorDetail::new(
                "items",
                "At least one invoice item is required",
            )],
        ));
    }

    let currency = CurrencyCode::parse(currency_raw)?;
    let item_currencies: Vec<Option<&str>> = items.iter().map(|i| i.currency.as_deref()).collect();
    ensure_consistent_currency(&currency, &item_currencies)?;

    let mut line_breakdowns = Vec::with_capacity(items.len());
    let mut subtotal: i128 = 0;
    let mut discount_total: i128 = 0;
    let mut tax_total: i128 = 0;
    let mut total_amount: i128 = 0;

    for (idx, item) in items.iter().enumerate() {
        if item.description_snapshot.trim().is_empty() {
            return Err(AppError::validation(
                "Invoice item description cannot be empty",
                [ValidationErrorDetail::new(
                    format!("items[{idx}].description_snapshot"),
                    "description_snapshot cannot be empty",
                )],
            ));
        }

        let breakdown = calculate_line_monetary_breakdown(
            item.unit_price_snapshot,
            item.quantity,
            item.discount_amount_snapshot,
            item.tax_rate_bps,
            item.tax_included,
        )?;

        subtotal = subtotal
            .checked_add(i128::from(breakdown.net_amount))
            .ok_or_else(|| AppError::BadRequest("Invoice subtotal overflow".to_string()))?;
        discount_total = discount_total
            .checked_add(i128::from(breakdown.discount_amount))
            .ok_or_else(|| AppError::BadRequest("Invoice discount total overflow".to_string()))?;
        tax_total = tax_total
            .checked_add(i128::from(breakdown.tax_amount))
            .ok_or_else(|| AppError::BadRequest("Invoice tax total overflow".to_string()))?;
        total_amount = total_amount
            .checked_add(i128::from(breakdown.gross_amount))
            .ok_or_else(|| AppError::BadRequest("Invoice total overflow".to_string()))?;

        line_breakdowns.push(breakdown);
    }

    Ok(CalculatedInvoiceTotals {
        minor_unit_decimals: currency.minor_unit_decimals(),
        currency,
        line_breakdowns,
        subtotal: i64::try_from(subtotal)
            .map_err(|_| AppError::BadRequest("Invoice subtotal exceeds i64".to_string()))?,
        discount_total: i64::try_from(discount_total)
            .map_err(|_| AppError::BadRequest("Invoice discount_total exceeds i64".to_string()))?,
        tax_total: i64::try_from(tax_total)
            .map_err(|_| AppError::BadRequest("Invoice tax_total exceeds i64".to_string()))?,
        total_amount: i64::try_from(total_amount)
            .map_err(|_| AppError::BadRequest("Invoice total_amount exceeds i64".to_string()))?,
    })
}

/// Advances a billing period timestamp according to `(interval, interval_count)`.
#[must_use]
pub fn advance_billing_period(
    start: DateTime<Utc>,
    interval: BillingInterval,
    interval_count: i32,
) -> DateTime<Utc> {
    let count = i64::from(interval_count.max(1));
    match interval {
        BillingInterval::Day => start + Duration::days(count),
        BillingInterval::Week => start + Duration::weeks(count),
        BillingInterval::Month => start
            .checked_add_months(Months::new(count as u32))
            .unwrap_or_else(|| start + Duration::days(30 * count)),
        BillingInterval::Year => start
            .checked_add_months(Months::new((count * 12) as u32))
            .unwrap_or_else(|| start + Duration::days(365 * count)),
    }
}

/// Generates a readable unique invoice number (e.g. `INV-20261206-A1B2C3D4`).
#[must_use]
pub fn generate_invoice_number(now: DateTime<Utc>, id: Uuid) -> String {
    let short = &id.simple().to_string()[..8].to_ascii_uppercase();
    format!("INV-{}-{short}", now.format("%Y%m%d"))
}

/// Generates a readable unique subscription code (e.g. `SUB-20261206-A1B2C3D4`).
#[must_use]
pub fn generate_subscription_code(now: DateTime<Utc>, id: Uuid) -> String {
    let short = &id.simple().to_string()[..8].to_ascii_uppercase();
    format!("SUB-{}-{short}", now.format("%Y%m%d"))
}

/// Computes a deterministic SHA-256 hex hash of a serializable request payload for idempotency checks.
pub fn hash_request_payload<T: Serialize>(payload: &T) -> Result<String, AppError> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|e| AppError::InternalServerError(format!("Failed to serialize payload: {e}")))?;
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::models::{InvoiceStatus, SubscriptionStatus};

    #[test]
    fn invoice_totals_multi_currency_clp_and_usd_with_discounts() {
        // CLP (0 decimals), tax_included = true, 19% VAT, 1_900 discount
        let clp = calculate_invoice_totals(
            "CLP",
            &[InvoiceItemInput {
                source_item_id: Some(Uuid::new_v4()),
                source_variant_id: None,
                applied_offer_id: Some(Uuid::new_v4()),
                description_snapshot: "Plan Mensual Gimnasio".to_string(),
                sku_snapshot: Some("GYM-M".to_string()),
                quantity: 1,
                unit_price_snapshot: 25_700,
                discount_amount_snapshot: 1_900,
                tax_rate_bps: 1900,
                tax_included: true,
                currency: Some("CLP".to_string()),
                metadata: None,
            }],
        )
        .unwrap();

        assert_eq!(clp.currency.as_str(), "CLP");
        assert_eq!(clp.minor_unit_decimals, 0);
        // 25_700 - 1_900 = 23_800 gross -> net = 20_000, tax = 3_800
        assert_eq!(clp.discount_total, 1_900);
        assert_eq!(clp.subtotal, 20_000);
        assert_eq!(clp.tax_total, 3_800);
        assert_eq!(clp.total_amount, 23_800);

        // USD (2 decimals), tax_included = false, 10% tax
        let usd = calculate_invoice_totals(
            "USD",
            &[InvoiceItemInput {
                source_item_id: None,
                source_variant_id: None,
                applied_offer_id: None,
                description_snapshot: "SaaS Pro Seat".to_string(),
                sku_snapshot: None,
                quantity: 2,
                unit_price_snapshot: 2_500,      // $25.00
                discount_amount_snapshot: 1_000, // $10.00 off
                tax_rate_bps: 1000,              // 10%
                tax_included: false,
                currency: Some("USD".to_string()),
                metadata: None,
            }],
        )
        .unwrap();

        assert_eq!(usd.currency.as_str(), "USD");
        assert_eq!(usd.minor_unit_decimals, 2);
        // 2 * 2500 - 1000 = 4000 net + 400 tax = 4400 gross ($44.00)
        assert_eq!(usd.subtotal, 4_000);
        assert_eq!(usd.discount_total, 1_000);
        assert_eq!(usd.tax_total, 400);
        assert_eq!(usd.total_amount, 4_400);
    }

    #[test]
    fn invoice_rejects_mixed_currencies() {
        let res = calculate_invoice_totals(
            "CLP",
            &[InvoiceItemInput {
                source_item_id: None,
                source_variant_id: None,
                applied_offer_id: None,
                description_snapshot: "USD Item in CLP Invoice".to_string(),
                sku_snapshot: None,
                quantity: 1,
                unit_price_snapshot: 1_000,
                discount_amount_snapshot: 0,
                tax_rate_bps: 0,
                tax_included: true,
                currency: Some("USD".to_string()),
                metadata: None,
            }],
        );
        assert!(res.is_err());
    }

    #[test]
    fn subscription_state_machine_invariants() {
        assert!(SubscriptionStatus::Trialing.can_transition_to(SubscriptionStatus::Active));
        assert!(SubscriptionStatus::Active.can_transition_to(SubscriptionStatus::PastDue));
        assert!(SubscriptionStatus::Active.can_transition_to(SubscriptionStatus::Paused));
        assert!(SubscriptionStatus::Paused.can_transition_to(SubscriptionStatus::Active));
        assert!(SubscriptionStatus::PastDue.can_transition_to(SubscriptionStatus::Expired));
        assert!(SubscriptionStatus::PastDue.can_transition_to(SubscriptionStatus::Active));
        assert!(!SubscriptionStatus::Canceled.can_transition_to(SubscriptionStatus::Active));
        assert!(!SubscriptionStatus::Expired.can_transition_to(SubscriptionStatus::Active));
    }

    #[test]
    fn invoice_state_machine_invariants() {
        assert!(InvoiceStatus::Draft.can_transition_to(InvoiceStatus::Open));
        assert!(InvoiceStatus::Open.can_transition_to(InvoiceStatus::Paid));
        assert!(InvoiceStatus::Open.can_transition_to(InvoiceStatus::Void));
        assert!(InvoiceStatus::Paid.can_transition_to(InvoiceStatus::PartiallyRefunded));
        assert!(InvoiceStatus::Paid.can_transition_to(InvoiceStatus::Refunded));
        assert!(!InvoiceStatus::Void.can_transition_to(InvoiceStatus::Paid));
        assert!(!InvoiceStatus::Refunded.can_transition_to(InvoiceStatus::Open));
    }
}
