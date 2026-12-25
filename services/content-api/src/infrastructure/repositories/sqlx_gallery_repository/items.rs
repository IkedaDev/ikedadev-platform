use super::rows::{GalleryItemRow, GALLERY_ITEM_COLUMNS};
use super::SqlxGalleryRepository;
use crate::domain::models::GalleryItem;
use crate::domain::ports::{CreateGalleryItemData, UpdateGalleryItemData};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use ikeda_core::error::AppError;
use std::collections::HashSet;
use uuid::Uuid;

impl SqlxGalleryRepository {
    pub(super) async fn create_gallery_item(
        &self,
        data: CreateGalleryItemData,
    ) -> Result<GalleryItem, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;

        let exists: Option<(Uuid,)> = sqlx::query_as(
            r#"
            SELECT id FROM galleries
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(data.tenant_id)
        .bind(data.gallery_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to lock gallery for item creation"))?;

        if exists.is_none() {
            return Err(AppError::NotFound(format!(
                "Gallery '{}' not found",
                data.gallery_id
            )));
        }

        let display_order = match data.display_order {
            Some(order) => order,
            None => {
                let (next_order,): (i32,) = sqlx::query_as(
                    r#"
                    SELECT COALESCE(MAX(display_order) + 1, 0)
                    FROM gallery_items
                    WHERE tenant_id = $1 AND gallery_id = $2 AND deleted_at IS NULL
                    "#,
                )
                .bind(data.tenant_id)
                .bind(data.gallery_id)
                .fetch_one(&mut *tx)
                .await
                .map_err(|e| map_sqlx_error(e, "Failed to compute next display_order"))?;
                next_order
            }
        };

        let insert_query = format!(
            r#"
            INSERT INTO gallery_items (
                tenant_id, gallery_id, title, caption, image_url, alt_text,
                display_order, metadata
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING {GALLERY_ITEM_COLUMNS}
            "#
        );

        let row = sqlx::query_as::<_, GalleryItemRow>(&insert_query)
            .bind(data.tenant_id)
            .bind(data.gallery_id)
            .bind(&data.title)
            .bind(&data.caption)
            .bind(&data.image_url)
            .bind(&data.alt_text)
            .bind(display_order)
            .bind(&data.metadata)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to create gallery item"))?;

        // Smart auto-cover (only when cover_image_url IS NULL) + touch updated_at inside same RLS tx
        sqlx::query(
            r#"
            UPDATE galleries
            SET cover_image_url = COALESCE(cover_image_url, $3),
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(data.tenant_id)
        .bind(data.gallery_id)
        .bind(&data.image_url)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to auto-cover / touch gallery updated_at"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit create gallery item: {e}"))
        })?;

        Ok(GalleryItem::from(row))
    }

    pub(super) async fn create_gallery_items_batch(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        items: Vec<CreateGalleryItemData>,
    ) -> Result<Vec<GalleryItem>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let exists: Option<(Uuid,)> = sqlx::query_as(
            r#"
            SELECT id FROM galleries
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to lock gallery for batch item creation"))?;

        if exists.is_none() {
            return Err(AppError::NotFound(format!(
                "Gallery '{gallery_id}' not found"
            )));
        }

        let (mut next_order,): (i32,) = sqlx::query_as(
            r#"
            SELECT COALESCE(MAX(display_order) + 1, 0)
            FROM gallery_items
            WHERE tenant_id = $1 AND gallery_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to compute next display_order for batch"))?;

        let first_image_url = items.first().map(|i| i.image_url.clone());
        let mut qb = sqlx::QueryBuilder::<sqlx::Postgres>::new(
            "INSERT INTO gallery_items (tenant_id, gallery_id, title, caption, image_url, alt_text, display_order, metadata) ",
        );
        qb.push_values(items, |mut b, item| {
            let order = item.display_order.unwrap_or_else(|| {
                let current = next_order;
                next_order = next_order.saturating_add(1);
                current
            });
            b.push_bind(tenant_id)
                .push_bind(gallery_id)
                .push_bind(item.title)
                .push_bind(item.caption)
                .push_bind(item.image_url)
                .push_bind(item.alt_text)
                .push_bind(order)
                .push_bind(item.metadata);
        });
        qb.push(format!(" RETURNING {GALLERY_ITEM_COLUMNS}"));

        let rows: Vec<GalleryItemRow> = qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to create gallery items in batch"))?;
        let created: Vec<GalleryItem> = rows.into_iter().map(GalleryItem::from).collect();

        if let Some(ref first_url) = first_image_url {
            sqlx::query(
                r#"
                UPDATE galleries
                SET cover_image_url = COALESCE(cover_image_url, $3),
                    updated_at = NOW()
                WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .bind(gallery_id)
            .bind(first_url)
            .execute(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to auto-cover gallery in batch"))?;
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit batch create gallery items: {e}"))
        })?;

        Ok(created)
    }

    pub(super) async fn update_gallery_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
        data: UpdateGalleryItemData,
    ) -> Result<GalleryItem, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let select_query = format!(
            r#"
            SELECT {GALLERY_ITEM_COLUMNS}
            FROM gallery_items
            WHERE tenant_id = $1 AND gallery_id = $2 AND id = $3 AND deleted_at IS NULL
            FOR UPDATE
            "#
        );

        let current = sqlx::query_as::<_, GalleryItemRow>(&select_query)
            .bind(tenant_id)
            .bind(gallery_id)
            .bind(item_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to lock gallery item for update"))?
            .ok_or_else(|| AppError::NotFound(format!("Gallery item '{item_id}' not found")))?;

        let title = match data.title {
            Some(opt) => opt,
            None => current.title,
        };
        let caption = match data.caption {
            Some(opt) => opt,
            None => current.caption,
        };
        let image_url = data.image_url.unwrap_or(current.image_url);
        let alt_text = match data.alt_text {
            Some(opt) => opt,
            None => current.alt_text,
        };
        let display_order = data.display_order.unwrap_or(current.display_order);
        let metadata = data.metadata.unwrap_or(current.metadata);

        let update_query = format!(
            r#"
            UPDATE gallery_items
            SET title = $4,
                caption = $5,
                image_url = $6,
                alt_text = $7,
                display_order = $8,
                metadata = $9,
                updated_at = NOW()
            WHERE tenant_id = $1 AND gallery_id = $2 AND id = $3 AND deleted_at IS NULL
            RETURNING {GALLERY_ITEM_COLUMNS}
            "#
        );

        let updated = sqlx::query_as::<_, GalleryItemRow>(&update_query)
            .bind(tenant_id)
            .bind(gallery_id)
            .bind(item_id)
            .bind(&title)
            .bind(&caption)
            .bind(&image_url)
            .bind(&alt_text)
            .bind(display_order)
            .bind(&metadata)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to update gallery item"))?;

        sqlx::query(
            r#"
            UPDATE galleries SET updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to touch gallery updated_at"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update gallery item: {e}"))
        })?;

        Ok(GalleryItem::from(updated))
    }

    pub(super) async fn reorder_gallery_items(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_ids: &[Uuid],
    ) -> Result<Vec<GalleryItem>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let exists: Option<(Uuid,)> = sqlx::query_as(
            r#"
            SELECT id FROM galleries
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to lock gallery for reorder"))?;

        if exists.is_none() {
            return Err(AppError::NotFound(format!(
                "Gallery '{gallery_id}' not found"
            )));
        }

        let existing_rows: Vec<(Uuid,)> = sqlx::query_as(
            r#"
            SELECT id FROM gallery_items
            WHERE tenant_id = $1 AND gallery_id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to lock gallery items for reorder"))?;

        let existing_set: HashSet<Uuid> = existing_rows.into_iter().map(|(id,)| id).collect();
        for requested_id in item_ids {
            if !existing_set.contains(requested_id) {
                return Err(AppError::validation(
                    format!(
                        "Item '{requested_id}' does not belong to gallery '{gallery_id}' or does not exist"
                    ),
                    Vec::new(),
                ));
            }
        }

        if !item_ids.is_empty() {
            let orders: Vec<i32> = (0..item_ids.len())
                .map(|idx| i32::try_from(idx).unwrap_or(i32::MAX))
                .collect();
            sqlx::query(
                r#"
                UPDATE gallery_items AS g
                SET display_order = v.display_order, updated_at = NOW()
                FROM UNNEST($3::uuid[], $4::int4[]) AS v(id, display_order)
                WHERE g.tenant_id = $1 AND g.gallery_id = $2 AND g.id = v.id AND g.deleted_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .bind(gallery_id)
            .bind(item_ids)
            .bind(&orders)
            .execute(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to reorder gallery items"))?;
        }

        sqlx::query(
            r#"
            UPDATE galleries SET updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to touch gallery updated_at"))?;

        let items_query = format!(
            r#"
            SELECT {GALLERY_ITEM_COLUMNS}
            FROM gallery_items
            WHERE tenant_id = $1 AND gallery_id = $2 AND deleted_at IS NULL
            ORDER BY display_order ASC, created_at ASC
            "#
        );
        let items: Vec<GalleryItem> = sqlx::query_as::<_, GalleryItemRow>(&items_query)
            .bind(tenant_id)
            .bind(gallery_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch reordered gallery items"))?
            .into_iter()
            .map(GalleryItem::from)
            .collect();

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit reorder gallery items: {e}"))
        })?;

        Ok(items)
    }

    pub(super) async fn soft_delete_gallery_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let res = sqlx::query(
            r#"
            UPDATE gallery_items
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND gallery_id = $2 AND id = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .bind(item_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to delete gallery item"))?;

        if res.rows_affected() == 0 {
            return Err(AppError::NotFound(format!(
                "Gallery item '{item_id}' not found"
            )));
        }

        sqlx::query(
            r#"
            UPDATE galleries SET updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(gallery_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to touch gallery updated_at"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit soft_delete gallery item: {e}"))
        })?;

        Ok(())
    }
}
