use super::criteria_sql::{append_stock_filter, append_stock_order_by};
use super::expiration::{
    expire_item_reservations_locked, expire_overdue_for_tenant, StockLevelRow,
};
use crate::domain::models::{StockBatchItemQuery, StockBatchItemResult, StockLevel, StockSummary};
use crate::domain::repositories::{
    ListStockFilter, SearchStockFilters, StockRepository, UpdateStockSettingsData,
};
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct StockSummaryRow {
    tracked_items: i64,
    low_stock_count: i64,
    out_of_stock_count: i64,
    total_reserved_units: i64,
}

pub struct SqlxStockRepository {
    pool: PgPool,
}

impl SqlxStockRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl StockRepository for SqlxStockRepository {
    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListStockFilter,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        expire_overdue_for_tenant(&mut tx, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM stock_levels WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        apply_list_filters(&mut count_qb, filter);

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count stock_levels: {e}")))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id, \
             on_hand, reserved, reorder_point, allow_backorder, updated_at \
             FROM stock_levels WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        apply_list_filters(&mut data_qb, filter);
        data_qb.push(" ORDER BY updated_at DESC, id ASC LIMIT ");
        data_qb.push_bind(i64::from(filter.limit));
        data_qb.push(" OFFSET ");
        data_qb.push_bind(i64::from(filter.page.saturating_sub(1)) * i64::from(filter.limit));

        let rows: Vec<StockLevelRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to list stock_levels: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok((
            rows.into_iter().map(StockLevel::from).collect(),
            total.max(0) as u64,
        ))
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
        filters: &SearchStockFilters,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        expire_overdue_for_tenant(&mut tx, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM stock_levels WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        apply_search_convenience_filters(
            &mut count_qb,
            filters.warehouse_id,
            filters.catalog_item_id,
            filters.variant_id,
            filters.low_stock_only,
            filters.out_of_stock_only,
        );
        if let Some(ref filter) = criteria.filter {
            count_qb.push(" AND ");
            append_stock_filter(&mut count_qb, filter)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count stock search: {e}")))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id, \
             on_hand, reserved, reorder_point, allow_backorder, updated_at \
             FROM stock_levels WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        apply_search_convenience_filters(
            &mut data_qb,
            filters.warehouse_id,
            filters.catalog_item_id,
            filters.variant_id,
            filters.low_stock_only,
            filters.out_of_stock_only,
        );
        if let Some(ref filter) = criteria.filter {
            data_qb.push(" AND ");
            append_stock_filter(&mut data_qb, filter)?;
        }
        append_stock_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;

        let pag = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pag.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pag.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows: Vec<StockLevelRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to search stock_levels: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok((
            rows.into_iter().map(StockLevel::from).collect(),
            total.max(0) as u64,
        ))
    }

    async fn update_settings(
        &self,
        tenant_id: Uuid,
        stock_level_id: Uuid,
        data: UpdateStockSettingsData,
    ) -> Result<StockLevel, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, StockLevelRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   on_hand, reserved, reorder_point, allow_backorder, updated_at
            FROM stock_levels
            WHERE tenant_id = $1 AND id = $2
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(stock_level_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock stock_level: {e}")))?;

        let Some(mut stock) = existing else {
            return Err(AppError::NotFound(format!(
                "Stock level '{stock_level_id}' not found"
            )));
        };

        expire_item_reservations_locked(&mut tx, tenant_id, &mut stock).await?;

        let next_reorder = data.reorder_point.unwrap_or(stock.reorder_point);
        let next_backorder = data.allow_backorder.unwrap_or(stock.allow_backorder);

        if !next_backorder && stock.on_hand < stock.reserved {
            return Err(AppError::Conflict(
                "Cannot disable allow_backorder while on_hand is below reserved balance"
                    .to_string(),
            ));
        }

        let updated = sqlx::query_as::<_, StockLevelRow>(
            r#"
            UPDATE stock_levels
            SET reorder_point = $1,
                allow_backorder = $2,
                updated_at = NOW()
            WHERE tenant_id = $3 AND id = $4
            RETURNING id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                      on_hand, reserved, reorder_point, allow_backorder, updated_at
            "#,
        )
        .bind(next_reorder)
        .bind(next_backorder)
        .bind(tenant_id)
        .bind(stock_level_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update stock settings: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(StockLevel::from(updated))
    }

    async fn batch_availability(
        &self,
        tenant_id: Uuid,
        warehouse_id: Option<Uuid>,
        items: &[StockBatchItemQuery],
    ) -> Result<Vec<StockBatchItemResult>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        expire_overdue_for_tenant(&mut tx, tenant_id).await?;

        let target_warehouse_id: Option<Uuid> = match warehouse_id {
            Some(wid) => {
                let exists: Option<Uuid> = sqlx::query_scalar(
                    r#"
                    SELECT id FROM warehouses
                    WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
                    "#,
                )
                .bind(tenant_id)
                .bind(wid)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!("Failed to validate warehouse_id: {e}"))
                })?;

                if exists.is_none() {
                    return Err(AppError::NotFound(format!("Warehouse '{wid}' not found")));
                }
                Some(wid)
            }
            None => sqlx::query_scalar(
                r#"
                SELECT id
                FROM warehouses
                WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = true
                ORDER BY is_default DESC, created_at ASC
                LIMIT 1
                "#,
            )
            .bind(tenant_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to resolve default warehouse: {e}"))
            })?,
        };

        let Some(resolved_wh) = target_warehouse_id else {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
            return Ok(items
                .iter()
                .map(|q| StockBatchItemResult {
                    catalog_item_id: q.catalog_item_id,
                    variant_id: q.variant_id,
                    warehouse_id: None,
                    on_hand: 0,
                    reserved: 0,
                    available: 0,
                    allow_backorder: false,
                    in_stock: false,
                })
                .collect());
        };

        let catalog_ids: Vec<Uuid> = items.iter().map(|i| i.catalog_item_id).collect();
        let rows = sqlx::query_as::<_, StockLevelRow>(
            r#"
            SELECT id, tenant_id, warehouse_id, catalog_item_id, variant_id,
                   on_hand, reserved, reorder_point, allow_backorder, updated_at
            FROM stock_levels
            WHERE tenant_id = $1
              AND warehouse_id = $2
              AND catalog_item_id = ANY($3)
            "#,
        )
        .bind(tenant_id)
        .bind(resolved_wh)
        .bind(&catalog_ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to load batch stock levels: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let lookup: HashMap<(Uuid, Option<Uuid>), StockLevel> = rows
            .into_iter()
            .map(|r| {
                let key = (r.catalog_item_id, r.variant_id);
                (key, StockLevel::from(r))
            })
            .collect();

        let results = items
            .iter()
            .map(|q| match lookup.get(&(q.catalog_item_id, q.variant_id)) {
                Some(sl) => StockBatchItemResult {
                    catalog_item_id: sl.catalog_item_id,
                    variant_id: sl.variant_id,
                    warehouse_id: Some(sl.warehouse_id),
                    on_hand: sl.on_hand,
                    reserved: sl.reserved,
                    available: sl.available,
                    allow_backorder: sl.allow_backorder,
                    in_stock: sl.in_stock,
                },
                None => StockBatchItemResult {
                    catalog_item_id: q.catalog_item_id,
                    variant_id: q.variant_id,
                    warehouse_id: Some(resolved_wh),
                    on_hand: 0,
                    reserved: 0,
                    available: 0,
                    allow_backorder: false,
                    in_stock: false,
                },
            })
            .collect();

        Ok(results)
    }

    async fn summary(
        &self,
        tenant_id: Uuid,
        warehouse_id: Option<Uuid>,
    ) -> Result<StockSummary, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        expire_overdue_for_tenant(&mut tx, tenant_id).await?;

        let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            r#"
            SELECT
                COUNT(*)::BIGINT AS tracked_items,
                COUNT(*) FILTER (
                    WHERE reorder_point > 0
                      AND (on_hand - reserved) > 0
                      AND (on_hand - reserved) <= reorder_point
                )::BIGINT AS low_stock_count,
                COUNT(*) FILTER (
                    WHERE NOT allow_backorder
                      AND (on_hand - reserved) <= 0
                )::BIGINT AS out_of_stock_count,
                COALESCE(SUM(reserved), 0)::BIGINT AS total_reserved_units
            FROM stock_levels
            WHERE tenant_id = "#,
        );
        qb.push_bind(tenant_id);
        if let Some(wid) = warehouse_id {
            qb.push(" AND warehouse_id = ");
            qb.push_bind(wid);
        }

        let row: StockSummaryRow = qb.build_query_as().fetch_one(&mut *tx).await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to compute stock summary: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(StockSummary {
            tracked_items: row.tracked_items,
            low_stock_count: row.low_stock_count,
            out_of_stock_count: row.out_of_stock_count,
            total_reserved_units: row.total_reserved_units,
        })
    }
}

fn apply_list_filters<'a>(qb: &mut QueryBuilder<'a, Postgres>, filter: &'a ListStockFilter) {
    apply_search_convenience_filters(
        qb,
        filter.warehouse_id,
        filter.catalog_item_id,
        filter.variant_id,
        filter.low_stock_only,
        filter.out_of_stock_only,
    );
}

fn apply_search_convenience_filters(
    qb: &mut QueryBuilder<'_, Postgres>,
    warehouse_id: Option<Uuid>,
    catalog_item_id: Option<Uuid>,
    variant_id: Option<Uuid>,
    low_stock_only: bool,
    out_of_stock_only: bool,
) {
    if let Some(wid) = warehouse_id {
        qb.push(" AND warehouse_id = ");
        qb.push_bind(wid);
    }
    if let Some(item_id) = catalog_item_id {
        qb.push(" AND catalog_item_id = ");
        qb.push_bind(item_id);
    }
    if let Some(vid) = variant_id {
        qb.push(" AND variant_id = ");
        qb.push_bind(vid);
    }
    if low_stock_only {
        qb.push(" AND reorder_point > 0 AND (on_hand - reserved) > 0 AND (on_hand - reserved) <= reorder_point");
    }
    if out_of_stock_only {
        qb.push(" AND NOT allow_backorder AND (on_hand - reserved) <= 0");
    }
}
