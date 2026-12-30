use super::expiration::{
    ensure_active_warehouse, ensure_and_lock_stock_level, expire_item_reservations_locked,
    expire_overdue_for_tenant,
};
use crate::domain::models::{
    ExpireReservationsResult, MovementType, ReservationStatus, StockReservation,
};
use crate::domain::repositories::{
    CreateReservationData, ListReservationsFilter, ReservationRepository,
};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct StockReservationRow {
    id: Uuid,
    tenant_id: Uuid,
    warehouse_id: Uuid,
    catalog_item_id: Uuid,
    variant_id: Option<Uuid>,
    quantity: i64,
    status: String,
    reference_type: Option<String>,
    reference_id: Option<Uuid>,
    idempotency_key: Option<String>,
    request_hash: Option<String>,
    expires_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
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

impl TryFrom<StockReservationRow> for StockReservation {
    type Error = AppError;

    fn try_from(r: StockReservationRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            warehouse_id: r.warehouse_id,
            catalog_item_id: r.catalog_item_id,
            variant_id: r.variant_id,
            quantity: r.quantity,
            status: ReservationStatus::parse_db(&r.status)?,
            reference_type: r.reference_type,
            reference_id: r.reference_id,
            idempotency_key: r.idempotency_key,
            expires_at: r.expires_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

pub struct SqlxReservationRepository {
    pool: PgPool,
}

impl SqlxReservationRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl ReservationRepository for SqlxReservationRepository {
    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListReservationsFilter,
    ) -> Result<(Vec<StockReservation>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        expire_overdue_for_tenant(&mut tx, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM stock_reservations WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        apply_reservation_filters(&mut count_qb, filter);

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to count stock_reservations: {e}"))
            })?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id, \
             quantity, status, reference_type, reference_id, idempotency_key, request_hash, \
             expires_at, created_at, updated_at \
             FROM stock_reservations WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        apply_reservation_filters(&mut data_qb, filter);
        data_qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
        data_qb.push_bind(i64::from(filter.limit));
        data_qb.push(" OFFSET ");
        data_qb.push_bind(i64::from(filter.page.saturating_sub(1)) * i64::from(filter.limit));

        let rows: Vec<StockReservationRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to list stock_reservations: {e}"))
            })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let reservations = rows
            .into_iter()
            .map(StockReservation::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        Ok((reservations, total.max(0) as u64))
    }

    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateReservationData,
    ) -> Result<(StockReservation, bool), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Fast-path idempotency check
        if let Some((existing, stored_hash)) =
            find_reservation_by_key(&mut tx, tenant_id, &data.idempotency_key).await?
        {
            verify_idempotency_hash(stored_hash.as_deref(), &data.request_hash)?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((existing, true));
        }

        ensure_active_warehouse(&mut tx, tenant_id, data.warehouse_id).await?;

        let mut stock = ensure_and_lock_stock_level(
            &mut tx,
            tenant_id,
            data.warehouse_id,
            data.catalog_item_id,
            data.variant_id,
        )
        .await?;

        // Re-check idempotency after acquiring FOR UPDATE lock
        if let Some((existing, stored_hash)) =
            find_reservation_by_key(&mut tx, tenant_id, &data.idempotency_key).await?
        {
            verify_idempotency_hash(stored_hash.as_deref(), &data.request_hash)?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok((existing, true));
        }

        // Lazy expiration of overdue reservations on this stock_level
        expire_item_reservations_locked(&mut tx, tenant_id, &mut stock).await?;

        let new_reserved = stock
            .reserved
            .checked_add(data.quantity)
            .ok_or_else(|| AppError::Conflict("Reserved balance overflow".to_string()))?;

        if !stock.allow_backorder && stock.on_hand < new_reserved {
            let available = stock.on_hand.saturating_sub(stock.reserved);
            return Err(AppError::Conflict(format!(
                "Insufficient available stock for reservation: available={available}, requested={}",
                data.quantity
            )));
        }

        sqlx::query(
            r#"
            UPDATE stock_levels
            SET reserved = $1, updated_at = NOW()
            WHERE tenant_id = $2 AND id = $3
            "#,
        )
        .bind(new_reserved)
        .bind(tenant_id)
        .bind(stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to increment reserved stock"))?;

        let res_row = sqlx::query_as::<_, StockReservationRow>(
            r#"
            INSERT INTO stock_reservations (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                quantity, status, reference_type, reference_id, idempotency_key, request_hash, expires_at
            )
            VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8, $9, $10)
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                      expires_at, created_at, updated_at
            "#,
        )
        .bind(tenant_id)
        .bind(data.warehouse_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(data.quantity)
        .bind(&data.reference_type)
        .bind(data.reference_id)
        .bind(&data.idempotency_key)
        .bind(&data.request_hash)
        .bind(data.expires_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to insert stock_reservation"))?;

        let neg_qty = data
            .quantity
            .checked_neg()
            .ok_or_else(|| AppError::Conflict("Quantity overflow".to_string()))?;

        sqlx::query(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)
            "#,
        )
        .bind(tenant_id)
        .bind(data.warehouse_id)
        .bind(data.catalog_item_id)
        .bind(data.variant_id)
        .bind(MovementType::Reserve.as_str())
        .bind(neg_qty)
        .bind(stock.on_hand)
        .bind("Stock reserved")
        .bind(&data.reference_type)
        .bind(data.reference_id.or(Some(res_row.id)))
        .bind(data.actor_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append RESERVE movement"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok((StockReservation::try_from(res_row)?, false))
    }

    async fn commit(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
    ) -> Result<StockReservation, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, StockReservationRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                   expires_at, created_at, updated_at
            FROM stock_reservations
            WHERE tenant_id = $1 AND id = $2
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lookup reservation: {e}")))?;

        let Some(lookup) = existing else {
            return Err(AppError::NotFound(format!(
                "Reservation '{reservation_id}' not found"
            )));
        };

        // Always lock stock_levels BEFORE locking/mutating stock_reservations (consistent lock order)
        let mut stock = ensure_and_lock_stock_level(
            &mut tx,
            tenant_id,
            lookup.warehouse_id,
            lookup.catalog_item_id,
            lookup.variant_id,
        )
        .await?;

        // Expire any overdue reservations for this stock level (may expire target reservation itself!)
        expire_item_reservations_locked(&mut tx, tenant_id, &mut stock).await?;

        let current = sqlx::query_as::<_, StockReservationRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                   expires_at, created_at, updated_at
            FROM stock_reservations
            WHERE tenant_id = $1 AND id = $2
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock reservation: {e}")))?;

        let current_status = ReservationStatus::parse_db(&current.status)?;
        if current_status != ReservationStatus::Active {
            // Persist any lazy expiration that just occurred before returning 409 Conflict
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Err(AppError::Conflict(format!(
                "Reservation '{reservation_id}' cannot be committed from status '{}'",
                current_status.as_str()
            )));
        }

        let new_on_hand = stock
            .on_hand
            .checked_sub(current.quantity)
            .ok_or_else(|| AppError::Conflict("Stock balance underflow on commit".to_string()))?;
        let new_reserved = (stock.reserved - current.quantity).max(0);

        if !stock.allow_backorder && new_on_hand < new_reserved {
            return Err(AppError::Conflict(
                "Insufficient stock to commit reservation".to_string(),
            ));
        }

        sqlx::query(
            r#"
            UPDATE stock_levels
            SET on_hand = $1, reserved = $2, updated_at = NOW()
            WHERE tenant_id = $3 AND id = $4
            "#,
        )
        .bind(new_on_hand)
        .bind(new_reserved)
        .bind(tenant_id)
        .bind(stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to commit reservation stock balance"))?;

        let updated = sqlx::query_as::<_, StockReservationRow>(
            r#"
            UPDATE stock_reservations
            SET status = 'COMMITTED', updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                      expires_at, created_at, updated_at
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to mark reservation committed"))?;

        let neg_qty = current
            .quantity
            .checked_neg()
            .ok_or_else(|| AppError::Conflict("Quantity overflow".to_string()))?;

        sqlx::query(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)
            "#,
        )
        .bind(tenant_id)
        .bind(current.warehouse_id)
        .bind(current.catalog_item_id)
        .bind(current.variant_id)
        .bind(MovementType::Commit.as_str())
        .bind(neg_qty)
        .bind(new_on_hand)
        .bind("Reservation committed")
        .bind(&current.reference_type)
        .bind(current.reference_id.or(Some(reservation_id)))
        .bind(actor_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append COMMIT movement"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        StockReservation::try_from(updated)
    }

    async fn release(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
        reason: Option<String>,
    ) -> Result<StockReservation, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, StockReservationRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                   expires_at, created_at, updated_at
            FROM stock_reservations
            WHERE tenant_id = $1 AND id = $2
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lookup reservation: {e}")))?;

        let Some(lookup) = existing else {
            return Err(AppError::NotFound(format!(
                "Reservation '{reservation_id}' not found"
            )));
        };

        let mut stock = ensure_and_lock_stock_level(
            &mut tx,
            tenant_id,
            lookup.warehouse_id,
            lookup.catalog_item_id,
            lookup.variant_id,
        )
        .await?;

        expire_item_reservations_locked(&mut tx, tenant_id, &mut stock).await?;

        let current = sqlx::query_as::<_, StockReservationRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                   expires_at, created_at, updated_at
            FROM stock_reservations
            WHERE tenant_id = $1 AND id = $2
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock reservation: {e}")))?;

        let current_status = ReservationStatus::parse_db(&current.status)?;
        if current_status != ReservationStatus::Active {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Err(AppError::Conflict(format!(
                "Reservation '{reservation_id}' cannot be released from status '{}'",
                current_status.as_str()
            )));
        }

        let new_reserved = (stock.reserved - current.quantity).max(0);
        sqlx::query(
            r#"
            UPDATE stock_levels
            SET reserved = $1, updated_at = NOW()
            WHERE tenant_id = $2 AND id = $3
            "#,
        )
        .bind(new_reserved)
        .bind(tenant_id)
        .bind(stock.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to release reserved stock balance"))?;

        let updated = sqlx::query_as::<_, StockReservationRow>(
            r#"
            UPDATE stock_reservations
            SET status = 'RELEASED', updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      quantity, status, reference_type, reference_id, idempotency_key, request_hash,
                      expires_at, created_at, updated_at
            "#,
        )
        .bind(tenant_id)
        .bind(reservation_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to mark reservation released"))?;

        sqlx::query(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)
            "#,
        )
        .bind(tenant_id)
        .bind(current.warehouse_id)
        .bind(current.catalog_item_id)
        .bind(current.variant_id)
        .bind(MovementType::Release.as_str())
        .bind(current.quantity)
        .bind(stock.on_hand)
        .bind(reason.as_deref().unwrap_or("Reservation released"))
        .bind(&current.reference_type)
        .bind(current.reference_id.or(Some(reservation_id)))
        .bind(actor_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to append RELEASE movement"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        StockReservation::try_from(updated)
    }

    async fn expire_overdue(&self, tenant_id: Uuid) -> Result<ExpireReservationsResult, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let (expired_count, released_units) = expire_overdue_for_tenant(&mut tx, tenant_id).await?;
        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(ExpireReservationsResult {
            expired_count,
            released_units,
        })
    }
}

async fn find_reservation_by_key(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    tenant_id: Uuid,
    idempotency_key: &str,
) -> Result<Option<(StockReservation, Option<String>)>, AppError> {
    let row = sqlx::query_as::<_, StockReservationRow>(
        r#"
        SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
               quantity, status, reference_type, reference_id, idempotency_key, request_hash,
               expires_at, created_at, updated_at
        FROM stock_reservations
        WHERE tenant_id = $1 AND idempotency_key = $2
        "#,
    )
    .bind(tenant_id)
    .bind(idempotency_key)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| {
        AppError::DatabaseError(format!("Failed to check reservation idempotency: {e}"))
    })?;

    match row {
        Some(r) => {
            let stored_hash = r.request_hash.clone();
            Ok(Some((StockReservation::try_from(r)?, stored_hash)))
        }
        None => Ok(None),
    }
}

fn apply_reservation_filters(qb: &mut QueryBuilder<'_, Postgres>, filter: &ListReservationsFilter) {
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
    if let Some(st) = filter.status {
        qb.push(" AND status = ");
        qb.push_bind(st.as_str());
    }
}
