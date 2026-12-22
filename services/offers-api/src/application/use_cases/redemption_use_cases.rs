use crate::application::rbac::{require_offers_read, require_offers_redeem};
use crate::domain::models::offer::normalize_and_validate_coupon_code;
use crate::domain::models::{OfferRedemption, RedemptionReferenceType};
use crate::domain::repositories::{OfferRepository, RedemptionExecutionInput};
use crate::domain::services::offer_evaluator::validate_and_compute_line_subtotals;
use crate::domain::services::{
    evaluate_offers, validate_redeem_schedule_at, CouponStatus, EvaluationInput,
    EvaluationLineInput, OfferEvaluationResult,
};
use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

fn default_empty_object() -> serde_json::Value {
    serde_json::json!({})
}

/// Request payload for `POST /v1/offers/evaluate` (pure quote, no DB writes).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EvaluateOffersCommand {
    pub lines: Vec<EvaluationLineInput>,
    #[serde(default)]
    pub coupon_code: Option<String>,
    #[serde(default)]
    pub client_id: Option<Uuid>,
    /// Optional timestamp for simulating global offer validity (`starts_at`/`ends_at`). Defaults to `Utc::now()`.
    #[serde(default)]
    pub at: Option<DateTime<Utc>>,
    /// Optional timestamp for evaluating recurring `conditions.schedule` (e.g. a future booking date).
    /// Defaults to `at` (or `Utc::now()`).
    #[serde(default)]
    pub schedule_at: Option<DateTime<Utc>>,
}

/// Request payload for `POST /v1/offers/redeem` (transactional, requires `Idempotency-Key` header).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RedeemOffersCommand {
    pub lines: Vec<EvaluationLineInput>,
    #[serde(default)]
    pub coupon_code: Option<String>,
    #[serde(default)]
    pub client_id: Option<Uuid>,
    pub reference_type: RedemptionReferenceType,
    #[serde(default)]
    pub reference_id: Option<Uuid>,
    /// Optional timestamp for evaluating `conditions.schedule` (e.g. a future service booking paid today).
    /// Must be within `[server_now - 5m, server_now + 365d]`. Global validity (`starts_at`/`ends_at`)
    /// is ALWAYS evaluated against `Utc::now()` on the server.
    #[serde(default)]
    pub schedule_at: Option<DateTime<Utc>>,
    /// Optional price-drift guard: expected total discount in minor units (`>= 0`).
    /// When provided and different from the re-evaluated discount inside the transaction,
    /// `/redeem` aborts with `409 Conflict` (`OFFER_PRICE_CHANGED`) without consuming quota.
    #[serde(default)]
    pub expected_discount_total: Option<i64>,
    /// Optional price-drift guard: expected final cart total in minor units (`>= 0`).
    /// When provided and different from the re-evaluated final total inside the transaction,
    /// `/redeem` aborts with `409 Conflict` (`OFFER_PRICE_CHANGED`) without consuming quota.
    #[serde(default)]
    pub expected_final_total: Option<i64>,
    #[serde(default = "default_empty_object")]
    pub metadata: serde_json::Value,
}

/// Response payload for `POST /v1/offers/redeem`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RedeemOffersResponse {
    /// `true` when the `Idempotency-Key` was already processed and previous ledger entries were returned.
    pub replayed: bool,
    pub redemptions: Vec<OfferRedemption>,
}

/// Query parameters for `GET /v1/offers/{id}/redemptions`.
#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
pub struct ListRedemptionsQuery {
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub limit: Option<u32>,
}

/// Pure cart evaluation (`POST /v1/offers/evaluate`).
pub async fn evaluate_cart_offers(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    cmd: EvaluateOffersCommand,
) -> Result<OfferEvaluationResult, AppError> {
    require_offers_read(ctx)?;

    let (currency, _, _) = validate_and_compute_line_subtotals(&cmd.lines)?;

    let normalized_coupon = match cmd.coupon_code.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => Some(normalize_and_validate_coupon_code(raw)?),
        _ => None,
    };

    let at = cmd.at.unwrap_or_else(Utc::now);
    let schedule_at = cmd.schedule_at.unwrap_or(at);

    let (promotions, coupon, counts) = repo
        .load_evaluation_candidates(
            ctx.tenant_id,
            currency.as_str(),
            normalized_coupon.as_deref(),
            cmd.client_id,
        )
        .await?;

    let input = EvaluationInput {
        lines: cmd.lines,
        coupon_code: normalized_coupon,
        client_id: cmd.client_id,
        at,
        schedule_at,
    };

    evaluate_offers(&input, &promotions, coupon.as_ref(), &counts)
}

/// Computes a deterministic SHA-256 hash of the canonical redeem request payload for idempotency verification.
///
/// `expected_discount_total` and `expected_final_total` are included only when `Some(...)` so omitting
/// both produces the exact same hash as legacy callers (100% backwards-compatible).
#[allow(clippy::too_many_arguments)]
pub fn compute_redeem_request_hash(
    lines: &[EvaluationLineInput],
    coupon_code: Option<&str>,
    client_id: Option<Uuid>,
    reference_type: RedemptionReferenceType,
    reference_id: Option<Uuid>,
    schedule_at: Option<DateTime<Utc>>,
    expected_discount_total: Option<i64>,
    expected_final_total: Option<i64>,
) -> Result<String, AppError> {
    let mut canonical = serde_json::json!({
        "lines": lines,
        "coupon_code": coupon_code,
        "client_id": client_id,
        "reference_type": reference_type,
        "reference_id": reference_id,
        "schedule_at": schedule_at,
    });
    if let Some(map) = canonical.as_object_mut() {
        if let Some(expected_discount) = expected_discount_total {
            map.insert(
                "expected_discount_total".to_string(),
                serde_json::json!(expected_discount),
            );
        }
        if let Some(expected_final) = expected_final_total {
            map.insert(
                "expected_final_total".to_string(),
                serde_json::json!(expected_final),
            );
        }
    }
    let bytes = serde_json::to_vec(&canonical).map_err(|e| {
        AppError::InternalServerError(format!("Failed to hash redeem request: {e}"))
    })?;
    Ok(hex::encode(Sha256::digest(&bytes)))
}

/// Maps a rejected explicit coupon status during `/redeem` into an appropriate HTTP error (`422` or `409`).
pub fn coupon_rejection_to_redeem_error(status: CouponStatus) -> AppError {
    match status {
        CouponStatus::LimitReached => {
            AppError::Conflict("Coupon redemption limit has been reached".to_string())
        }
        CouponStatus::ClientRequired => AppError::validation(
            "Client identifier required for coupon",
            [ValidationErrorDetail::new(
                "client_id",
                "client_id is required to redeem an offer with max_redemptions_per_client",
            )],
        ),
        CouponStatus::NotFound => AppError::validation(
            "Coupon not found",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon code does not exist",
            )],
        ),
        CouponStatus::Inactive => AppError::validation(
            "Coupon is inactive",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon is not active",
            )],
        ),
        CouponStatus::Expired => AppError::validation(
            "Coupon has expired",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon has expired",
            )],
        ),
        CouponStatus::NotStarted => AppError::validation(
            "Coupon is not yet valid",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon validity window has not started yet",
            )],
        ),
        CouponStatus::ScheduleMismatch => AppError::validation(
            "Coupon outside scheduled hours",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon is not valid for the requested day/time schedule",
            )],
        ),
        CouponStatus::MinSubtotalNotMet => AppError::validation(
            "Minimum subtotal not met",
            [ValidationErrorDetail::new(
                "coupon_code",
                "Eligible subtotal does not meet the coupon's minimum subtotal requirement",
            )],
        ),
        CouponStatus::NoEligibleItems => AppError::validation(
            "No eligible items for coupon",
            [ValidationErrorDetail::new(
                "coupon_code",
                "None of the cart lines are eligible for the provided coupon",
            )],
        ),
        CouponStatus::CurrencyMismatch => AppError::validation(
            "Coupon currency mismatch",
            [ValidationErrorDetail::new(
                "coupon_code",
                "The provided coupon is configured for a different currency",
            )],
        ),
        CouponStatus::NotSelected => AppError::Conflict(
            "The provided coupon could not be applied alongside a higher-priority non-stackable offer"
                .to_string(),
        ),
        CouponStatus::Applied => AppError::InternalServerError(
            "Unexpected Applied coupon status in error mapper".to_string(),
        ),
    }
}

/// Transactional redemption (`POST /v1/offers/redeem`) with mandatory `Idempotency-Key`.
pub async fn redeem_offers(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    idempotency_key: &str,
    cmd: RedeemOffersCommand,
) -> Result<RedeemOffersResponse, AppError> {
    require_offers_redeem(ctx)?;

    let trimmed_key = idempotency_key.trim();
    if trimmed_key.is_empty() || trimmed_key.len() > 255 {
        return Err(AppError::validation(
            "Invalid Idempotency-Key header",
            [ValidationErrorDetail::new(
                "Idempotency-Key",
                "Idempotency-Key header is required and must be between 1 and 255 characters",
            )],
        ));
    }

    if !cmd.metadata.is_object() {
        return Err(AppError::validation(
            "Invalid metadata",
            [ValidationErrorDetail::new(
                "metadata",
                "metadata must be a JSON object",
            )],
        ));
    }

    if let Some(expected_discount) = cmd.expected_discount_total {
        if expected_discount < 0 {
            return Err(AppError::validation(
                "Invalid expected_discount_total",
                [ValidationErrorDetail::new(
                    "expected_discount_total",
                    "expected_discount_total must be >= 0",
                )],
            ));
        }
    }

    if let Some(expected_final) = cmd.expected_final_total {
        if expected_final < 0 {
            return Err(AppError::validation(
                "Invalid expected_final_total",
                [ValidationErrorDetail::new(
                    "expected_final_total",
                    "expected_final_total must be >= 0",
                )],
            ));
        }
    }

    // Validate lines & single currency up front
    let _ = validate_and_compute_line_subtotals(&cmd.lines)?;

    let normalized_coupon = match cmd.coupon_code.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => Some(normalize_and_validate_coupon_code(raw)?),
        _ => None,
    };

    let server_now = Utc::now();
    if let Some(sched_at) = cmd.schedule_at {
        validate_redeem_schedule_at(sched_at, server_now)?;
    }

    let request_hash = compute_redeem_request_hash(
        &cmd.lines,
        normalized_coupon.as_deref(),
        cmd.client_id,
        cmd.reference_type,
        cmd.reference_id,
        cmd.schedule_at,
        cmd.expected_discount_total,
        cmd.expected_final_total,
    )?;

    let result = repo
        .execute_redemption(
            ctx.tenant_id,
            RedemptionExecutionInput {
                idempotency_key: trimmed_key.to_string(),
                request_hash,
                lines: cmd.lines,
                coupon_code: normalized_coupon,
                client_id: cmd.client_id,
                reference_type: cmd.reference_type,
                reference_id: cmd.reference_id,
                server_now,
                schedule_at: cmd.schedule_at,
                expected_discount_total: cmd.expected_discount_total,
                expected_final_total: cmd.expected_final_total,
                metadata: cmd.metadata,
            },
        )
        .await?;

    Ok(RedeemOffersResponse {
        replayed: result.replayed,
        redemptions: result.redemptions,
    })
}

/// Reverses an `APPLIED` redemption (`POST /v1/offers/redemptions/{id}/reverse`), freeing quota.
pub async fn reverse_redemption(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    redemption_id: Uuid,
) -> Result<OfferRedemption, AppError> {
    require_offers_redeem(ctx)?;
    repo.reverse_redemption(ctx.tenant_id, redemption_id).await
}

/// Lists paginated redemptions for a given offer (`GET /v1/offers/{id}/redemptions`).
pub async fn list_offer_redemptions(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    offer_id: Uuid,
    query: ListRedemptionsQuery,
) -> Result<(Vec<OfferRedemption>, u64, u32, u32), AppError> {
    require_offers_read(ctx)?;
    // Verify the offer exists in this tenant
    let _ = repo
        .find_by_id(ctx.tenant_id, offer_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Offer {offer_id} not found")))?;

    let page = query.page.unwrap_or(1).max(1);
    let limit = query.limit.unwrap_or(20).clamp(1, 100);
    let (items, total) = repo
        .list_redemptions_by_offer(ctx.tenant_id, offer_id, page, limit)
        .await?;
    Ok((items, total, page, limit))
}
