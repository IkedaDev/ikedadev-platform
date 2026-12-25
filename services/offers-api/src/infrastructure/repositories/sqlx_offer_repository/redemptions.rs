use super::rows::{
    load_counts_for_offers, load_targets_for_offers, map_db_error, map_offer_row,
    map_redemption_row, OfferRedemptionRow, OfferRow, OFFER_SELECT_COLS, REDEMPTION_SELECT_COLS,
};
use super::SqlxOfferRepository;
use crate::application::use_cases::redemption_use_cases::coupon_rejection_to_redeem_error;
use crate::domain::models::{Offer, OfferRedemption, OfferType};
use crate::domain::repositories::{RedemptionExecutionInput, RedemptionExecutionResult};
use crate::domain::services::offer_evaluator::validate_and_compute_line_subtotals;
use crate::domain::services::{evaluate_offers, CouponStatus, EvaluationInput};
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use std::collections::HashMap;
use uuid::Uuid;

impl SqlxOfferRepository {
    pub(super) async fn execute_offer_redemption(
        &self,
        tenant_id: Uuid,
        input: RedemptionExecutionInput,
    ) -> Result<RedemptionExecutionResult, AppError> {
        let (currency, _, cart_subtotal) = validate_and_compute_line_subtotals(&input.lines)?;
        let currency_str = currency.as_str();

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // 1. Serialize concurrent retries sharing the exact same (tenant_id, idempotency_key)
        let lock_key = format!("{tenant_id}:{}", input.idempotency_key);
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(&lock_key)
            .execute(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to acquire idempotency lock"))?;

        // 2. Check existing idempotency records BEFORE touching or re-evaluating offers
        let existing_sql = format!(
            "SELECT {REDEMPTION_SELECT_COLS} FROM offer_redemptions \
             WHERE tenant_id = $1 AND idempotency_key = $2 \
             ORDER BY created_at ASC, id ASC"
        );
        let existing_rows: Vec<OfferRedemptionRow> = sqlx::query_as(&existing_sql)
            .bind(tenant_id)
            .bind(&input.idempotency_key)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to check redemption idempotency"))?;

        if !existing_rows.is_empty() {
            if existing_rows[0].request_hash != input.request_hash {
                return Err(AppError::Conflict(
                    "Idempotency-Key already used with a different request payload".to_string(),
                ));
            }
            let redemptions: Result<Vec<OfferRedemption>, AppError> =
                existing_rows.into_iter().map(map_redemption_row).collect();
            tx.commit().await.ok();
            return Ok(RedemptionExecutionResult {
                replayed: true,
                redemptions: redemptions?,
            });
        }

        // 3. Lock candidate offers in deterministic `ORDER BY id ASC FOR UPDATE` (deadlock-free)
        let lock_sql = format!(
            "SELECT {OFFER_SELECT_COLS} FROM offers \
             WHERE tenant_id = $1 \
               AND deleted_at IS NULL \
               AND ( \
                   (offer_type = 'PROMOTION' AND is_active = true AND currency = $2) \
                   OR ($3::VARCHAR IS NOT NULL AND offer_type = 'COUPON' AND code = $3) \
               ) \
             ORDER BY id ASC \
             FOR UPDATE"
        );

        let locked_rows: Vec<OfferRow> = sqlx::query_as(&lock_sql)
            .bind(tenant_id)
            .bind(currency_str)
            .bind(input.coupon_code.as_deref())
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to lock candidate offers"))?;

        let offer_ids: Vec<Uuid> = locked_rows.iter().map(|r| r.id).collect();
        let mut targets_map = load_targets_for_offers(&mut tx, tenant_id, &offer_ids).await?;
        let counts =
            load_counts_for_offers(&mut tx, tenant_id, &offer_ids, input.client_id).await?;

        let mut promotions = Vec::new();
        let mut coupon: Option<Offer> = None;
        let mut offers_by_id: HashMap<Uuid, Offer> = HashMap::with_capacity(locked_rows.len());

        for r in locked_rows {
            let targets = targets_map.remove(&r.id).unwrap_or_default();
            let offer = map_offer_row(r, targets)?;
            offers_by_id.insert(offer.id, offer.clone());
            match offer.offer_type {
                OfferType::Promotion => promotions.push(offer),
                OfferType::Coupon => coupon = Some(offer),
            }
        }

        // 4. Re-evaluate strictly against `server_now` (global validity) and `schedule_at`
        let eval_input = EvaluationInput {
            lines: input.lines,
            coupon_code: input.coupon_code.clone(),
            client_id: input.client_id,
            at: input.server_now,
            schedule_at: input.schedule_at.unwrap_or(input.server_now),
        };
        let evaluation = evaluate_offers(&eval_input, &promotions, coupon.as_ref(), &counts)?;

        // Anti-price-drift check: abort transaction BEFORE quota consumption or empty-offers 422
        let discount_mismatch = input
            .expected_discount_total
            .is_some_and(|expected| expected != evaluation.discount_total);
        let final_mismatch = input
            .expected_final_total
            .is_some_and(|expected| expected != evaluation.final_total);
        if discount_mismatch || final_mismatch {
            return Err(AppError::conflict_with_code(
                "OFFER_PRICE_CHANGED",
                "Offer pricing changed since quote evaluation; please re-evaluate the cart before payment",
                serde_json::json!({
                    "expected_discount_total": input.expected_discount_total,
                    "actual_discount_total": evaluation.discount_total,
                    "expected_final_total": input.expected_final_total,
                    "actual_final_total": evaluation.final_total,
                    "subtotal": evaluation.subtotal,
                    "currency": evaluation.currency,
                }),
            ));
        }

        // If an explicit coupon was submitted, it MUST be applied in /redeem
        if input.coupon_code.is_some() {
            if let Some(status) = evaluation.coupon_status {
                if status != CouponStatus::Applied {
                    return Err(coupon_rejection_to_redeem_error(status));
                }
            }
        }

        if evaluation.applied_offers.is_empty() {
            return Err(AppError::validation(
                "No applicable offers found",
                [ValidationErrorDetail::new(
                    "lines",
                    "No eligible active promotion or coupon applies to this cart",
                )],
            ));
        }

        // 5. Persist frozen redemption ledger entries atomically
        let insert_sql = format!(
            "INSERT INTO offer_redemptions ( \
                tenant_id, offer_id, idempotency_key, request_hash, client_id, \
                reference_type, reference_id, currency, discount_amount_snapshot, \
                subtotal_snapshot, coupon_code_snapshot, evaluated_at, schedule_at, \
                conditions_snapshot, status, metadata \
            ) VALUES ( \
                $1, $2, $3, $4, $5, \
                $6, $7, $8, $9, \
                $10, $11, $12, $13, \
                $14, 'APPLIED', $15 \
            ) RETURNING {REDEMPTION_SELECT_COLS}"
        );

        let mut persisted = Vec::with_capacity(evaluation.applied_offers.len());
        for applied in &evaluation.applied_offers {
            let conditions_snapshot = offers_by_id
                .get(&applied.offer_id)
                .map(|o| serde_json::to_value(&o.conditions))
                .transpose()
                .map_err(|e| {
                    AppError::InternalServerError(format!(
                        "Failed to serialize conditions snapshot: {e}"
                    ))
                })?
                .unwrap_or_else(|| serde_json::json!({}));

            let row: OfferRedemptionRow = sqlx::query_as(&insert_sql)
                .bind(tenant_id)
                .bind(applied.offer_id)
                .bind(&input.idempotency_key)
                .bind(&input.request_hash)
                .bind(input.client_id)
                .bind(input.reference_type.as_str())
                .bind(input.reference_id)
                .bind(currency_str)
                .bind(applied.discount_amount)
                .bind(cart_subtotal)
                .bind(&applied.code)
                .bind(input.server_now)
                .bind(input.schedule_at)
                .bind(conditions_snapshot)
                .bind(&input.metadata)
                .fetch_one(&mut *tx)
                .await
                .map_err(|e| map_db_error(e, "Failed to persist offer redemption"))?;

            persisted.push(map_redemption_row(row)?);
        }

        tx.commit()
            .await
            .map_err(|e| map_db_error(e, "Failed to commit offer redemption"))?;

        Ok(RedemptionExecutionResult {
            replayed: false,
            redemptions: persisted,
        })
    }

    pub(super) async fn reverse_offer_redemption(
        &self,
        tenant_id: Uuid,
        redemption_id: Uuid,
    ) -> Result<OfferRedemption, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let lock_sql = format!(
            "SELECT {REDEMPTION_SELECT_COLS} FROM offer_redemptions \
             WHERE tenant_id = $1 AND id = $2 \
             FOR UPDATE"
        );
        let existing: Option<OfferRedemptionRow> = sqlx::query_as(&lock_sql)
            .bind(tenant_id)
            .bind(redemption_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to lock redemption for reversal"))?;

        let Some(existing) = existing else {
            return Err(AppError::NotFound(format!(
                "Offer redemption {redemption_id} not found"
            )));
        };

        if existing.status == "REVERSED" {
            return Err(AppError::Conflict(
                "Offer redemption has already been reversed".to_string(),
            ));
        }

        let update_sql = format!(
            "UPDATE offer_redemptions \
             SET status = 'REVERSED', reversed_at = NOW() \
             WHERE tenant_id = $1 AND id = $2 \
             RETURNING {REDEMPTION_SELECT_COLS}"
        );
        let updated: OfferRedemptionRow = sqlx::query_as(&update_sql)
            .bind(tenant_id)
            .bind(redemption_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to reverse offer redemption"))?;

        tx.commit()
            .await
            .map_err(|e| map_db_error(e, "Failed to commit redemption reversal"))?;

        map_redemption_row(updated)
    }

    pub(super) async fn list_offer_redemptions(
        &self,
        tenant_id: Uuid,
        offer_id: Uuid,
        page: u32,
        limit: u32,
    ) -> Result<(Vec<OfferRedemption>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::BIGINT FROM offer_redemptions \
             WHERE tenant_id = $1 AND offer_id = $2",
        )
        .bind(tenant_id)
        .bind(offer_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_db_error(e, "Failed to count offer redemptions"))?;

        let offset = i64::from(page.saturating_sub(1)) * i64::from(limit);
        let sql = format!(
            "SELECT {REDEMPTION_SELECT_COLS} FROM offer_redemptions \
             WHERE tenant_id = $1 AND offer_id = $2 \
             ORDER BY created_at DESC, id DESC \
             LIMIT $3 OFFSET $4"
        );
        let rows: Vec<OfferRedemptionRow> = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(offer_id)
            .bind(i64::from(limit))
            .bind(offset)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to list offer redemptions"))?;

        tx.commit().await.ok();

        let items: Result<Vec<OfferRedemption>, AppError> =
            rows.into_iter().map(map_redemption_row).collect();
        Ok((items?, u64::try_from(total).unwrap_or(0)))
    }
}
