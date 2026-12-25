use super::rows::{map_item_write_err, VariantRow};
use super::SqlxCatalogItemRepository;
use crate::domain::models::CatalogItemVariant;
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::error::AppError;
use sqlx::types::Json;
use uuid::Uuid;

impl SqlxCatalogItemRepository {
    pub(super) async fn list_item_variants(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
    ) -> Result<Vec<CatalogItemVariant>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, VariantRow>(
            r#"
            SELECT id, tenant_id, item_id, name, sku, price_override, duration_override,
                   attributes, image_url, display_order,
                   is_active, created_at, updated_at, deleted_at
            FROM catalog_item_variants
            WHERE tenant_id = $1 AND item_id = $2 AND deleted_at IS NULL
            ORDER BY display_order ASC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .bind(item_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list item variants: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub(super) async fn add_item_variant(
        &self,
        tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, VariantRow>(
            r#"
            INSERT INTO catalog_item_variants (
                id, tenant_id, item_id, name, sku, price_override, duration_override,
                attributes, image_url, display_order,
                is_active, created_at, updated_at, deleted_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id, tenant_id, item_id, name, sku, price_override, duration_override,
                      attributes, image_url, display_order,
                      is_active, created_at, updated_at, deleted_at
            "#,
        )
        .bind(variant.id)
        .bind(tenant_id)
        .bind(variant.item_id)
        .bind(&variant.name)
        .bind(&variant.sku)
        .bind(variant.price_override)
        .bind(variant.duration_override)
        .bind(Json(&variant.attributes))
        .bind(&variant.image_url)
        .bind(variant.display_order)
        .bind(variant.is_active)
        .bind(variant.created_at)
        .bind(variant.updated_at)
        .bind(variant.deleted_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_item_write_err("Failed to insert variant", e))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.into())
    }

    pub(super) async fn find_item_variant_by_id(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<Option<CatalogItemVariant>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, VariantRow>(
            r#"
            SELECT id, tenant_id, item_id, name, sku, price_override, duration_override,
                   attributes, image_url, display_order,
                   is_active, created_at, updated_at, deleted_at
            FROM catalog_item_variants
            WHERE id = $1 AND item_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(variant_id)
        .bind(item_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find variant: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.map(Into::into))
    }

    pub(super) async fn update_item_variant(
        &self,
        tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, VariantRow>(
            r#"
            UPDATE catalog_item_variants
            SET name = $1, sku = $2, price_override = $3, duration_override = $4,
                attributes = $5, image_url = $6, display_order = $7,
                is_active = $8, updated_at = NOW()
            WHERE id = $9 AND item_id = $10 AND tenant_id = $11 AND deleted_at IS NULL
            RETURNING id, tenant_id, item_id, name, sku, price_override, duration_override,
                      attributes, image_url, display_order,
                      is_active, created_at, updated_at, deleted_at
            "#,
        )
        .bind(&variant.name)
        .bind(&variant.sku)
        .bind(variant.price_override)
        .bind(variant.duration_override)
        .bind(Json(&variant.attributes))
        .bind(&variant.image_url)
        .bind(variant.display_order)
        .bind(variant.is_active)
        .bind(variant.id)
        .bind(variant.item_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_item_write_err("Failed to update variant", e))?
        .ok_or_else(|| AppError::NotFound(format!("Variant with ID '{}' not found", variant.id)))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.into())
    }

    pub(super) async fn delete_item_variant(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let res = sqlx::query(
            r#"
            UPDATE catalog_item_variants
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND item_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(variant_id)
        .bind(item_id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to soft-delete variant: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
