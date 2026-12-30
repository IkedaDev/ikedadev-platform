use super::criteria_sql::{append_movement_filter, append_movement_order_by};
use super::expiration::{
    ensure_active_warehouse, ensure_and_lock_stock_level, expire_item_reservations_locked,
    StockLevelRow,
};
use crate::domain::models::{MovementType, StockMovement, TransferMovementsResult};
use crate::domain::repositories::{
    ListMovementsFilter, MovementRepository, RecordMovementData, RecordTransferData,
};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct StockMovementRow {
    id: Uuid,
    tenant_id: Uuid,
    warehouse_id: Uuid,
    catalog_item_id: Uuid,
    variant_id: Option<Uuid>,
    movement_type: String,
    quantity_delta: i64,
    balance_after: i64,
    reason: Option<String>,
    reference_type: Option<String>,
    reference_id: Option<Uuid>,
    actor_id: Option<Uuid>,
    idempotency_key: Option<String>,
    request_hash: Option<String>,
    created_at: DateTime<Utc>,
}

fn verify_idempotency_hash(stored: Option<&str>, incoming: &str) -> Result<(), AppError> {
    if let Some(existing_hash) = stored {
        if existing_hash != incoming {
            return Err(AppError::Conflict(
                "Idempotency-Key already used with a different request payload".to_string(),
            ));
        }
    }
    Ok(())
}

impl TryFrom<StockMovementRow> for StockMovement {
    type Error = AppError;

    fn try_from(r: StockMovementRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            warehouse_id: r.warehouse_id,
            catalog_item_id: r.catalog_item_id,
            variant_id: r.variant_id,
            movement_type: MovementType::parse_db(&r.movement_type)?,
            quantity_delta: r.quantity_delta,
            balance_after: r.balance_after,
            reason: r.reason,
            reference_type: r.reference_type,
            reference_id: r.reference_id,
            actor_id: r.actor_id,
            idempotency_key: r.idempotency_key,
            created_at: r.created_at,
        })
    }
}

pub struct SqlxMovementRepository {
    pool: PgPool,
}

impl SqlxMovementRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl MovementRepository for SqlxMovementRepository {
    async fn record_movement(
        &self,
        tenant_id: Uuid,
        data: RecordMovementData,
    ) -> Result<(StockMovement, bool), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Fast-path idempotency replay check before locking
        if let Some((existing, stored_hash)) =
            find_movement_by_key(&mut tx, tenant_id, &data.idempotency_key).await?
        {
            verify_idempotency_hash(stored_hash.as_deref(), &data.request_hash)?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((existing, true));
        }

        ensure_active_warehouse(&mut tx, tenant_id, data.warehouse_id).await?;

        // Ensure row exists & acquire pessimistic FOR UPDATE lock
        let mut stock = ensure_and_lock_stock_level(
            &mut tx,
            tenant_id,
            data.warehouse_id,
            data.catalog_item_id,
            data.variant_id,
        )
        .await?;

        // Re-check idempotency after acquiring row lock so concurrent identical keys serialize cleanly
        if let Some((existing, stored_hash)) =
            find_movement_by_key(&mut tx, tenant_id, &data.idempotency_key).await?
        {
            verify_idempotency_hash(stored_hash.as_deref(), &data.request_hash)?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((existing, true));
        }

        // Lazy expiration of overdue reservations on this locked stock_level
        expire_item_reservations_locked(&mut tx, tenant_id, &mut stock).await?;

        let new_on_hand = stock
            .on_hand
            .checked_add(data.quantity_delta)
            .ok_or_else(|| AppError::Conflict("Stock balance overflow".to_string()))?;

        if !stock.allow_backorder && new_on_hand < stock.reserved {
            let available = stock.on_hand.saturating_sub(stock.reserved);
            return Err(AppError::Conflict(format!(
                "Insufficient available stock: available={available}, requested_delta={}",
                data.quantity_delta
            )));
        }

        sqlx::query(
            r#"
            UPDATE stock_levels
            SET on_hand = $1, updated_at = NOW()
            WHERE tenant_id = $2 AND id = $3
            "#,
        )
        .bind(new_on_hand)
        .bind(tenant_id)
        .bind(stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to update stock balance"))?;

        let row = sqlx::query_as::<_, StockMovementRow>(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key, request_hash
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      movement_type, quantity_delta, balance_after, reason,
                      reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at
            "#,
        )
        .bind(tenant_id)
        .bind(data.warehouse_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(data.movement_type.as_str())
        .bind(data.quantity_delta)
        .bind(new_on_hand)
        .bind(&data.reason)
        .bind(&data.reference_type)
        .bind(data.reference_id)
        .bind(data.actor_id)
        .bind(&data.idempotency_key)
        .bind(&data.request_hash)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append stock_movement"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok((StockMovement::try_from(row)?, false))
    }

    async fn record_transfer(
        &self,
        tenant_id: Uuid,
        data: RecordTransferData,
    ) -> Result<(TransferMovementsResult, bool), AppError> {
        let out_key = format!("{}:out", data.idempotency_key);
        let in_key = format!("{}:in", data.idempotency_key);

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Fast-path idempotency replay check for transfer pair
        if let Some(replayed) =
            find_transfer_by_keys(&mut tx, tenant_id, &out_key, &in_key, &data.request_hash).await?
        {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((replayed, true));
        }

        ensure_active_warehouse(&mut tx, tenant_id, data.from_warehouse_id).await?;
        ensure_active_warehouse(&mut tx, tenant_id, data.to_warehouse_id).await?;

        // Ensure both stock_levels rows exist inside the same transaction (eliminates first-row race)
        for wid in [data.from_warehouse_id, data.to_warehouse_id] {
            sqlx::query(
                r#"
                INSERT INTO stock_levels (tenant_id, warehouse_id, catalog_item_id, variant_id)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT ON CONSTRAINT uq_stock_levels_tenant_wh_item_variant DO NOTHING
                "#,
            )
            .bind(tenant_id)
            .bind(wid)
            .bind(data.catalog_item_id)
            .bind(data.variant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to ensure transfer stock_levels row: {e}"))
            })?;
        }

        // Deterministic ORDER BY id ASC FOR UPDATE prevents AB/BA deadlocks on opposite transfers
        let mut locked_rows = sqlx::query_as::<_, StockLevelRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   on_hand, reserved, reorder_point, allow_backorder, updated_at
            FROM stock_levels
            WHERE tenant_id = $1
              AND catalog_item_id = $2
              AND variant_id IS NOT DISTINCT FROM $3
              AND warehouse_id IN ($4, $5)
            ORDER BY id ASC
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(data.from_warehouse_id)
        .bind(data.to_warehouse_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to lock stock_levels for transfer: {e}"))
        })?;

        // Re-check idempotency after acquiring deterministic row locks
        if let Some(replayed) =
            find_transfer_by_keys(&mut tx, tenant_id, &out_key, &in_key, &data.request_hash).await?
        {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((replayed, true));
        }

        if locked_rows.len() != 2 {
            return Err(AppError::InternalServerError(
                "Expected two stock_levels rows for warehouse transfer".to_string(),
            ));
        }

        // Expire overdue reservations on both locked rows
        for row in &mut locked_rows {
            expire_item_reservations_locked(&mut tx, tenant_id, row).await?;
        }

        let (from_stock, to_stock) = if locked_rows[0].warehouse_id == data.from_warehouse_id {
            (&locked_rows[0], &locked_rows[1])
        } else {
            (&locked_rows[1], &locked_rows[0])
        };

        let new_from_on_hand = from_stock
            .on_hand
            .checked_sub(data.quantity)
            .ok_or_else(|| AppError::Conflict("Source stock balance underflow".to_string()))?;

        if !from_stock.allow_backorder && new_from_on_hand < from_stock.reserved {
            let available = from_stock.on_hand.saturating_sub(from_stock.reserved);
            return Err(AppError::Conflict(format!(
                "Insufficient available stock in source warehouse: available={available}, requested={}",
                data.quantity
            )));
        }

        let new_to_on_hand = to_stock
            .on_hand
            .checked_add(data.quantity)
            .ok_or_else(|| AppError::Conflict("Destination stock balance overflow".to_string()))?;

        sqlx::query(
            r#"
            UPDATE stock_levels
            SET on_hand = $1, updated_at = NOW()
            WHERE tenant_id = $2 AND id = $3
            "#,
        )
        .bind(new_from_on_hand)
        .bind(tenant_id)
        .bind(from_stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to deduct source stock balance"))?;

        sqlx::query(
            r#"
            UPDATE stock_levels
            SET on_hand = $1, updated_at = NOW()
            WHERE tenant_id = $2 AND id = $3
            "#,
        )
        .bind(new_to_on_hand)
        .bind(tenant_id)
        .bind(to_stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to credit destination stock balance"))?;

        let neg_qty = data
            .quantity
            .checked_neg()
            .ok_or_else(|| AppError::Conflict("Quantity negation overflow".to_string()))?;

        let out_row = sqlx::query_as::<_, StockMovementRow>(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key, request_hash
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      movement_type, quantity_delta, balance_after, reason,
                      reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at
            "#,
        )
        .bind(tenant_id)
        .bind(data.from_warehouse_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(MovementType::TransferOut.as_str())
        .bind(neg_qty)
        .bind(new_from_on_hand)
        .bind(&data.reason)
        .bind(&data.reference_type)
        .bind(data.reference_id)
        .bind(data.actor_id)
        .bind(&out_key)
        .bind(&data.request_hash)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append TRANSFER_OUT movement"))?;

        let in_row = sqlx::query_as::<_, StockMovementRow>(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key, request_hash
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      movement_type, quantity_delta, balance_after, reason,
                      reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at
            "#,
        )
        .bind(tenant_id)
        .bind(data.to_warehouse_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(MovementType::TransferIn.as_str())
        .bind(data.quantity)
        .bind(new_to_on_hand)
        .bind(&data.reason)
        .bind(&data.reference_type)
        .bind(data.reference_id)
        .bind(data.actor_id)
        .bind(&in_key)
        .bind(&data.request_hash)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append TRANSFER_IN movement"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok((
            TransferMovementsResult {
                out_movement: StockMovement::try_from(out_row)?,
                in_movement: StockMovement::try_from(in_row)?,
            },
            false,
        ))
    }

    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListMovementsFilter,
    ) -> Result<(Vec<StockMovement>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM stock_movements WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        apply_movement_list_filters(&mut count_qb, filter);

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to count stock_movements: {e}"))
            })?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id, \
             movement_type, quantity_delta, balance_after, reason, \
             reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at \
             FROM stock_movements WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        apply_movement_list_filters(&mut data_qb, filter);
        data_qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
        data_qb.push_bind(i64::from(filter.limit));
        data_qb.push(" OFFSET ");
        data_qb.push_bind(i64::from(filter.page.saturating_sub(1)) * i64::from(filter.limit));

        let rows: Vec<StockMovementRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to list stock_movements: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let movements = rows
            .into_iter()
            .map(StockMovement::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        Ok((movements, total.max(0) as u64))
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<StockMovement>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM stock_movements WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        if let Some(ref filter) = criteria.filter {
            count_qb.push(" AND ");
            append_movement_filter(&mut count_qb, filter)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to count stock_movements search: {e}"))
            })?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id, \
             movement_type, quantity_delta, balance_after, reason, \
             reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at \
             FROM stock_movements WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        if let Some(ref filter) = criteria.filter {
            data_qb.push(" AND ");
            append_movement_filter(&mut data_qb, filter)?;
        }
        append_movement_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;

        let pag = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pag.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pag.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows: Vec<StockMovementRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to search stock_movements: {e}"))
            })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let movements = rows
            .into_iter()
            .map(StockMovement::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        Ok((movements, total.max(0) as u64))
    }
}

async fn find_movement_by_key(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    tenant_id: Uuid,
    idempotency_key: &str,
) -> Result<Option<(StockMovement, Option<String>)>, AppError> {
    let row = sqlx::query_as::<_, StockMovementRow>(
        r#"
        SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
               movement_type, quantity_delta, balance_after, reason,
               reference_type, reference_id, actor_id, idempotency_key, request_hash, created_at
        FROM stock_movements
        WHERE tenant_id = $1 AND idempotency_key = $2
        "#,
    )
    .bind(tenant_id)
    .bind(idempotency_key)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to check movement idempotency: {e}")))?;

    match row {
        Some(r) => {
            let stored_hash = r.request_hash.clone();
            Ok(Some((StockMovement::try_from(r)?, stored_hash)))
        }
        None => Ok(None),
    }
}

async fn find_transfer_by_keys(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    tenant_id: Uuid,
    out_key: &str,
    in_key: &str,
    incoming_hash: &str,
) -> Result<Option<TransferMovementsResult>, AppError> {
    let out_opt = find_movement_by_key(tx, tenant_id, out_key).await?;
    let Some((out_movement, out_hash)) = out_opt else {
        return Ok(None);
    };
    verify_idempotency_hash(out_hash.as_deref(), incoming_hash)?;

    let in_opt = find_movement_by_key(tx, tenant_id, in_key).await?;
    let Some((in_movement, in_hash)) = in_opt else {
        return Err(AppError::InternalServerError(
            "Incomplete transfer idempotency state detected".to_string(),
        ));
    };
    verify_idempotency_hash(in_hash.as_deref(), incoming_hash)?;

    Ok(Some(TransferMovementsResult {
        out_movement,
        in_movement,
    }))
}

fn apply_movement_list_filters(qb: &mut QueryBuilder<'_, Postgres>, filter: &ListMovementsFilter) {
    if let Some(wid) = filter.warehouse_id {
        qb.push(" AND warehouse_id = ");
        qb.push_bind(wid);
    }
    if let Some(item_id) = filter.catalog_item_id {
        qb.push(" AND catalog_item_id = ");
        qb.push_bind(item_id);
    }
    if let Some(vid) = filter.variant_id {
        qb.push(" AND variant_id = ");
        qb.push_bind(vid);
    }
    if let Some(mt) = filter.movement_type {
        qb.push(" AND movement_type = ");
        qb.push_bind(mt.as_str());
    }
}
