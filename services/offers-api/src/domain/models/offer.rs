use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum serialized byte length for `conditions` JSONB payload (8 KiB).
pub const MAX_CONDITIONS_JSON_BYTES: usize = 8 * 1024;

/// Maximum number of time windows allowed in `conditions.schedule.windows`.
pub const MAX_SCHEDULE_WINDOWS: usize = 28;

/// Maximum number of target bindings per offer.
pub const MAX_OFFER_TARGETS: usize = 200;

/// Current supported schema version for `conditions` JSONB.
pub const CURRENT_CONDITIONS_VERSION: i16 = 1;

/// Type of offer: automatic `PROMOTION` or code-based `COUPON`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OfferType {
    Promotion,
    Coupon,
}

impl OfferType {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Promotion => "PROMOTION",
            Self::Coupon => "COUPON",
        }
    }
}

impl fmt::Display for OfferType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for OfferType {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "PROMOTION" => Ok(Self::Promotion),
            "COUPON" => Ok(Self::Coupon),
            other => Err(AppError::validation(
                "Invalid offer type",
                [ValidationErrorDetail::new(
                    "offer_type",
                    format!("Unknown offer_type '{other}'; expected PROMOTION or COUPON"),
                )],
            )),
        }
    }
}

/// Discount calculation mechanic (extensible enum for future strategies).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiscountType {
    /// Percentage expressed in basis points (`1..=10000`, e.g. `1500` = `15%`).
    PercentageBps,
    /// Fixed monetary discount in currency minor units (`i64 > 0`).
    FixedAmount,
}

impl DiscountType {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::PercentageBps => "PERCENTAGE_BPS",
            Self::FixedAmount => "FIXED_AMOUNT",
        }
    }
}

impl fmt::Display for DiscountType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for DiscountType {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "PERCENTAGE_BPS" => Ok(Self::PercentageBps),
            "FIXED_AMOUNT" => Ok(Self::FixedAmount),
            other => Err(AppError::validation(
                "Invalid discount type",
                [ValidationErrorDetail::new(
                    "discount_type",
                    format!(
                        "Unknown discount_type '{other}'; expected PERCENTAGE_BPS or FIXED_AMOUNT"
                    ),
                )],
            )),
        }
    }
}

/// Opaque target scope for an offer (never queries external databases).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TargetScopeType {
    All,
    Category,
    Item,
    Variant,
}

impl TargetScopeType {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::All => "ALL",
            Self::Category => "CATEGORY",
            Self::Item => "ITEM",
            Self::Variant => "VARIANT",
        }
    }
}

impl fmt::Display for TargetScopeType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TargetScopeType {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "ALL" => Ok(Self::All),
            "CATEGORY" => Ok(Self::Category),
            "ITEM" => Ok(Self::Item),
            "VARIANT" => Ok(Self::Variant),
            other => Err(AppError::validation(
                "Invalid target scope type",
                [ValidationErrorDetail::new(
                    "scope_type",
                    format!(
                        "Unknown scope_type '{other}'; expected ALL, CATEGORY, ITEM or VARIANT"
                    ),
                )],
            )),
        }
    }
}

/// A recurring day-of-week time window `[start, end)` in the offer's IANA timezone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ScheduleWindow {
    /// ISO weekdays: `1` (Monday) through `7` (Sunday), non-empty, unique.
    pub days: Vec<u8>,
    /// Inclusive start time in `HH:MM` format (`00:00..=23:59`).
    pub start: String,
    /// Exclusive end time in `HH:MM` format (`00:01..=24:00`).
    pub end: String,
}

/// Recurring schedule condition (Happy Hour / day-specific promotions).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OfferSchedule {
    /// Valid IANA timezone name (e.g. `"America/Santiago"`, `"UTC"`).
    pub timezone: String,
    /// Non-overlapping local time windows (`1..=28`).
    pub windows: Vec<ScheduleWindow>,
}

/// Strict versioned conditions schema (`conditions_version = 1`).
///
/// Designed to accept future additive fields (`min_quantity`, `first_purchase_only`, etc.)
/// while rejecting unknown fields at ingestion time.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OfferConditionsV1 {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule: Option<OfferSchedule>,
}

/// Persisted target binding attached to an offer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct OfferTarget {
    pub id: Uuid,
    pub scope_type: TargetScopeType,
    pub target_id: Option<Uuid>,
}

/// Input DTO for defining offer targets during create/update.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OfferTargetInput {
    pub scope_type: TargetScopeType,
    #[serde(default)]
    pub target_id: Option<Uuid>,
}

/// Multi-tenant Offer aggregate (Promotion or Coupon).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Offer {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub offer_type: OfferType,
    pub code: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    pub max_discount_amount: Option<i64>,
    pub currency: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub min_subtotal_amount: i64,
    pub max_redemptions: Option<i32>,
    pub max_redemptions_per_client: Option<i32>,
    pub conditions_version: i16,
    pub conditions: OfferConditionsV1,
    pub priority: i32,
    pub is_stackable: bool,
    pub is_public: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
    pub targets: Vec<OfferTarget>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Public-safe projection returned by `GET /v1/offers/active` (for Astro SSG / storefronts).
///
/// Never exposes private coupons, redemption counts, or customer data.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublicActiveOffer {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    pub max_discount_amount: Option<i64>,
    pub currency: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub min_subtotal_amount: i64,
    pub conditions_version: i16,
    pub conditions: OfferConditionsV1,
    pub priority: i32,
    pub is_stackable: bool,
    pub targets: Vec<OfferTarget>,
    pub updated_at: DateTime<Utc>,
}

impl From<Offer> for PublicActiveOffer {
    fn from(o: Offer) -> Self {
        Self {
            id: o.id,
            name: o.name,
            description: o.description,
            discount_type: o.discount_type,
            discount_value: o.discount_value,
            max_discount_amount: o.max_discount_amount,
            currency: o.currency,
            starts_at: o.starts_at,
            ends_at: o.ends_at,
            min_subtotal_amount: o.min_subtotal_amount,
            conditions_version: o.conditions_version,
            conditions: o.conditions,
            priority: o.priority,
            is_stackable: o.is_stackable,
            targets: o.targets,
            updated_at: o.updated_at,
        }
    }
}

/// Normalizes a coupon code (trim + ASCII uppercase) and validates format (`2..=64` chars, `[A-Z0-9_-]`).
pub fn normalize_and_validate_coupon_code(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_uppercase();
    if normalized.len() < 2 || normalized.len() > 64 {
        return Err(AppError::validation(
            "Invalid coupon code",
            [ValidationErrorDetail::new(
                "code",
                "Coupon code must be between 2 and 64 characters",
            )],
        ));
    }
    if !normalized
        .bytes()
        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(AppError::validation(
            "Invalid coupon code",
            [ValidationErrorDetail::new(
                "code",
                "Coupon code may only contain letters, digits, '-' and '_'",
            )],
        ));
    }
    Ok(normalized)
}

/// Validates and deduplicates a list of offer target inputs.
pub fn validate_offer_targets(targets: &[OfferTargetInput]) -> Result<(), AppError> {
    if targets.is_empty() {
        return Err(AppError::validation(
            "Invalid offer targets",
            [ValidationErrorDetail::new(
                "targets",
                "At least one target is required (use scope_type = 'ALL' for store-wide offers)",
            )],
        ));
    }
    if targets.len() > MAX_OFFER_TARGETS {
        return Err(AppError::validation(
            "Too many offer targets",
            [ValidationErrorDetail::new(
                "targets",
                format!("A maximum of {MAX_OFFER_TARGETS} targets is allowed per offer"),
            )],
        ));
    }

    let mut has_all = false;
    let mut seen = std::collections::HashSet::with_capacity(targets.len());

    for (idx, t) in targets.iter().enumerate() {
        match t.scope_type {
            TargetScopeType::All => {
                if t.target_id.is_some() {
                    return Err(AppError::validation(
                        "Invalid target",
                        [ValidationErrorDetail::new(
                            format!("targets[{idx}].target_id"),
                            "target_id must be null when scope_type is ALL",
                        )],
                    ));
                }
                if has_all {
                    return Err(AppError::validation(
                        "Duplicate target",
                        [ValidationErrorDetail::new(
                            format!("targets[{idx}]"),
                            "Duplicate ALL target",
                        )],
                    ));
                }
                has_all = true;
            }
            TargetScopeType::Category | TargetScopeType::Item | TargetScopeType::Variant => {
                let Some(tid) = t.target_id else {
                    return Err(AppError::validation(
                        "Invalid target",
                        [ValidationErrorDetail::new(
                            format!("targets[{idx}].target_id"),
                            format!("target_id is required when scope_type is {}", t.scope_type),
                        )],
                    ));
                };
                if !seen.insert((t.scope_type, tid)) {
                    return Err(AppError::validation(
                        "Duplicate target",
                        [ValidationErrorDetail::new(
                            format!("targets[{idx}]"),
                            "Duplicate target entry",
                        )],
                    ));
                }
            }
        }
    }

    if has_all && targets.len() > 1 {
        return Err(AppError::validation(
            "Invalid offer targets",
            [ValidationErrorDetail::new(
                "targets",
                "scope_type = 'ALL' cannot be combined with specific targets",
            )],
        ));
    }

    Ok(())
}
