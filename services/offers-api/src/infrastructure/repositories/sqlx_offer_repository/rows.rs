use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferTarget, OfferTargetInput,
    OfferType, RedemptionReferenceType, RedemptionStatus, TargetScopeType,
};
use crate::domain::repositories::OfferRedemptionCounts;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, Postgres, Transaction};
use std::collections::HashMap;
use std::str::FromStr;
use uuid::Uuid;
#[derive(Debug, FromRow)]
pub(super) struct OfferRow {
    pub(super) id: Uuid,
    pub(super) tenant_id: Uuid,
    pub(super) offer_type: String,
    pub(super) code: Option<String>,
    pub(super) name: String,
    pub(super) description: Option<String>,
    pub(super) discount_type: String,
    pub(super) discount_value: i64,
    pub(super) max_discount_amount: Option<i64>,
    pub(super) currency: String,
    pub(super) starts_at: DateTime<Utc>,
    pub(super) ends_at: Option<DateTime<Utc>>,
    pub(super) min_subtotal_amount: i64,
    pub(super) max_redemptions: Option<i32>,
    pub(super) max_redemptions_per_client: Option<i32>,
    pub(super) conditions_version: i16,
    pub(super) conditions: serde_json::Value,
    pub(super) priority: i32,
    pub(super) is_stackable: bool,
    pub(super) is_public: bool,
    pub(super) is_active: bool,
    pub(super) metadata: serde_json::Value,
    pub(super) created_at: DateTime<Utc>,
    pub(super) updated_at: DateTime<Utc>,
    pub(super) deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
pub(super) struct OfferTargetRow {
    pub(super) id: Uuid,
    pub(super) offer_id: Uuid,
    pub(super) scope_type: String,
    pub(super) target_id: Option<Uuid>,
}

#[derive(Debug, FromRow)]
pub(super) struct OfferRedemptionRow {
    pub(super) id: Uuid,
    pub(super) tenant_id: Uuid,
    pub(super) offer_id: Uuid,
    pub(super) idempotency_key: String,
    pub(super) request_hash: String,
    pub(super) client_id: Option<Uuid>,
    pub(super) reference_type: String,
    pub(super) reference_id: Option<Uuid>,
    pub(super) currency: String,
    pub(super) discount_amount_snapshot: i64,
    pub(super) subtotal_snapshot: i64,
    pub(super) coupon_code_snapshot: Option<String>,
    pub(super) evaluated_at: DateTime<Utc>,
    pub(super) schedule_at: Option<DateTime<Utc>>,
    pub(super) conditions_snapshot: serde_json::Value,
    pub(super) status: String,
    pub(super) reversed_at: Option<DateTime<Utc>>,
    pub(super) metadata: serde_json::Value,
    pub(super) created_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
pub(super) struct RedemptionCountRow {
    pub(super) offer_id: Uuid,
    pub(super) total_applied: i64,
    pub(super) client_applied: i64,
}

pub(super) fn map_target_row(row: OfferTargetRow) -> Result<OfferTarget, AppError> {
    Ok(OfferTarget {
        id: row.id,
        scope_type: TargetScopeType::from_str(&row.scope_type)?,
        target_id: row.target_id,
    })
}

pub(super) fn map_offer_row(row: OfferRow, targets: Vec<OfferTarget>) -> Result<Offer, AppError> {
    let conditions: OfferConditionsV1 = serde_json::from_value(row.conditions).map_err(|e| {
        AppError::InternalServerError(format!("Failed to deserialize offer conditions: {e}"))
    })?;

    Ok(Offer {
        id: row.id,
        tenant_id: row.tenant_id,
        offer_type: OfferType::from_str(&row.offer_type)?,
        code: row.code,
        name: row.name,
        description: row.description,
        discount_type: DiscountType::from_str(&row.discount_type)?,
        discount_value: row.discount_value,
        max_discount_amount: row.max_discount_amount,
        currency: row.currency,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        min_subtotal_amount: row.min_subtotal_amount,
        max_redemptions: row.max_redemptions,
        max_redemptions_per_client: row.max_redemptions_per_client,
        conditions_version: row.conditions_version,
        conditions,
        priority: row.priority,
        is_stackable: row.is_stackable,
        is_public: row.is_public,
        is_active: row.is_active,
        metadata: row.metadata,
        targets,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
    })
}

pub(super) fn map_redemption_row(row: OfferRedemptionRow) -> Result<OfferRedemption, AppError> {
    Ok(OfferRedemption {
        id: row.id,
        tenant_id: row.tenant_id,
        offer_id: row.offer_id,
        idempotency_key: row.idempotency_key,
        client_id: row.client_id,
        reference_type: RedemptionReferenceType::from_str(&row.reference_type)?,
        reference_id: row.reference_id,
        currency: row.currency,
        discount_amount_snapshot: row.discount_amount_snapshot,
        subtotal_snapshot: row.subtotal_snapshot,
        coupon_code_snapshot: row.coupon_code_snapshot,
        evaluated_at: row.evaluated_at,
        schedule_at: row.schedule_at,
        conditions_snapshot: row.conditions_snapshot,
        status: RedemptionStatus::from_str(&row.status)?,
        reversed_at: row.reversed_at,
        metadata: row.metadata,
        created_at: row.created_at,
    })
}

pub(super) fn map_db_error(e: sqlx::Error, context: &str) -> AppError {
    if let sqlx::Error::Database(ref db_err) = e {
        if db_err.code().as_deref() == Some("23505") {
            let constraint = db_err.constraint().unwrap_or_default();
            if constraint == "uq_offers_tenant_code_active" {
                return AppError::Conflict(
                    "An active coupon with this code already exists for this tenant".to_string(),
                );
            }
            return AppError::Conflict(format!("Unique constraint violation ({constraint})"));
        }
    }
    AppError::DatabaseError(format!("{context}: {e}"))
}

pub(super) async fn load_targets_for_offers(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    offer_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<OfferTarget>>, AppError> {
    if offer_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows: Vec<OfferTargetRow> = sqlx::query_as(
        "SELECT id, offer_id, scope_type, target_id \
         FROM offer_targets \
         WHERE tenant_id = $1 AND offer_id = ANY($2) \
         ORDER BY created_at ASC, id ASC",
    )
    .bind(tenant_id)
    .bind(offer_ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| map_db_error(e, "Failed to load offer targets"))?;

    let mut map: HashMap<Uuid, Vec<OfferTarget>> = HashMap::new();
    for r in rows {
        let offer_id = r.offer_id;
        map.entry(offer_id).or_default().push(map_target_row(r)?);
    }
    Ok(map)
}

pub(super) async fn insert_targets(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    offer_id: Uuid,
    targets: &[OfferTargetInput],
) -> Result<Vec<OfferTarget>, AppError> {
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let scope_types: Vec<&str> = targets.iter().map(|t| t.scope_type.as_str()).collect();
    let target_ids: Vec<Option<Uuid>> = targets.iter().map(|t| t.target_id).collect();
    let rows: Vec<OfferTargetRow> = sqlx::query_as(
        "INSERT INTO offer_targets (tenant_id, offer_id, scope_type, target_id) \
         SELECT $1, $2, v.scope_type, v.target_id \
         FROM UNNEST($3::text[], $4::uuid[]) AS v(scope_type, target_id) \
         RETURNING id, offer_id, scope_type, target_id",
    )
    .bind(tenant_id)
    .bind(offer_id)
    .bind(&scope_types)
    .bind(&target_ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| map_db_error(e, "Failed to insert offer targets"))?;

    rows.into_iter().map(map_target_row).collect()
}

pub(super) async fn load_counts_for_offers(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    offer_ids: &[Uuid],
    client_id: Option<Uuid>,
) -> Result<HashMap<Uuid, OfferRedemptionCounts>, AppError> {
    if offer_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows: Vec<RedemptionCountRow> = sqlx::query_as(
        "SELECT offer_id, \
                COUNT(*)::BIGINT AS total_applied, \
                COUNT(*) FILTER (WHERE $3::UUID IS NOT NULL AND client_id = $3)::BIGINT AS client_applied \
         FROM offer_redemptions \
         WHERE tenant_id = $1 AND offer_id = ANY($2) AND status = 'APPLIED' \
         GROUP BY offer_id",
    )
    .bind(tenant_id)
    .bind(offer_ids)
    .bind(client_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| map_db_error(e, "Failed to load offer redemption counts"))?;

    let mut map = HashMap::with_capacity(rows.len());
    for r in rows {
        map.insert(
            r.offer_id,
            OfferRedemptionCounts {
                total_applied: r.total_applied,
                client_applied: r.client_applied,
            },
        );
    }
    Ok(map)
}

pub(super) const OFFER_SELECT_COLS: &str = "\
    id, tenant_id, offer_type, code, name, description, discount_type, discount_value, \
    max_discount_amount, currency, starts_at, ends_at, min_subtotal_amount, \
    max_redemptions, max_redemptions_per_client, conditions_version, conditions, \
    priority, is_stackable, is_public, is_active, metadata, created_at, updated_at, deleted_at";

pub(super) const REDEMPTION_SELECT_COLS: &str = "\
    id, tenant_id, offer_id, idempotency_key, request_hash, client_id, reference_type, \
    reference_id, currency, discount_amount_snapshot, subtotal_snapshot, coupon_code_snapshot, \
    evaluated_at, schedule_at, conditions_snapshot, status, reversed_at, metadata, created_at";
