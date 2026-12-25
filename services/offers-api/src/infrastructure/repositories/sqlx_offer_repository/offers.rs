use super::rows::{
    insert_targets, load_counts_for_offers, load_targets_for_offers, map_db_error, map_offer_row,
    OfferRow, OFFER_SELECT_COLS,
};
use super::SqlxOfferRepository;
use crate::domain::models::{Offer, OfferType, PublicActiveOffer};
use crate::domain::repositories::{CreateOfferData, OfferRedemptionCounts, UpdateOfferData};
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

impl SqlxOfferRepository {
    pub(super) async fn create_offer(
        &self,
        tenant_id: Uuid,
        data: CreateOfferData,
    ) -> Result<Offer, AppError> {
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

    pub(super) async fn find_offer_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<Offer>, AppError> {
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

    pub(super) async fn update_offer(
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

    pub(super) async fn soft_delete_offer(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<bool, AppError> {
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

    pub(super) async fn search_offers(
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

    pub(super) async fn list_public_active_offers(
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

    pub(super) async fn load_offer_evaluation_candidates(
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
}
