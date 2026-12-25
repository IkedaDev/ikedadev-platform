use super::rows::{
    extract_type_columns, hydrate_items, map_item_write_err, row_to_item, CatalogItemRow,
};
use super::SqlxCatalogItemRepository;
use crate::domain::models::{CatalogItem, ItemDetails};
use crate::domain::repositories::CatalogItemSearchPage;
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql::{append_filter_group, append_order_by};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{types::Json, Postgres, QueryBuilder};
use uuid::Uuid;

impl SqlxCatalogItemRepository {
    pub(super) async fn create_item(
        &self,
        tenant_id: Uuid,
        item: &CatalogItem,
    ) -> Result<CatalogItem, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let (item_type, duration_minutes, buffer_minutes, unit_of_measure, track_inventory) =
            extract_type_columns(&item.details);

        let row = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            INSERT INTO catalog_items (
                id, tenant_id, category_id, item_type, sku, name, description,
                image_url, gallery_urls,
                base_price, currency, tax_rate_bps, tax_included,
                duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                is_active, metadata, option_schema, created_at, updated_at, deleted_at
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9,
                $10, $11, $12, $13,
                $14, $15, $16, $17,
                $18, $19, $20, $21, $22, $23
            )
            RETURNING id, tenant_id, category_id, item_type, sku, name, description,
                      image_url, gallery_urls,
                      base_price, currency, tax_rate_bps, tax_included,
                      duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                      is_active, metadata, option_schema, created_at, updated_at, deleted_at
            "#,
        )
        .bind(item.id)
        .bind(tenant_id)
        .bind(item.category_id)
        .bind(item_type)
        .bind(&item.sku)
        .bind(&item.name)
        .bind(&item.description)
        .bind(&item.image_url)
        .bind(&item.gallery_urls)
        .bind(item.base_price)
        .bind(&item.currency)
        .bind(item.tax_rate_bps)
        .bind(item.tax_included)
        .bind(duration_minutes)
        .bind(buffer_minutes)
        .bind(unit_of_measure)
        .bind(track_inventory)
        .bind(item.is_active)
        .bind(&item.metadata)
        .bind(Json(&item.option_schema))
        .bind(item.created_at)
        .bind(item.updated_at)
        .bind(item.deleted_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_item_write_err("Failed to insert catalog item", e))?;

        let mut components = Vec::new();
        if let ItemDetails::Bundle { ref items } = item.details {
            for comp in items {
                sqlx::query(
                    r#"
                    INSERT INTO bundle_items (tenant_id, bundle_id, item_id, quantity)
                    VALUES ($1, $2, $3, $4)
                    "#,
                )
                .bind(tenant_id)
                .bind(item.id)
                .bind(comp.item_id)
                .bind(comp.quantity)
                .execute(&mut *tx)
                .await
                .map_err(|e| map_item_write_err("Failed to insert bundle component", e))?;
                components.push(comp.clone());
            }
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row_to_item(row, Vec::new(), components)
    }

    pub(super) async fn create_items_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        if items.is_empty() {
            return Ok(Vec::new());
        }

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "INSERT INTO catalog_items (\
                id, tenant_id, category_id, item_type, sku, name, description, \
                image_url, gallery_urls, \
                base_price, currency, tax_rate_bps, tax_included, \
                duration_minutes, buffer_minutes, unit_of_measure, track_inventory, \
                is_active, metadata, option_schema, created_at, updated_at, deleted_at\
            ) ",
        );
        qb.push_values(items, |mut b, item| {
            let (item_type, duration_minutes, buffer_minutes, unit_of_measure, track_inventory) =
                extract_type_columns(&item.details);
            b.push_bind(item.id)
                .push_bind(tenant_id)
                .push_bind(item.category_id)
                .push_bind(item_type)
                .push_bind(&item.sku)
                .push_bind(&item.name)
                .push_bind(&item.description)
                .push_bind(&item.image_url)
                .push_bind(&item.gallery_urls)
                .push_bind(item.base_price)
                .push_bind(&item.currency)
                .push_bind(item.tax_rate_bps)
                .push_bind(item.tax_included)
                .push_bind(duration_minutes)
                .push_bind(buffer_minutes)
                .push_bind(unit_of_measure)
                .push_bind(track_inventory)
                .push_bind(item.is_active)
                .push_bind(&item.metadata)
                .push_bind(Json(&item.option_schema))
                .push_bind(item.created_at)
                .push_bind(item.updated_at)
                .push_bind(item.deleted_at);
        });
        qb.push(
            " RETURNING id, tenant_id, category_id, item_type, sku, name, description, \
                        image_url, gallery_urls, \
                        base_price, currency, tax_rate_bps, tax_included, \
                        duration_minutes, buffer_minutes, unit_of_measure, track_inventory, \
                        is_active, metadata, option_schema, created_at, updated_at, deleted_at",
        );

        let rows = qb
            .build_query_as::<CatalogItemRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_item_write_err("Failed to batch-insert catalog items", e))?;

        let mut bundle_rows: Vec<(Uuid, Uuid, i32)> = Vec::new();
        for item in items {
            if let ItemDetails::Bundle { items: ref comps } = item.details {
                for comp in comps {
                    bundle_rows.push((item.id, comp.item_id, comp.quantity));
                }
            }
        }
        if !bundle_rows.is_empty() {
            let mut bqb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
                "INSERT INTO bundle_items (tenant_id, bundle_id, item_id, quantity) ",
            );
            bqb.push_values(bundle_rows, |mut b, (bundle_id, comp_item_id, qty)| {
                b.push_bind(tenant_id)
                    .push_bind(bundle_id)
                    .push_bind(comp_item_id)
                    .push_bind(qty);
            });
            bqb.build()
                .execute(&mut *tx)
                .await
                .map_err(|e| map_item_write_err("Failed to batch-insert bundle components", e))?;
        }

        let hydrated = hydrate_items(&mut tx, tenant_id, rows).await?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit batch catalog insert: {e}"))
        })?;

        Ok(hydrated)
    }

    pub(super) async fn find_item_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<CatalogItem>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            SELECT id, tenant_id, category_id, item_type, sku, name, description,
                   image_url, gallery_urls,
                   base_price, currency, tax_rate_bps, tax_included,
                   duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                   is_active, metadata, option_schema, created_at, updated_at, deleted_at
            FROM catalog_items
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find catalog item: {e}")))?;

        let hydrated = match row {
            Some(r) => hydrate_items(&mut tx, tenant_id, vec![r])
                .await?
                .into_iter()
                .next(),
            None => None,
        };

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(hydrated)
    }

    pub(super) async fn find_item_by_sku(
        &self,
        tenant_id: Uuid,
        sku: &str,
    ) -> Result<Option<CatalogItem>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            SELECT id, tenant_id, category_id, item_type, sku, name, description,
                   image_url, gallery_urls,
                   base_price, currency, tax_rate_bps, tax_included,
                   duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                   is_active, metadata, option_schema, created_at, updated_at, deleted_at
            FROM catalog_items
            WHERE sku = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(sku)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find catalog item by SKU: {e}")))?;

        let hydrated = match row {
            Some(r) => hydrate_items(&mut tx, tenant_id, vec![r])
                .await?
                .into_iter()
                .next(),
            None => None,
        };

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(hydrated)
    }

    pub(super) async fn find_items_by_skus_batch(
        &self,
        tenant_id: Uuid,
        skus: &[String],
    ) -> Result<Vec<CatalogItem>, AppError> {
        if skus.is_empty() {
            return Ok(Vec::new());
        }

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            SELECT id, tenant_id, category_id, item_type, sku, name, description,
                   image_url, gallery_urls,
                   base_price, currency, tax_rate_bps, tax_included,
                   duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                   is_active, metadata, option_schema, created_at, updated_at, deleted_at
            FROM catalog_items
            WHERE tenant_id = $1 AND deleted_at IS NULL AND sku = ANY($2)
            "#,
        )
        .bind(tenant_id)
        .bind(skus)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to batch-load catalog items by SKU: {e}"))
        })?;

        let items = hydrate_items(&mut tx, tenant_id, rows).await?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(items)
    }

    pub(super) async fn find_items_by_ids_batch(
        &self,
        tenant_id: Uuid,
        ids: &[Uuid],
    ) -> Result<Vec<CatalogItem>, AppError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            SELECT id, tenant_id, category_id, item_type, sku, name, description,
                   image_url, gallery_urls,
                   base_price, currency, tax_rate_bps, tax_included,
                   duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                   is_active, metadata, option_schema, created_at, updated_at, deleted_at
            FROM catalog_items
            WHERE tenant_id = $1 AND id = ANY($2) AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to batch-load catalog items: {e}")))?;

        let items = hydrate_items(&mut tx, tenant_id, rows).await?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(items)
    }

    pub(super) async fn search_items_by_criteria(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<CatalogItemSearchPage, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM catalog_items WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        count_qb.push(" AND deleted_at IS NULL");
        if let Some(ref filter) = criteria.filter {
            count_qb.push(" AND ");
            append_filter_group(&mut count_qb, filter)?;
        }

        let total_items: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count catalog items: {e}")))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, category_id, item_type, sku, name, description, \
             image_url, gallery_urls, \
             base_price, currency, tax_rate_bps, tax_included, \
             duration_minutes, buffer_minutes, unit_of_measure, track_inventory, \
             is_active, metadata, option_schema, created_at, updated_at, deleted_at \
             FROM catalog_items WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        data_qb.push(" AND deleted_at IS NULL");
        if let Some(ref filter) = criteria.filter {
            data_qb.push(" AND ");
            append_filter_group(&mut data_qb, filter)?;
        }

        append_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;

        let pagination = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pagination.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pagination.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows: Vec<CatalogItemRow> = data_qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to search catalog items: {e}")))?;

        let items = hydrate_items(&mut tx, tenant_id, rows).await?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(CatalogItemSearchPage {
            items,
            total_items: u64::try_from(total_items).unwrap_or(0),
        })
    }

    pub(super) async fn update_item(
        &self,
        tenant_id: Uuid,
        item: &CatalogItem,
    ) -> Result<CatalogItem, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let (item_type, duration_minutes, buffer_minutes, unit_of_measure, track_inventory) =
            extract_type_columns(&item.details);

        let row = sqlx::query_as::<_, CatalogItemRow>(
            r#"
            UPDATE catalog_items
            SET category_id = $1, item_type = $2, sku = $3, name = $4, description = $5,
                image_url = $6, gallery_urls = $7,
                base_price = $8, currency = $9, tax_rate_bps = $10, tax_included = $11,
                duration_minutes = $12, buffer_minutes = $13, unit_of_measure = $14,
                track_inventory = $15, is_active = $16, metadata = $17, option_schema = $18, updated_at = NOW()
            WHERE id = $19 AND tenant_id = $20 AND deleted_at IS NULL
            RETURNING id, tenant_id, category_id, item_type, sku, name, description,
                      image_url, gallery_urls,
                      base_price, currency, tax_rate_bps, tax_included,
                      duration_minutes, buffer_minutes, unit_of_measure, track_inventory,
                      is_active, metadata, option_schema, created_at, updated_at, deleted_at
            "#,
        )
        .bind(item.category_id)
        .bind(item_type)
        .bind(&item.sku)
        .bind(&item.name)
        .bind(&item.description)
        .bind(&item.image_url)
        .bind(&item.gallery_urls)
        .bind(item.base_price)
        .bind(&item.currency)
        .bind(item.tax_rate_bps)
        .bind(item.tax_included)
        .bind(duration_minutes)
        .bind(buffer_minutes)
        .bind(unit_of_measure)
        .bind(track_inventory)
        .bind(item.is_active)
        .bind(&item.metadata)
        .bind(Json(&item.option_schema))
        .bind(item.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_item_write_err("Failed to update catalog item", e))?
        .ok_or_else(|| {
            AppError::NotFound(format!("Catalog item with ID '{}' not found", item.id))
        })?;

        sqlx::query("DELETE FROM bundle_items WHERE tenant_id = $1 AND bundle_id = $2")
            .bind(tenant_id)
            .bind(item.id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to clean up bundle components: {e}"))
            })?;

        if let ItemDetails::Bundle { ref items } = item.details {
            for comp in items {
                sqlx::query(
                    r#"
                    INSERT INTO bundle_items (tenant_id, bundle_id, item_id, quantity)
                    VALUES ($1, $2, $3, $4)
                    "#,
                )
                .bind(tenant_id)
                .bind(item.id)
                .bind(comp.item_id)
                .bind(comp.quantity)
                .execute(&mut *tx)
                .await
                .map_err(|e| map_item_write_err("Failed to insert bundle component", e))?;
            }
        }

        let hydrated = hydrate_items(&mut tx, tenant_id, vec![row])
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                AppError::NotFound(format!("Catalog item with ID '{}' not found", item.id))
            })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(hydrated)
    }

    pub(super) async fn update_items_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        if items.is_empty() {
            return Ok(Vec::new());
        }

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "UPDATE catalog_items AS ci SET \
                category_id = v.category_id, \
                item_type = v.item_type, \
                sku = v.sku, \
                name = v.name, \
                description = v.description, \
                image_url = v.image_url, \
                gallery_urls = v.gallery_urls, \
                base_price = v.base_price, \
                currency = v.currency, \
                tax_rate_bps = v.tax_rate_bps, \
                tax_included = v.tax_included, \
                duration_minutes = v.duration_minutes, \
                buffer_minutes = v.buffer_minutes, \
                unit_of_measure = v.unit_of_measure, \
                track_inventory = v.track_inventory, \
                is_active = v.is_active, \
                metadata = v.metadata, \
                option_schema = v.option_schema, \
                updated_at = NOW() \
             FROM (",
        );
        qb.push_values(items, |mut b, item| {
            let (item_type, duration_minutes, buffer_minutes, unit_of_measure, track_inventory) =
                extract_type_columns(&item.details);
            b.push_bind(item.id)
                .push_unseparated("::uuid")
                .push_bind(item.category_id)
                .push_unseparated("::uuid")
                .push_bind(item_type)
                .push_unseparated("::text")
                .push_bind(&item.sku)
                .push_unseparated("::text")
                .push_bind(&item.name)
                .push_unseparated("::text")
                .push_bind(&item.description)
                .push_unseparated("::text")
                .push_bind(&item.image_url)
                .push_unseparated("::text")
                .push_bind(&item.gallery_urls)
                .push_unseparated("::text[]")
                .push_bind(item.base_price)
                .push_unseparated("::bigint")
                .push_bind(&item.currency)
                .push_unseparated("::text")
                .push_bind(item.tax_rate_bps)
                .push_unseparated("::integer")
                .push_bind(item.tax_included)
                .push_unseparated("::boolean")
                .push_bind(duration_minutes)
                .push_unseparated("::integer")
                .push_bind(buffer_minutes)
                .push_unseparated("::integer")
                .push_bind(unit_of_measure)
                .push_unseparated("::text")
                .push_bind(track_inventory)
                .push_unseparated("::boolean")
                .push_bind(item.is_active)
                .push_unseparated("::boolean")
                .push_bind(&item.metadata)
                .push_unseparated("::jsonb")
                .push_bind(Json(&item.option_schema))
                .push_unseparated("::jsonb");
        });
        qb.push(
            ") AS v(\
                id, category_id, item_type, sku, name, description, image_url, gallery_urls, \
                base_price, currency, tax_rate_bps, tax_included, duration_minutes, buffer_minutes, \
                unit_of_measure, track_inventory, is_active, metadata, option_schema\
             ) WHERE ci.id = v.id AND ci.tenant_id = ",
        );
        qb.push_bind(tenant_id);
        qb.push(
            " AND ci.deleted_at IS NULL \
             RETURNING ci.id, ci.tenant_id, ci.category_id, ci.item_type, ci.sku, ci.name, ci.description, \
                       ci.image_url, ci.gallery_urls, \
                       ci.base_price, ci.currency, ci.tax_rate_bps, ci.tax_included, \
                       ci.duration_minutes, ci.buffer_minutes, ci.unit_of_measure, ci.track_inventory, \
                       ci.is_active, ci.metadata, ci.option_schema, ci.created_at, ci.updated_at, ci.deleted_at",
        );

        let rows = qb
            .build_query_as::<CatalogItemRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_item_write_err("Failed to batch-update catalog items", e))?;

        let updated_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        if !updated_ids.is_empty() {
            sqlx::query("DELETE FROM bundle_items WHERE tenant_id = $1 AND bundle_id = ANY($2)")
                .bind(tenant_id)
                .bind(&updated_ids)
                .execute(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to clean up bundle components in batch: {e}"
                    ))
                })?;

            let updated_id_set: std::collections::HashSet<Uuid> =
                updated_ids.iter().copied().collect();
            let mut bundle_rows: Vec<(Uuid, Uuid, i32)> = Vec::new();
            for item in items {
                if !updated_id_set.contains(&item.id) {
                    continue;
                }
                if let ItemDetails::Bundle { items: ref comps } = item.details {
                    for comp in comps {
                        bundle_rows.push((item.id, comp.item_id, comp.quantity));
                    }
                }
            }
            if !bundle_rows.is_empty() {
                let mut bqb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
                    "INSERT INTO bundle_items (tenant_id, bundle_id, item_id, quantity) ",
                );
                bqb.push_values(bundle_rows, |mut b, (bundle_id, comp_item_id, qty)| {
                    b.push_bind(tenant_id)
                        .push_bind(bundle_id)
                        .push_bind(comp_item_id)
                        .push_bind(qty);
                });
                bqb.build().execute(&mut *tx).await.map_err(|e| {
                    map_item_write_err("Failed to batch-insert bundle components", e)
                })?;
            }
        }

        let hydrated = hydrate_items(&mut tx, tenant_id, rows).await?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit batch catalog update: {e}"))
        })?;

        Ok(hydrated)
    }

    pub(super) async fn soft_delete_item(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let res = sqlx::query(
            r#"
            UPDATE catalog_items
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to soft-delete catalog item: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
