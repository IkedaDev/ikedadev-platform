use crate::application::use_cases::redemption_use_cases::coupon_rejection_to_redeem_error;
use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferTarget, OfferTargetInput,
    OfferType, PublicActiveOffer, RedemptionReferenceType, RedemptionStatus, TargetScopeType,
};
use crate::domain::repositories::{
    CreateOfferData, OfferRedemptionCounts, OfferRepository, RedemptionExecutionInput,
    RedemptionExecutionResult, UpdateOfferData,
};
use crate::domain::services::offer_evaluator::validate_and_compute_line_subtotals;
use crate::domain::services::{evaluate_offers, CouponStatus, EvaluationInput};
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder, Transaction};
use std::collections::HashMap;
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct OfferRow {
    id: Uuid,
    tenant_id: Uuid,
    offer_type: String,
    code: Option<String>,
    name: String,
    description: Option<String>,
    discount_type: String,
    discount_value: i64,
    max_discount_amount: Option<i64>,
    currency: String,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    min_subtotal_amount: i64,
    max_redemptions: Option<i32>,
    max_redemptions_per_client: Option<i32>,
    conditions_version: i16,
    conditions: serde_json::Value,
    priority: i32,
    is_stackable: bool,
    is_public: bool,
    is_active: bool,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
struct OfferTargetRow {
    id: Uuid,
    offer_id: Uuid,
    scope_type: String,
    target_id: Option<Uuid>,
}

#[derive(Debug, FromRow)]
struct OfferRedemptionRow {
    id: Uuid,
    tenant_id: Uuid,
    offer_id: Uuid,
    idempotency_key: String,
    request_hash: String,
    client_id: Option<Uuid>,
    reference_type: String,
    reference_id: Option<Uuid>,
    currency: String,
    discount_amount_snapshot: i64,
    subtotal_snapshot: i64,
    coupon_code_snapshot: Option<String>,
    evaluated_at: DateTime<Utc>,
    schedule_at: Option<DateTime<Utc>>,
    conditions_snapshot: serde_json::Value,
    status: String,
    reversed_at: Option<DateTime<Utc>>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct RedemptionCountRow {
    offer_id: Uuid,
    total_applied: i64,
    client_applied: i64,
}

fn map_target_row(row: OfferTargetRow) -> Result<OfferTarget, AppError> {
    Ok(OfferTarget {
        id: row.id,
        scope_type: TargetScopeType::from_str(&row.scope_type)?,
        target_id: row.target_id,
    })
}

fn map_offer_row(row: OfferRow, targets: Vec<OfferTarget>) -> Result<Offer, AppError> {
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

fn map_redemption_row(row: OfferRedemptionRow) -> Result<OfferRedemption, AppError> {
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

fn map_db_error(e: sqlx::Error, context: &str) -> AppError {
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

async fn load_targets_for_offers(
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

async fn insert_targets(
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

async fn load_counts_for_offers(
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

const OFFER_SELECT_COLS: &str = "\
    id, tenant_id, offer_type, code, name, description, discount_type, discount_value, \
    max_discount_amount, currency, starts_at, ends_at, min_subtotal_amount, \
    max_redemptions, max_redemptions_per_client, conditions_version, conditions, \
    priority, is_stackable, is_public, is_active, metadata, created_at, updated_at, deleted_at";

const REDEMPTION_SELECT_COLS: &str = "\
    id, tenant_id, offer_id, idempotency_key, request_hash, client_id, reference_type, \
    reference_id, currency, discount_amount_snapshot, subtotal_snapshot, coupon_code_snapshot, \
    evaluated_at, schedule_at, conditions_snapshot, status, reversed_at, metadata, created_at";

/// PostgreSQL/SQLx implementation of `OfferRepository` with strict RLS and transactional locking.
pub struct SqlxOfferRepository {
    pool: PgPool,
}

impl SqlxOfferRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl OfferRepository for SqlxOfferRepository {
    async fn create(&self, tenant_id: Uuid, data: CreateOfferData) -> Result<Offer, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let conditions_json = serde_json::to_value(&data.conditions).map_err(|e| {
            AppError::InternalServerError(format!("Failed to serialize conditions: {e}"))
        })?;

        let sql = format!(
            "INSERT INTO offers ( \
                tenant_id, offer_type, code, name, description, discount_type, discount_value, \
                max_discount_amount, currency, starts_at, ends_at, min_subtotal_amount, \
                max_redemptions, max_redemptions_per_client, conditions_version, conditions, \
                priority, is_stackable, is_public, is_active, metadata \
            ) VALUES ( \
                $1, $2, $3, $4, $5, $6, $7, \
                $8, $9, $10, $11, $12, \
                $13, $14, $15, $16, \
                $17, $18, $19, $20, $21 \
            ) RETURNING {OFFER_SELECT_COLS}"
        );

        let row: OfferRow = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(data.offer_type.as_str())
            .bind(&data.code)
            .bind(&data.name)
            .bind(&data.description)
            .bind(data.discount_type.as_str())
            .bind(data.discount_value)
            .bind(data.max_discount_amount)
            .bind(&data.currency)
            .bind(data.starts_at)
            .bind(data.ends_at)
            .bind(data.min_subtotal_amount)
            .bind(data.max_redemptions)
            .bind(data.max_redemptions_per_client)
            .bind(data.conditions_version)
            .bind(conditions_json)
            .bind(data.priority)
            .bind(data.is_stackable)
            .bind(data.is_public)
            .bind(data.is_active)
            .bind(&data.metadata)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to insert offer"))?;

        let targets = insert_targets(&mut tx, tenant_id, row.id, &data.targets).await?;
        tx.commit()
            .await
            .map_err(|e| map_db_error(e, "Failed to commit offer creation"))?;

        map_offer_row(row, targets)
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Offer>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let sql = format!(
            "SELECT {OFFER_SELECT_COLS} FROM offers \
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL"
        );
        let row: Option<OfferRow> = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to fetch offer by id"))?;

        let Some(row) = row else {
            tx.commit().await.ok();
            return Ok(None);
        };

        let mut targets_map = load_targets_for_offers(&mut tx, tenant_id, &[row.id]).await?;
        tx.commit().await.ok();

        let targets = targets_map.remove(&row.id).unwrap_or_default();
        Ok(Some(map_offer_row(row, targets)?))
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateOfferData,
    ) -> Result<Offer, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let conditions_json = serde_json::to_value(&data.conditions).map_err(|e| {
            AppError::InternalServerError(format!("Failed to serialize conditions: {e}"))
        })?;

        let sql = format!(
            "UPDATE offers SET \
                name = $3, description = $4, discount_type = $5, discount_value = $6, \
                max_discount_amount = $7, currency = $8, starts_at = $9, ends_at = $10, \
                min_subtotal_amount = $11, max_redemptions = $12, max_redemptions_per_client = $13, \
                conditions_version = $14, conditions = $15, priority = $16, is_stackable = $17, \
                is_public = $18, is_active = $19, metadata = $20, updated_at = NOW() \
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL \
             RETURNING {OFFER_SELECT_COLS}"
        );

        let row: Option<OfferRow> = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(id)
            .bind(&data.name)
            .bind(&data.description)
            .bind(data.discount_type.as_str())
            .bind(data.discount_value)
            .bind(data.max_discount_amount)
            .bind(&data.currency)
            .bind(data.starts_at)
            .bind(data.ends_at)
            .bind(data.min_subtotal_amount)
            .bind(data.max_redemptions)
            .bind(data.max_redemptions_per_client)
            .bind(data.conditions_version)
            .bind(conditions_json)
            .bind(data.priority)
            .bind(data.is_stackable)
            .bind(data.is_public)
            .bind(data.is_active)
            .bind(&data.metadata)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to update offer"))?;

        let Some(row) = row else {
            return Err(AppError::NotFound(format!("Offer {id} not found")));
        };

        let targets = if let Some(new_targets) = data.targets {
            sqlx::query("DELETE FROM offer_targets WHERE tenant_id = $1 AND offer_id = $2")
                .bind(tenant_id)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| map_db_error(e, "Failed to replace offer targets"))?;
            insert_targets(&mut tx, tenant_id, id, &new_targets).await?
        } else {
            let mut map = load_targets_for_offers(&mut tx, tenant_id, &[id]).await?;
            map.remove(&id).unwrap_or_default()
        };

        tx.commit()
            .await
            .map_err(|e| map_db_error(e, "Failed to commit offer update"))?;

        map_offer_row(row, targets)
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE offers SET deleted_at = NOW(), is_active = false, updated_at = NOW() \
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_db_error(e, "Failed to soft delete offer"))?;

        tx.commit()
            .await
            .map_err(|e| map_db_error(e, "Failed to commit offer soft delete"))?;

        Ok(res.rows_affected() > 0)
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Offer>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*)::BIGINT FROM offers WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        count_qb.push(" AND deleted_at IS NULL");
        if let Some(ref filters) = criteria.filter {
            count_qb.push(" AND ");
            criteria_sql::append_filter_group(&mut count_qb, filters)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to count offers"))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(format!(
            "SELECT {OFFER_SELECT_COLS} FROM offers WHERE tenant_id = "
        ));
        data_qb.push_bind(tenant_id);
        data_qb.push(" AND deleted_at IS NULL");
        if let Some(ref filters) = criteria.filter {
            data_qb.push(" AND ");
            criteria_sql::append_filter_group(&mut data_qb, filters)?;
        }
        criteria_sql::append_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;

        let pag = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pag.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pag.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows: Vec<OfferRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to search offers"))?;

        let offer_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        let mut targets_map = load_targets_for_offers(&mut tx, tenant_id, &offer_ids).await?;
        tx.commit().await.ok();

        let mut offers = Vec::with_capacity(rows.len());
        for r in rows {
            let targets = targets_map.remove(&r.id).unwrap_or_default();
            offers.push(map_offer_row(r, targets)?);
        }

        Ok((offers, u64::try_from(total).unwrap_or(0)))
    }

    async fn list_public_active(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<Vec<PublicActiveOffer>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let sql = format!(
            "SELECT {OFFER_SELECT_COLS} FROM offers \
             WHERE tenant_id = $1 \
               AND deleted_at IS NULL \
               AND offer_type = 'PROMOTION' \
               AND is_public = true \
               AND is_active = true \
               AND starts_at <= $2 \
               AND (ends_at IS NULL OR ends_at > $2) \
             ORDER BY priority DESC, created_at ASC, id ASC"
        );

        let rows: Vec<OfferRow> = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(now)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to list public active offers"))?;

        let offer_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        let mut targets_map = load_targets_for_offers(&mut tx, tenant_id, &offer_ids).await?;
        tx.commit().await.ok();

        let mut result = Vec::with_capacity(rows.len());
        for r in rows {
            let targets = targets_map.remove(&r.id).unwrap_or_default();
            result.push(map_offer_row(r, targets)?.into());
        }
        Ok(result)
    }

    async fn load_evaluation_candidates(
        &self,
        tenant_id: Uuid,
        currency: &str,
        coupon_code: Option<&str>,
        client_id: Option<Uuid>,
    ) -> Result<
        (
            Vec<Offer>,
            Option<Offer>,
            HashMap<Uuid, OfferRedemptionCounts>,
        ),
        AppError,
    > {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let sql = format!(
            "SELECT {OFFER_SELECT_COLS} FROM offers \
             WHERE tenant_id = $1 \
               AND deleted_at IS NULL \
               AND ( \
                   (offer_type = 'PROMOTION' AND is_active = true AND currency = $2) \
                   OR ($3::VARCHAR IS NOT NULL AND offer_type = 'COUPON' AND code = $3) \
               ) \
             ORDER BY id ASC"
        );

        let rows: Vec<OfferRow> = sqlx::query_as(&sql)
            .bind(tenant_id)
            .bind(currency)
            .bind(coupon_code)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_db_error(e, "Failed to load evaluation candidates"))?;

        let offer_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        let mut targets_map = load_targets_for_offers(&mut tx, tenant_id, &offer_ids).await?;
        let counts = load_counts_for_offers(&mut tx, tenant_id, &offer_ids, client_id).await?;
        tx.commit().await.ok();

        let mut promotions = Vec::new();
        let mut coupon = None;

        for r in rows {
            let targets = targets_map.remove(&r.id).unwrap_or_default();
            let offer = map_offer_row(r, targets)?;
            match offer.offer_type {
                OfferType::Promotion => promotions.push(offer),
                OfferType::Coupon => coupon = Some(offer),
            }
        }

        Ok((promotions, coupon, counts))
    }

    async fn execute_redemption(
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

    async fn reverse_redemption(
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

    async fn list_redemptions_by_offer(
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
