use crate::domain::models::{DiscountType, Offer, OfferTarget, OfferType, TargetScopeType};
use crate::domain::repositories::OfferRedemptionCounts;
use crate::domain::services::{
    calculate_offer_discount, evaluate_conditions, ConditionRejection, DiscountAllocation,
    EvaluationContext,
};
use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::{ensure_consistent_currency, CurrencyCode};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of cart lines accepted in a single `/evaluate` or `/redeem` request.
pub const MAX_EVALUATION_LINES: usize = 200;

/// Input line item for pure evaluation or transactional redemption.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EvaluationLineInput {
    pub item_id: Uuid,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
    #[serde(default)]
    pub category_id: Option<Uuid>,
    /// Unit price in minor currency units (`>= 0`).
    pub unit_price: i64,
    /// Quantity (`> 0`).
    pub quantity: i32,
    /// 3-letter ISO 4217 currency code (all lines must share the same currency).
    pub currency: String,
}

/// Complete input for the pure offer evaluator.
#[derive(Debug, Clone)]
pub struct EvaluationInput {
    pub lines: Vec<EvaluationLineInput>,
    pub coupon_code: Option<String>,
    pub client_id: Option<Uuid>,
    pub at: DateTime<Utc>,
    pub schedule_at: DateTime<Utc>,
}

/// Structured status for an explicitly submitted coupon code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CouponStatus {
    Applied,
    NotFound,
    Inactive,
    Expired,
    NotStarted,
    ScheduleMismatch,
    MinSubtotalNotMet,
    LimitReached,
    ClientRequired,
    NoEligibleItems,
    CurrencyMismatch,
    NotSelected,
}

/// Per-line breakdown of an applied offer (supports stacked promo + coupon).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AppliedOfferLineBreakdown {
    pub offer_id: Uuid,
    pub offer_type: OfferType,
    pub name: String,
    pub code: Option<String>,
    pub discount_amount: i64,
}

/// Evaluated line item ready to map directly into `billing-api` (`discount_amount_snapshot`, `applied_offer_id`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct EvaluatedLine {
    pub line_index: usize,
    pub item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub category_id: Option<Uuid>,
    pub unit_price: i64,
    pub quantity: i32,
    pub line_subtotal: i64,
    /// Total discount applied to this line (maps 1:1 to `billing-api.discount_amount_snapshot`).
    pub discount_amount: i64,
    /// Primary offer applied to this line (maps 1:1 to `billing-api.applied_offer_id`).
    pub applied_offer_id: Option<Uuid>,
    pub final_line_total: i64,
    pub applied_offers: Vec<AppliedOfferLineBreakdown>,
}

/// Summary of each winning offer applied to the cart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AppliedOfferSummary {
    pub offer_id: Uuid,
    pub offer_type: OfferType,
    pub name: String,
    pub code: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    pub discount_amount: i64,
    pub priority: i32,
    pub is_stackable: bool,
}

/// Complete output of `POST /v1/offers/evaluate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct OfferEvaluationResult {
    pub currency: String,
    pub subtotal: i64,
    pub discount_total: i64,
    pub final_total: i64,
    pub evaluated_at: DateTime<Utc>,
    pub schedule_at: DateTime<Utc>,
    pub coupon_status: Option<CouponStatus>,
    pub applied_offers: Vec<AppliedOfferSummary>,
    pub lines: Vec<EvaluatedLine>,
}

/// Validates lines and returns `(normalized_currency, per_line_subtotals, total_subtotal)`.
pub fn validate_and_compute_line_subtotals(
    lines: &[EvaluationLineInput],
) -> Result<(CurrencyCode, Vec<i64>, i64), AppError> {
    if lines.is_empty() {
        return Err(AppError::validation(
            "Empty lines",
            [ValidationErrorDetail::new(
                "lines",
                "At least one line item is required",
            )],
        ));
    }
    if lines.len() > MAX_EVALUATION_LINES {
        return Err(AppError::validation(
            "Too many lines",
            [ValidationErrorDetail::new(
                "lines",
                format!("A maximum of {MAX_EVALUATION_LINES} lines is allowed per evaluation"),
            )],
        ));
    }

    let doc_currency = CurrencyCode::parse(&lines[0].currency)?;
    let raw_currencies: Vec<Option<&str>> =
        lines.iter().map(|l| Some(l.currency.as_str())).collect();
    ensure_consistent_currency(&doc_currency, &raw_currencies)?;

    let mut subtotals = Vec::with_capacity(lines.len());
    let mut total: i128 = 0;

    for (idx, line) in lines.iter().enumerate() {
        if line.unit_price < 0 {
            return Err(AppError::validation(
                "Invalid unit_price",
                [ValidationErrorDetail::new(
                    format!("lines[{idx}].unit_price"),
                    "unit_price must be >= 0",
                )],
            ));
        }
        if line.quantity <= 0 {
            return Err(AppError::validation(
                "Invalid quantity",
                [ValidationErrorDetail::new(
                    format!("lines[{idx}].quantity"),
                    "quantity must be > 0",
                )],
            ));
        }
        let line_sub = i128::from(line.unit_price)
            .checked_mul(i128::from(line.quantity))
            .ok_or_else(|| AppError::BadRequest("Line subtotal overflow".to_string()))?;
        let line_sub_i64 = i64::try_from(line_sub)
            .map_err(|_| AppError::BadRequest("Line subtotal exceeds i64 capacity".to_string()))?;
        total = total
            .checked_add(line_sub)
            .ok_or_else(|| AppError::BadRequest("Cart subtotal overflow".to_string()))?;
        subtotals.push(line_sub_i64);
    }

    let total_i64 = i64::try_from(total)
        .map_err(|_| AppError::BadRequest("Cart subtotal exceeds i64 capacity".to_string()))?;

    Ok((doc_currency, subtotals, total_i64))
}

fn line_matches_targets(line: &EvaluationLineInput, targets: &[OfferTarget]) -> bool {
    targets.iter().any(|t| match t.scope_type {
        TargetScopeType::All => true,
        TargetScopeType::Variant => t.target_id.is_some() && line.variant_id == t.target_id,
        TargetScopeType::Item => t.target_id == Some(line.item_id),
        TargetScopeType::Category => t.target_id.is_some() && line.category_id == t.target_id,
    })
}

struct EligibleCandidate<'a> {
    offer: &'a Offer,
    allocation: DiscountAllocation,
}

enum EligibilityCheck {
    Eligible(DiscountAllocation),
    Rejected(CouponStatus),
}

#[allow(clippy::too_many_arguments)]
fn check_offer_eligibility(
    offer: &Offer,
    currency: &str,
    lines: &[EvaluationLineInput],
    remaining_bases: &[i64],
    total_subtotal: i64,
    client_id: Option<Uuid>,
    at: DateTime<Utc>,
    schedule_at: DateTime<Utc>,
    counts: OfferRedemptionCounts,
) -> Result<EligibilityCheck, AppError> {
    if offer.deleted_at.is_some() || !offer.is_active {
        return Ok(EligibilityCheck::Rejected(CouponStatus::Inactive));
    }
    if offer.currency != currency {
        return Ok(EligibilityCheck::Rejected(CouponStatus::CurrencyMismatch));
    }
    if at < offer.starts_at {
        return Ok(EligibilityCheck::Rejected(CouponStatus::NotStarted));
    }
    if let Some(ends_at) = offer.ends_at {
        if at >= ends_at {
            return Ok(EligibilityCheck::Rejected(CouponStatus::Expired));
        }
    }

    // Redemption limits
    if let Some(max_total) = offer.max_redemptions {
        if counts.total_applied >= i64::from(max_total) {
            return Ok(EligibilityCheck::Rejected(CouponStatus::LimitReached));
        }
    }
    if let Some(max_per_client) = offer.max_redemptions_per_client {
        // Security invariant: if an offer defines a per-client cap, anonymous calls without
        // `client_id` are NEVER eligible (prevents bypassing per-client limits).
        if client_id.is_none() {
            return Ok(EligibilityCheck::Rejected(CouponStatus::ClientRequired));
        }
        if counts.client_applied >= i64::from(max_per_client) {
            return Ok(EligibilityCheck::Rejected(CouponStatus::LimitReached));
        }
    }

    // Target matching
    let mut eligible_lines: Vec<(usize, i64)> = Vec::new();
    let mut eligible_subtotal_i128: i128 = 0;
    let mut eligible_quantity: i64 = 0;

    for (idx, line) in lines.iter().enumerate() {
        if line_matches_targets(line, &offer.targets) {
            let base = remaining_bases[idx];
            eligible_lines.push((idx, base));
            eligible_subtotal_i128 += i128::from(base);
            eligible_quantity = eligible_quantity.saturating_add(i64::from(line.quantity));
        }
    }

    if eligible_lines.is_empty() {
        return Ok(EligibilityCheck::Rejected(CouponStatus::NoEligibleItems));
    }

    let eligible_subtotal = i64::try_from(eligible_subtotal_i128)
        .map_err(|_| AppError::BadRequest("Eligible subtotal overflow".to_string()))?;

    if eligible_subtotal < offer.min_subtotal_amount {
        return Ok(EligibilityCheck::Rejected(CouponStatus::MinSubtotalNotMet));
    }

    // Composable conditions pipeline (v1: schedule)
    let eval_ctx = EvaluationContext {
        now: at,
        schedule_at,
        client_id,
        eligible_subtotal,
        total_subtotal,
        eligible_quantity,
        conditions: &offer.conditions,
    };
    if let Err(ConditionRejection::ScheduleMismatch) = evaluate_conditions(&eval_ctx)? {
        return Ok(EligibilityCheck::Rejected(CouponStatus::ScheduleMismatch));
    }

    let allocation = calculate_offer_discount(offer, &eligible_lines)?;
    if allocation.total_discount <= 0 {
        return Ok(EligibilityCheck::Rejected(CouponStatus::NoEligibleItems));
    }

    Ok(EligibilityCheck::Eligible(allocation))
}

/// Deterministic ranking: `(priority DESC, discount DESC, created_at ASC, id ASC)`.
fn compare_candidates(a: &EligibleCandidate<'_>, b: &EligibleCandidate<'_>) -> Ordering {
    b.offer
        .priority
        .cmp(&a.offer.priority)
        .then_with(|| {
            b.allocation
                .total_discount
                .cmp(&a.allocation.total_discount)
        })
        .then_with(|| a.offer.created_at.cmp(&b.offer.created_at))
        .then_with(|| a.offer.id.cmp(&b.offer.id))
}

/// Pure, deterministic offer evaluation engine.
///
/// - Validates lines and single currency via `ikeda_core::money`
/// - Evaluates all eligible automatic promotions and the optional submitted coupon
/// - Supports stacking at most **1 stackable promotion + 1 stackable coupon** sequentially
///   on remaining line bases; otherwise picks the single best offer
/// - Guarantees `0 <= line.discount_amount <= line.line_subtotal` and exact integer conservation
pub fn evaluate_offers(
    input: &EvaluationInput,
    promotions: &[Offer],
    coupon: Option<&Offer>,
    counts_by_offer: &HashMap<Uuid, OfferRedemptionCounts>,
) -> Result<OfferEvaluationResult, AppError> {
    let (currency, line_subtotals, cart_subtotal) =
        validate_and_compute_line_subtotals(&input.lines)?;
    let currency_str = currency.as_str();

    // 1. Evaluate automatic promotions
    let mut eligible_promos: Vec<EligibleCandidate<'_>> = Vec::new();
    for promo in promotions {
        if promo.offer_type != OfferType::Promotion {
            continue;
        }
        let counts = counts_by_offer.get(&promo.id).copied().unwrap_or_default();
        if let EligibilityCheck::Eligible(allocation) = check_offer_eligibility(
            promo,
            currency_str,
            &input.lines,
            &line_subtotals,
            cart_subtotal,
            input.client_id,
            input.at,
            input.schedule_at,
            counts,
        )? {
            eligible_promos.push(EligibleCandidate {
                offer: promo,
                allocation,
            });
        }
    }
    eligible_promos.sort_by(compare_candidates);

    // 2. Evaluate submitted coupon (if any)
    let mut coupon_candidate: Option<EligibleCandidate<'_>> = None;
    let mut coupon_status: Option<CouponStatus> = None;

    if input.coupon_code.is_some() {
        match coupon {
            None => {
                coupon_status = Some(CouponStatus::NotFound);
            }
            Some(c) => {
                let counts = counts_by_offer.get(&c.id).copied().unwrap_or_default();
                match check_offer_eligibility(
                    c,
                    currency_str,
                    &input.lines,
                    &line_subtotals,
                    cart_subtotal,
                    input.client_id,
                    input.at,
                    input.schedule_at,
                    counts,
                )? {
                    EligibilityCheck::Eligible(allocation) => {
                        coupon_candidate = Some(EligibleCandidate {
                            offer: c,
                            allocation,
                        });
                    }
                    EligibilityCheck::Rejected(reason) => {
                        coupon_status = Some(reason);
                    }
                }
            }
        }
    }

    // 3. Determine best single offer
    let mut single_pool: Vec<&EligibleCandidate<'_>> = eligible_promos.iter().collect();
    if let Some(ref c) = coupon_candidate {
        single_pool.push(c);
    }
    single_pool.sort_by(|a, b| compare_candidates(a, b));
    let best_single = single_pool.first().copied();

    // 4. Evaluate stackable combination (best stackable promo + stackable coupon)
    let best_stack: Option<(&EligibleCandidate<'_>, &Offer, DiscountAllocation, i64)> = match (
        &coupon_candidate,
        eligible_promos.iter().find(|p| p.offer.is_stackable),
    ) {
        (Some(c), Some(p)) if c.offer.is_stackable => {
            // Apply promo first, then evaluate coupon on remaining line bases
            let mut remaining = line_subtotals.clone();
            for &(idx, amt) in &p.allocation.per_line {
                remaining[idx] = remaining[idx].saturating_sub(amt);
            }
            let counts = counts_by_offer
                .get(&c.offer.id)
                .copied()
                .unwrap_or_default();
            match check_offer_eligibility(
                c.offer,
                currency_str,
                &input.lines,
                &remaining,
                cart_subtotal.saturating_sub(p.allocation.total_discount),
                input.client_id,
                input.at,
                input.schedule_at,
                counts,
            )? {
                EligibilityCheck::Eligible(coupon_alloc) => {
                    let combined = p
                        .allocation
                        .total_discount
                        .saturating_add(coupon_alloc.total_discount);
                    Some((p, c.offer, coupon_alloc, combined))
                }
                EligibilityCheck::Rejected(_) => None,
            }
        }
        _ => None,
    };

    // 5. Select winning plan (stack vs best_single)
    let winning: Vec<(&Offer, DiscountAllocation)> = match (best_stack, best_single) {
        (Some((promo, coupon_offer, coupon_alloc, stack_total)), Some(single)) => {
            let single_total = single.allocation.total_discount;
            if stack_total > single_total
                || (stack_total == single_total
                    && promo.offer.priority.max(coupon_offer.priority) >= single.offer.priority)
            {
                vec![
                    (promo.offer, promo.allocation.clone()),
                    (coupon_offer, coupon_alloc),
                ]
            } else {
                vec![(single.offer, single.allocation.clone())]
            }
        }
        (Some((promo, coupon_offer, coupon_alloc, _)), None) => {
            vec![
                (promo.offer, promo.allocation.clone()),
                (coupon_offer, coupon_alloc),
            ]
        }
        (None, Some(single)) => vec![(single.offer, single.allocation.clone())],
        (None, None) => Vec::new(),
    };

    // Update coupon_status if coupon was eligible
    if let Some(ref c) = coupon_candidate {
        let coupon_won = winning.iter().any(|(o, _)| o.id == c.offer.id);
        coupon_status = Some(if coupon_won {
            CouponStatus::Applied
        } else {
            CouponStatus::NotSelected
        });
    }

    // 6. Materialize line-level and summary responses
    let mut line_breakdowns: Vec<Vec<AppliedOfferLineBreakdown>> =
        vec![Vec::new(); input.lines.len()];
    let mut line_discounts: Vec<i64> = vec![0; input.lines.len()];
    let mut applied_offers: Vec<AppliedOfferSummary> = Vec::with_capacity(winning.len());
    let mut discount_total: i64 = 0;

    for (offer, alloc) in winning {
        discount_total = discount_total.saturating_add(alloc.total_discount);
        applied_offers.push(AppliedOfferSummary {
            offer_id: offer.id,
            offer_type: offer.offer_type,
            name: offer.name.clone(),
            code: offer.code.clone(),
            discount_type: offer.discount_type,
            discount_value: offer.discount_value,
            discount_amount: alloc.total_discount,
            priority: offer.priority,
            is_stackable: offer.is_stackable,
        });

        for (line_idx, amt) in alloc.per_line {
            line_discounts[line_idx] = line_discounts[line_idx].saturating_add(amt);
            line_breakdowns[line_idx].push(AppliedOfferLineBreakdown {
                offer_id: offer.id,
                offer_type: offer.offer_type,
                name: offer.name.clone(),
                code: offer.code.clone(),
                discount_amount: amt,
            });
        }
    }

    let mut evaluated_lines = Vec::with_capacity(input.lines.len());
    for (idx, line) in input.lines.iter().enumerate() {
        let sub = line_subtotals[idx];
        let disc = line_discounts[idx].min(sub);
        let breakdowns = std::mem::take(&mut line_breakdowns[idx]);
        let primary_offer_id = breakdowns
            .iter()
            .max_by_key(|b| b.discount_amount)
            .map(|b| b.offer_id);

        evaluated_lines.push(EvaluatedLine {
            line_index: idx,
            item_id: line.item_id,
            variant_id: line.variant_id,
            category_id: line.category_id,
            unit_price: line.unit_price,
            quantity: line.quantity,
            line_subtotal: sub,
            discount_amount: disc,
            applied_offer_id: primary_offer_id,
            final_line_total: sub - disc,
            applied_offers: breakdowns,
        });
    }

    let final_total = cart_subtotal.saturating_sub(discount_total);

    Ok(OfferEvaluationResult {
        currency: currency.into_inner(),
        subtotal: cart_subtotal,
        discount_total,
        final_total,
        evaluated_at: input.at,
        schedule_at: input.schedule_at,
        coupon_status,
        applied_offers,
        lines: evaluated_lines,
    })
}
