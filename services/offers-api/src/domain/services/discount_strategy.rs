use crate::domain::models::{DiscountType, Offer};
use ikeda_core::error::AppError;
use ikeda_core::money::BASIS_POINTS_SCALE;

/// Result of calculating and distributing an offer's discount across eligible cart lines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscountAllocation {
    /// Total integer discount in minor currency units (`>= 0`).
    pub total_discount: i64,
    /// Deterministic per-line allocations `(line_index, discount_amount)`.
    /// Invariant: `sum(discount_amount) == total_discount` and `0 <= discount_amount <= line_base`.
    pub per_line: Vec<(usize, i64)>,
}

/// Calculates an offer's total discount using overflow-safe `i128` arithmetic (no floats)
/// and distributes it across eligible lines using the deterministic Largest Remainder (Hamilton)
/// method so no minor units are ever lost or fabricated.
///
/// `eligible_lines` contains `(line_index, remaining_line_base)` with `remaining_line_base >= 0`.
pub fn calculate_offer_discount(
    offer: &Offer,
    eligible_lines: &[(usize, i64)],
) -> Result<DiscountAllocation, AppError> {
    let mut eligible_total: i128 = 0;
    for &(_, base) in eligible_lines {
        if base < 0 {
            return Err(AppError::BadRequest(
                "Eligible line base cannot be negative".to_string(),
            ));
        }
        eligible_total = eligible_total
            .checked_add(i128::from(base))
            .ok_or_else(|| AppError::BadRequest("Eligible subtotal overflow".to_string()))?;
    }

    if eligible_total == 0 {
        return Ok(DiscountAllocation {
            total_discount: 0,
            per_line: Vec::new(),
        });
    }

    // Exhaustive strategy dispatch over `DiscountType` (extensible for future mechanics).
    let raw_discount: i128 = match offer.discount_type {
        DiscountType::PercentageBps => {
            let bps = i128::from(offer.discount_value);
            let scaled = eligible_total
                .checked_mul(bps)
                .and_then(|v| v.checked_add(BASIS_POINTS_SCALE / 2))
                .ok_or_else(|| AppError::BadRequest("Percentage discount overflow".to_string()))?;
            let pct = scaled / BASIS_POINTS_SCALE;
            match offer.max_discount_amount {
                Some(cap) => pct.min(i128::from(cap)),
                None => pct,
            }
        }
        DiscountType::FixedAmount => i128::from(offer.discount_value),
    };

    let capped_total = raw_discount.clamp(0, eligible_total);
    if capped_total == 0 {
        return Ok(DiscountAllocation {
            total_discount: 0,
            per_line: Vec::new(),
        });
    }

    let per_line = distribute_hamilton(capped_total, eligible_total, eligible_lines)?;
    let total_discount = i64::try_from(capped_total).map_err(|_| {
        AppError::BadRequest("Calculated discount exceeds i64 capacity".to_string())
    })?;

    Ok(DiscountAllocation {
        total_discount,
        per_line,
    })
}

/// Distributes `total_discount` (`0 < total_discount <= eligible_total`) across `eligible_lines`
/// proportionally using Hamilton's Largest Remainder method.
///
/// Tie-breaker order: `(remainder DESC, line_base DESC, line_index ASC)`.
fn distribute_hamilton(
    total_discount: i128,
    eligible_total: i128,
    eligible_lines: &[(usize, i64)],
) -> Result<Vec<(usize, i64)>, AppError> {
    struct Entry {
        line_index: usize,
        base: i128,
        quota: i128,
        remainder: i128,
    }

    let mut entries: Vec<Entry> = Vec::with_capacity(eligible_lines.len());
    let mut quota_sum: i128 = 0;

    for &(line_index, base_i64) in eligible_lines {
        let base = i128::from(base_i64);
        if base == 0 {
            continue;
        }
        let numerator = total_discount
            .checked_mul(base)
            .ok_or_else(|| AppError::BadRequest("Discount distribution overflow".to_string()))?;
        let quota = numerator / eligible_total;
        let remainder = numerator % eligible_total;
        quota_sum += quota;
        entries.push(Entry {
            line_index,
            base,
            quota,
            remainder,
        });
    }

    let mut leftover = total_discount - quota_sum;

    // Sort indices by (remainder DESC, base DESC, line_index ASC)
    let mut order: Vec<usize> = (0..entries.len()).collect();
    order.sort_by(|&a, &b| {
        entries[b]
            .remainder
            .cmp(&entries[a].remainder)
            .then_with(|| entries[b].base.cmp(&entries[a].base))
            .then_with(|| entries[a].line_index.cmp(&entries[b].line_index))
    });

    for idx in order {
        if leftover <= 0 {
            break;
        }
        if entries[idx].quota < entries[idx].base {
            entries[idx].quota += 1;
            leftover -= 1;
        }
    }

    // Return in original `line_index` order
    entries.sort_by_key(|e| e.line_index);
    let mut result = Vec::with_capacity(entries.len());
    for e in entries {
        if e.quota > 0 {
            let amt = i64::try_from(e.quota).map_err(|_| {
                AppError::BadRequest("Line discount exceeds i64 capacity".to_string())
            })?;
            result.push((e.line_index, amt));
        }
    }
    Ok(result)
}
