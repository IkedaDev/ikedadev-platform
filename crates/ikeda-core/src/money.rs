//! # Multi-Currency & Integer Monetary Arithmetic
//!
//! Shared ISO 4217 currency validation, minor-unit metadata, and overflow-safe
//! integer arithmetic (`i64` minor units with `i128` intermediates) for
//! `billing-api`, `catalog-api`, `bookings-api`, and future commercial services.
//!
//! Floating-point types (`f32`/`f64`) are intentionally forbidden for monetary values.

use crate::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use utoipa::ToSchema;

/// Basis points representing 100.00% (`10_000` bps).
pub const BASIS_POINTS_SCALE: i128 = 10_000;

/// Maximum allowed tax rate in basis points (`10_000` = 100%).
pub const MAX_TAX_RATE_BPS: i32 = 10_000;

/// Validated, normalized 3-letter uppercase ISO 4217 currency code (e.g. `CLP`, `USD`, `ARS`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(try_from = "String", into = "String")]
pub struct CurrencyCode(String);

impl CurrencyCode {
    /// Parses and normalizes an ISO 4217 currency code (trims whitespace and uppercases).
    ///
    /// Accepts any valid 3-letter ASCII alphabetic code (e.g. `CLP`, `USD`, `ARS`, `EUR`,
    /// `BRL`, `MXN`, `PEN`, `COP`, etc.).
    pub fn parse(raw: &str) -> Result<Self, AppError> {
        let normalized = raw.trim().to_ascii_uppercase();
        Self::parse_strict(&normalized)
    }

    /// Strictly validates an already-uppercase 3-letter ASCII ISO 4217 currency code
    /// without implicit case normalization.
    pub fn parse_strict(raw: &str) -> Result<Self, AppError> {
        let trimmed = raw.trim();
        if trimmed.len() != 3 || !trimmed.bytes().all(|b| b.is_ascii_uppercase()) {
            return Err(AppError::validation(
                "Invalid currency code",
                [ValidationErrorDetail::new(
                    "currency",
                    format!(
                        "Currency must be a 3-letter uppercase ISO 4217 code (e.g. CLP, USD, ARS, EUR; got '{trimmed}')"
                    ),
                )],
            ));
        }
        Ok(Self(trimmed.to_string()))
    }

    /// Returns the underlying 3-letter uppercase code slice.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Consumes the wrapper and returns the inner `String`.
    #[must_use]
    pub fn into_inner(self) -> String {
        self.0
    }

    /// Returns the ISO 4217 minor unit exponent (`minor_unit_decimals`) for this currency.
    ///
    /// - 0 decimals: `CLP`, `JPY`, `KRW`, `PYG`, `VND`, `XAF`, `XOF`, `ISK`, `UGX`, `RWF`, `GNF`, `BIF`, `DJF`, `KMF`, `VUV`, `XPF`
    /// - 3 decimals: `BHD`, `IQD`, `JOD`, `KWD`, `LYD`, `OMR`, `TND`
    /// - 2 decimals (default ISO standard): `USD`, `ARS`, `EUR`, `BRL`, `MXN`, `PEN`, `COP`, `UYU`, `GBP`, etc.
    #[must_use]
    pub fn minor_unit_decimals(&self) -> i16 {
        minor_unit_decimals_for(&self.0)
    }

    /// Converts an integer minor-unit amount into a decimal `f64` ONLY for external
    /// payment-gateway wire payloads (such as Mercado Pago REST JSON) that require
    /// major-unit decimal numbers. Never use the returned value for internal accounting.
    #[must_use]
    pub fn to_gateway_major_amount(&self, minor_units: i64) -> f64 {
        let decimals = self.minor_unit_decimals();
        match decimals {
            0 => minor_units as f64,
            2 => (minor_units as f64) / 100.0,
            3 => (minor_units as f64) / 1000.0,
            d if d > 0 => (minor_units as f64) / 10_f64.powi(i32::from(d)),
            _ => minor_units as f64,
        }
    }

    /// Converts a gateway major-unit decimal amount back into minor units using
    /// deterministic half-away-from-zero rounding.
    pub fn from_gateway_major_amount(&self, major_amount: f64) -> Result<i64, AppError> {
        if !major_amount.is_finite() || major_amount < 0.0 {
            return Err(AppError::validation(
                "Invalid monetary amount from gateway",
                [ValidationErrorDetail::new(
                    "amount",
                    "Gateway amount must be a finite non-negative number",
                )],
            ));
        }
        let scale = match self.minor_unit_decimals() {
            0 => 1.0,
            2 => 100.0,
            3 => 1000.0,
            d if d > 0 => 10_f64.powi(i32::from(d)),
            _ => 1.0,
        };
        let scaled = (major_amount * scale).round();
        if scaled >= (i64::MAX as f64) {
            return Err(AppError::BadRequest(
                "Gateway monetary amount exceeds i64 capacity".to_string(),
            ));
        }
        Ok(scaled as i64)
    }
}

impl Default for CurrencyCode {
    fn default() -> Self {
        Self("CLP".to_string())
    }
}

impl fmt::Display for CurrencyCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for CurrencyCode {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value)
    }
}

impl From<CurrencyCode> for String {
    fn from(code: CurrencyCode) -> Self {
        code.0
    }
}

/// Returns the ISO 4217 minor-unit decimal places for a normalized 3-letter currency code.
#[must_use]
pub fn minor_unit_decimals_for(code: &str) -> i16 {
    match code {
        "BIF" | "CLP" | "DJF" | "GNF" | "ISK" | "JPY" | "KMF" | "KRW" | "PYG" | "RWF" | "UGX"
        | "VND" | "VUV" | "XAF" | "XOF" | "XPF" => 0,
        "BHD" | "IQD" | "JOD" | "KWD" | "LYD" | "OMR" | "TND" => 3,
        _ => 2,
    }
}

/// Validates that all item currencies in a single commercial document match the document currency.
pub fn ensure_consistent_currency(
    document_currency: &CurrencyCode,
    item_currencies: &[Option<&str>],
) -> Result<(), AppError> {
    for (idx, maybe_code) in item_currencies.iter().enumerate() {
        if let Some(raw) = maybe_code {
            let parsed = CurrencyCode::parse(raw)?;
            if parsed != *document_currency {
                return Err(AppError::validation(
                    "Mixed currencies are not allowed within the same commercial document",
                    [ValidationErrorDetail::new(
                        format!("items[{idx}].currency"),
                        format!(
                            "Expected document currency '{}' but got '{}'",
                            document_currency.as_str(),
                            parsed.as_str()
                        ),
                    )],
                ));
            }
        }
    }
    Ok(())
}

/// Computed integer breakdown for a single commercial line item or subscription charge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MonetaryBreakdown {
    /// Pre-tax net amount after applying line discount (minor units).
    pub net_amount: i64,
    /// Tax amount in minor units.
    pub tax_amount: i64,
    /// Final gross amount payable (`net_amount + tax_amount`, minor units).
    pub gross_amount: i64,
    /// Applied line discount in minor units.
    pub discount_amount: i64,
}

/// Validates and calculates a line item's `(net_amount, tax_amount, gross_amount)` using
/// pure `i128` integer arithmetic with deterministic half-up rounding.
///
/// - `unit_price`: price per unit in minor currency units (`>= 0`).
/// - `quantity`: number of units (`> 0`).
/// - `discount_amount`: total discount applied to the line in minor units (`0 <= discount <= unit_price * quantity`).
/// - `tax_rate_bps`: tax rate in basis points (`0..=10000`, e.g. `1900` = 19% VAT).
/// - `tax_included`: if `true`, `unit_price * quantity - discount_amount` already includes tax
///   and tax is extracted; if `false`, tax is added on top of the discounted net base.
pub fn calculate_line_monetary_breakdown(
    unit_price: i64,
    quantity: i32,
    discount_amount: i64,
    tax_rate_bps: i32,
    tax_included: bool,
) -> Result<MonetaryBreakdown, AppError> {
    if unit_price < 0 {
        return Err(AppError::validation(
            "Invalid unit price",
            [ValidationErrorDetail::new(
                "unit_price_snapshot",
                "unit_price_snapshot must be >= 0",
            )],
        ));
    }
    if quantity <= 0 {
        return Err(AppError::validation(
            "Invalid quantity",
            [ValidationErrorDetail::new(
                "quantity",
                "quantity must be > 0",
            )],
        ));
    }
    if discount_amount < 0 {
        return Err(AppError::validation(
            "Invalid discount amount",
            [ValidationErrorDetail::new(
                "discount_amount_snapshot",
                "discount_amount_snapshot must be >= 0",
            )],
        ));
    }
    if !(0..=MAX_TAX_RATE_BPS).contains(&tax_rate_bps) {
        return Err(AppError::validation(
            "Invalid tax rate",
            [ValidationErrorDetail::new(
                "tax_rate_bps",
                "tax_rate_bps must be between 0 and 10000",
            )],
        ));
    }

    let raw_total = i128::from(unit_price)
        .checked_mul(i128::from(quantity))
        .ok_or_else(|| AppError::BadRequest("Monetary line total overflow".to_string()))?;

    let discount = i128::from(discount_amount);
    if discount > raw_total {
        return Err(AppError::validation(
            "Discount exceeds line amount",
            [ValidationErrorDetail::new(
                "discount_amount_snapshot",
                "discount_amount_snapshot cannot exceed unit_price_snapshot * quantity",
            )],
        ));
    }

    let discounted_base = raw_total - discount;
    let (net, tax, gross) = calculate_tax_on_amount(discounted_base, tax_rate_bps, tax_included)?;

    Ok(MonetaryBreakdown {
        net_amount: i64::try_from(net)
            .map_err(|_| AppError::BadRequest("Net amount overflow".to_string()))?,
        tax_amount: i64::try_from(tax)
            .map_err(|_| AppError::BadRequest("Tax amount overflow".to_string()))?,
        gross_amount: i64::try_from(gross)
            .map_err(|_| AppError::BadRequest("Gross amount overflow".to_string()))?,
        discount_amount,
    })
}

/// Computes `(net_amount, tax_amount, gross_amount)` for a non-negative `amount` in `i128` minor units
/// with deterministic half-up integer rounding.
pub fn calculate_tax_on_amount(
    amount: i128,
    tax_rate_bps: i32,
    tax_included: bool,
) -> Result<(i128, i128, i128), AppError> {
    if amount < 0 {
        return Err(AppError::BadRequest(
            "Monetary amount cannot be negative".to_string(),
        ));
    }
    if !(0..=MAX_TAX_RATE_BPS).contains(&tax_rate_bps) {
        return Err(AppError::validation(
            "Invalid tax rate",
            [ValidationErrorDetail::new(
                "tax_rate_bps",
                "tax_rate_bps must be between 0 and 10000",
            )],
        ));
    }

    let rate = i128::from(tax_rate_bps);
    if rate == 0 || amount == 0 {
        return Ok((amount, 0, amount));
    }

    if tax_included {
        let denom = BASIS_POINTS_SCALE + rate;
        let numerator = amount
            .checked_mul(BASIS_POINTS_SCALE)
            .and_then(|v| v.checked_add(denom / 2))
            .ok_or_else(|| AppError::BadRequest("Tax extraction overflow".to_string()))?;
        let net = numerator / denom;
        let tax = amount - net;
        Ok((net, tax, amount))
    } else {
        let numerator = amount
            .checked_mul(rate)
            .and_then(|v| v.checked_add(BASIS_POINTS_SCALE / 2))
            .ok_or_else(|| AppError::BadRequest("Tax addition overflow".to_string()))?;
        let tax = numerator / BASIS_POINTS_SCALE;
        let gross = amount
            .checked_add(tax)
            .ok_or_else(|| AppError::BadRequest("Gross amount overflow".to_string()))?;
        Ok((amount, tax, gross))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn currency_parsing_and_minor_unit_decimals() {
        let clp = CurrencyCode::parse(" clp ").unwrap();
        assert_eq!(clp.as_str(), "CLP");
        assert_eq!(clp.minor_unit_decimals(), 0);
        assert_eq!(clp.to_gateway_major_amount(25_000), 25_000.0);
        assert_eq!(clp.from_gateway_major_amount(25_000.0).unwrap(), 25_000);

        let usd = CurrencyCode::parse("usd").unwrap();
        assert_eq!(usd.as_str(), "USD");
        assert_eq!(usd.minor_unit_decimals(), 2);
        assert_eq!(usd.to_gateway_major_amount(1_999), 19.99);
        assert_eq!(usd.from_gateway_major_amount(19.99).unwrap(), 1_999);

        let ars = CurrencyCode::parse("ARS").unwrap();
        assert_eq!(ars.minor_unit_decimals(), 2);
        assert_eq!(ars.to_gateway_major_amount(150_050), 1500.50);

        assert_eq!(CurrencyCode::parse("EUR").unwrap().minor_unit_decimals(), 2);
        assert_eq!(CurrencyCode::parse("BRL").unwrap().minor_unit_decimals(), 2);
        assert_eq!(CurrencyCode::parse("MXN").unwrap().minor_unit_decimals(), 2);
        assert_eq!(CurrencyCode::parse("PEN").unwrap().minor_unit_decimals(), 2);
        assert_eq!(CurrencyCode::parse("COP").unwrap().minor_unit_decimals(), 2);
        assert_eq!(CurrencyCode::parse("KWD").unwrap().minor_unit_decimals(), 3);

        assert!(CurrencyCode::parse("US").is_err());
        assert!(CurrencyCode::parse("123").is_err());
        assert!(CurrencyCode::parse("US$").is_err());
        assert!(CurrencyCode::parse_strict("clp").is_err());
    }

    #[test]
    fn line_calculation_tax_included_and_excluded_with_discounts() {
        // 11_900 CLP with 19% VAT included -> net 10_000, tax 1_900, gross 11_900
        let clp_inc = calculate_line_monetary_breakdown(11_900, 1, 0, 1900, true).unwrap();
        assert_eq!(clp_inc.net_amount, 10_000);
        assert_eq!(clp_inc.tax_amount, 1_900);
        assert_eq!(clp_inc.gross_amount, 11_900);

        // 2 * $10.00 USD (2000 cents) - $5.00 discount (500 cents) = $15.00 net + 10% tax = $16.50
        let usd_exc = calculate_line_monetary_breakdown(1_000, 2, 500, 1000, false).unwrap();
        assert_eq!(usd_exc.net_amount, 1_500);
        assert_eq!(usd_exc.tax_amount, 150);
        assert_eq!(usd_exc.gross_amount, 1_650);
        assert_eq!(usd_exc.discount_amount, 500);

        // Discount exceeding line total must fail
        assert!(calculate_line_monetary_breakdown(1_000, 1, 1_001, 0, true).is_err());
        // Invalid tax rate must fail
        assert!(calculate_line_monetary_breakdown(1_000, 1, 0, 10_001, true).is_err());
    }

    #[test]
    fn consistent_currency_validation_rejects_mixed_currencies() {
        let clp = CurrencyCode::parse("CLP").unwrap();
        assert!(ensure_consistent_currency(&clp, &[Some("CLP"), Some("clp"), None]).is_ok());
        assert!(ensure_consistent_currency(&clp, &[Some("CLP"), Some("USD")]).is_err());
    }
}
