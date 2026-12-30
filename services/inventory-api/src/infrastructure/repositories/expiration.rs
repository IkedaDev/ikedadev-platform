use crate::domain::models::{MovementType, StockLevel};
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct StockLevelRow {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub on_hand: i64,
    pub reserved: i64,
    pub reorder_point: i64,
    pub allow_backorder: bool,
    pub updated_at: DateTime<Utc>,
}

impl From<StockLevelRow> for StockLevel {
    fn from(r: StockLevelRow) -> Self {
        Self::from_parts(
            r.id,
            r.tenant_id,
            r.warehouse_id,
            r.catalog_item_id,
            r.variant_id,
            r.on_hand,
            r.reserved,
            r.reorder_point,
            r.allow_backorder,
            r.updated_at,
        )
    }
}

#[derive(Debug, Clone, FromRow)]
struct ExpiredReservationRow {
    quantity: i64,
    reference_type: Option<String>,
    reference_id: Option<Uuid>,
}

/// Verifies that a warehouse exists for `tenant_id` (not soft-deleted) and is active.
/// Returns `404 NotFound` if missing or belonging to another tenant, and `409 Conflict` if inactive.
pub async fn ensure_active_warehouse(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    warehouse_id: Uuid,
) -> Result<(), AppError> {
    let is_active: Option<bool> = sqlx::query_scalar(
        r#"
        SELECT is_active
        FROM warehouses
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        "#,
    )
    .bind(tenant_id)
    .bind(warehouse_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to validate warehouse: {e}")))?;

    match is_active {
        None => Err(AppError::NotFound(format!(
            "Warehouse '{warehouse_id}' not found"
        ))),
        Some(false) => Err(AppError::Conflict(format!(
            "Warehouse '{warehouse_id}' is inactive"
        ))),
        Some(true) => Ok(()),
    }
}

/// Ensures the `stock_levels` row exists via `INSERT ... ON CONFLICT DO NOTHING`
/// (eliminating first-row creation races) and acquires a pessimistic `FOR UPDATE` row lock.
pub async fn ensure_and_lock_stock_level(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    warehouse_id: Uuid,
    catalog_item_id: Uuid,
    variant_id: Option<Uuid>,
) -> Result<StockLevelRow, AppError> {
    sqlx::query(
        r#"
        INSERT INTO stock_levels (tenant_id, warehouse_id, catalog_item_id, variant_id)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT ON CONSTRAINT uq_stock_levels_tenant_wh_item_variant DO NOTHING
        "#,
    )
    .bind(tenant_id)
    .bind(warehouse_id)
    .bind(catalog_item_id)
    .bind(variant_id)
    .execute(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to ensure stock_levels row: {e}")))?;

    let row = sqlx::query_as::<_, StockLevelRow>(
        r#"
        SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
               on_hand, reserved, reorder_point, allow_backorder, updated_at
        FROM stock_levels
        WHERE tenant_id = $1
          AND warehouse_id = $2
          AND catalog_item_id = $3
          AND variant_id IS NOT DISTINCT FROM $4
        FOR UPDATE
        "#,
    )
    .bind(tenant_id)
    .bind(warehouse_id)
    .bind(catalog_item_id)
    .bind(variant_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to lock stock_levels row: {e}")))?;

    Ok(row)
}

/// Atomically expires all overdue `ACTIVE` reservations for an already `FOR UPDATE`-locked
/// `stock_levels` row, reducing `reserved` and appending `RELEASE` entries to `stock_movements`.
pub async fn expire_item_reservations_locked(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    stock: &mut StockLevelRow,
) -> Result<(u64, i64), AppError> {
    let expired = sqlx::query_as::<_, ExpiredReservationRow>(
        r#"
        UPDATE stock_reservations
        SET status = 'EXPIRED', updated_at = NOW()
        WHERE tenant_id = $1
          AND warehouse_id = $2
          AND catalog_item_id = $3
          AND variant_id IS NOT DISTINCT FROM $4
          AND status = 'ACTIVE'
          AND expires_at <= NOW()
        RETURNING quantity, reference_type, reference_id
        "#,
    )
    .bind(tenant_id)
    .bind(stock.warehouse_id)
    .bind(stock.catalog_item_id)
    .bind(stock.variant_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to expire overdue reservations: {e}")))?;

    if expired.is_empty() {
        return Ok((0, 0));
    }

    let released_units: i64 = expired
        .iter()
        .try_fold(0_i64, |acc, r| acc.checked_add(r.quantity))
        .ok_or_else(|| AppError::InternalServerError("Released units overflow".to_string()))?;

    let new_reserved = (stock.reserved - released_units).max(0);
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
    .execute(&mut **tx)
    .await
    .map_err(|e| {
        AppError::DatabaseError(format!("Failed to release expired reserved stock: {e}"))
    })?;

    stock.reserved = new_reserved;

    for row in &expired {
        sqlx::query(
            r#"
            INSERT INTO stock_movements (
                tenant_id, warehouse_id, catalog_item_id, variant_id,
                movement_type, quantity_delta, balance_after, reason,
                reference_type, reference_id, actor_id, idempotency_key
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, NULL)
            "#,
        )
        .bind(tenant_id)
        .bind(stock.warehouse_id)
        .bind(stock.catalog_item_id)
        .bind(stock.variant_id)
        .bind(MovementType::Release.as_str())
        .bind(row.quantity)
        .bind(stock.on_hand)
        .bind("Reservation expired")
        .bind(&row.reference_type)
        .bind(row.reference_id)
        .execute(&mut **tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to record RELEASE movement for expired reservation: {e}"
            ))
        })?;
    }

    Ok((expired.len() as u64, released_units))
}

/// Fast-path lazy expiration sweep across all overdue `ACTIVE` reservations for `tenant_id`.
///
/// Executes an index-only `EXISTS` probe first so read paths incur zero row locks when
/// nothing is expired. When overdue reservations exist, locks affected `stock_levels` rows
/// in deterministic `ORDER BY id ASC` order to avoid deadlocks.
pub async fn expire_overdue_for_tenant(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
) -> Result<(u64, i64), AppError> {
    let has_overdue: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM stock_reservations
            WHERE tenant_id = $1
              AND status = 'ACTIVE'
              AND expires_at <= NOW()
        )
        "#,
    )
    .bind(tenant_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to probe overdue reservations: {e}")))?;

    if !has_overdue {
        return Ok((0, 0));
    }

    let mut locked_levels = sqlx::query_as::<_, StockLevelRow>(
        r#"
        SELECT sl.id, sl.tenant_id, sl.warehouse_id, sl.catalog_item_id, sl.variant_id,
               sl.on_hand, sl.reserved, sl.reorder_point, sl.allow_backorder, sl.updated_at
        FROM stock_levels sl
        WHERE sl.tenant_id = $1
          AND EXISTS (
              SELECT 1
              FROM stock_reservations r
              WHERE r.tenant_id = sl.tenant_id
                AND r.warehouse_id = sl.warehouse_id
                AND r.catalog_item_id = sl.catalog_item_id
                AND r.variant_id IS NOT DISTINCT FROM sl.variant_id
                AND r.status = 'ACTIVE'
                AND r.expires_at <= NOW()
          )
        ORDER BY sl.id ASC
        FOR UPDATE
        "#,
    )
    .bind(tenant_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to lock overdue stock_levels: {e}")))?;

    let mut total_count: u64 = 0;
    let mut total_units: i64 = 0;

    for stock in &mut locked_levels {
        let (count, units) = expire_item_reservations_locked(tx, tenant_id, stock).await?;
        total_count = total_count.saturating_add(count);
        total_units = total_units.saturating_add(units);
    }

    Ok((total_count, total_units))
}
