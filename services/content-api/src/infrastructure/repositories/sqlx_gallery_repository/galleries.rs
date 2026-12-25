use super::rows::{GalleryItemRow, GalleryRow, GALLERY_ITEM_COLUMNS, GALLERY_SELECT_COLUMNS};
use super::SqlxGalleryRepository;
use crate::domain::models::{Gallery, GalleryItem, GalleryStatus};
use crate::domain::ports::{CreateGalleryData, GalleryListFilter, UpdateGalleryData};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

impl SqlxGalleryRepository {
    pub(super) async fn create_gallery(
        &self,
        data: CreateGalleryData,
    ) -> Result<Gallery, AppError> {
        let seo_json = serde_json::to_value(&data.seo)
            .map_err(|e| AppError::BadRequest(format!("Failed to serialize gallery seo: {e}")))?;

        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;

        let query = r#"
            INSERT INTO galleries (
                tenant_id, slug, title, description, cover_image_url,
                status, display_order, event_date, category, tags,
                location, credit, is_featured, seo, metadata, updated_by
            )
            VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING
                id, tenant_id, slug, title, description, cover_image_url,
                status, display_order, event_date, category, tags,
                location, credit, is_featured, seo, metadata,
                published_at, updated_by, created_at, updated_at, deleted_at,
                0::BIGINT AS items_count
        "#;

        let row = sqlx::query_as::<_, GalleryRow>(query)
            .bind(data.tenant_id)
            .bind(&data.slug)
            .bind(&data.title)
            .bind(&data.description)
            .bind(&data.cover_image_url)
            .bind(data.display_order)
            .bind(data.event_date)
            .bind(&data.category)
            .bind(&data.tags)
            .bind(&data.location)
            .bind(&data.credit)
            .bind(data.is_featured)
            .bind(&seo_json)
            .bind(&data.metadata)
            .bind(data.updated_by)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to create gallery"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit create gallery: {e}"))
        })?;

        let mut gallery = Gallery::try_from(row)?;
        gallery.items = Some(Vec::new());
        Ok(gallery)
    }

    pub(super) async fn list_galleries(
        &self,
        tenant_id: Uuid,
        filter: &GalleryListFilter,
    ) -> Result<Vec<Gallery>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT ");
        qb.push(GALLERY_SELECT_COLUMNS);
        qb.push(" FROM galleries g WHERE g.tenant_id = ");
        qb.push_bind(tenant_id);
        qb.push(" AND g.deleted_at IS NULL");

        if let Some(st) = filter.status {
            qb.push(" AND g.status = ");
            qb.push_bind(st.as_str());
        }
        if let Some(ref cat) = filter.category {
            qb.push(" AND LOWER(g.category) = LOWER(");
            qb.push_bind(cat);
            qb.push(")");
        }
        if let Some(ref tag) = filter.tag {
            qb.push(" AND ");
            qb.push_bind(tag);
            qb.push(" = ANY(g.tags)");
        }
        if let Some(featured) = filter.featured {
            qb.push(" AND g.is_featured = ");
            qb.push_bind(featured);
        }
        if let Some(year) = filter.year {
            qb.push(" AND EXTRACT(YEAR FROM g.event_date)::INTEGER = ");
            qb.push_bind(year);
        }

        qb.push(" ORDER BY g.is_featured DESC, g.event_date DESC NULLS LAST, g.display_order ASC, g.created_at ASC");

        let rows = qb
            .build_query_as::<GalleryRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to list galleries"))?;

        let mut galleries: Vec<Gallery> = rows
            .into_iter()
            .map(Gallery::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        if filter.include_items && !galleries.is_empty() {
            let gallery_ids: Vec<Uuid> = galleries.iter().map(|g| g.id).collect();
            let items_query = format!(
                r#"
                SELECT {GALLERY_ITEM_COLUMNS}
                FROM gallery_items
                WHERE tenant_id = $1
                  AND gallery_id = ANY($2)
                  AND deleted_at IS NULL
                ORDER BY display_order ASC, created_at ASC
                "#
            );
            let item_rows = sqlx::query_as::<_, GalleryItemRow>(&items_query)
                .bind(tenant_id)
                .bind(&gallery_ids)
                .fetch_all(&mut *tx)
                .await
                .map_err(|e| map_sqlx_error(e, "Failed to load gallery items"))?;

            let mut by_gallery: HashMap<Uuid, Vec<GalleryItem>> = HashMap::new();
            for row in item_rows {
                let item = GalleryItem::from(row);
                by_gallery.entry(item.gallery_id).or_default().push(item);
            }

            for gallery in &mut galleries {
                let items = by_gallery.remove(&gallery.id).unwrap_or_default();
                gallery.items_count = i64::try_from(items.len()).unwrap_or(gallery.items_count);
                gallery.items = Some(items);
            }
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit list galleries: {e}"))
        })?;

        Ok(galleries)
    }

    pub(super) async fn find_gallery_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        include_items: bool,
    ) -> Result<Option<Gallery>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let query = format!(
            r#"
            SELECT {GALLERY_SELECT_COLUMNS}
            FROM galleries g
            WHERE g.tenant_id = $1 AND g.id = $2 AND g.deleted_at IS NULL
            "#
        );

        let row = sqlx::query_as::<_, GalleryRow>(&query)
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch gallery"))?;

        let mut gallery = match row {
            Some(r) => Gallery::try_from(r)?,
            None => {
                tx.commit().await.map_err(|e| {
                    AppError::DatabaseError(format!("Failed to commit find_by_id gallery: {e}"))
                })?;
                return Ok(None);
            }
        };

        if include_items {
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
                .bind(id)
                .fetch_all(&mut *tx)
                .await
                .map_err(|e| map_sqlx_error(e, "Failed to fetch gallery items"))?
                .into_iter()
                .map(GalleryItem::from)
                .collect();
            gallery.items_count = i64::try_from(items.len()).unwrap_or(gallery.items_count);
            gallery.items = Some(items);
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_by_id gallery: {e}"))
        })?;

        Ok(Some(gallery))
    }

    pub(super) async fn find_published_gallery_by_slug(
        &self,
        tenant_id: Uuid,
        slug: &str,
    ) -> Result<Option<Gallery>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let query = format!(
            r#"
            SELECT {GALLERY_SELECT_COLUMNS}
            FROM galleries g
            WHERE g.tenant_id = $1
              AND g.slug = $2
              AND g.status = 'PUBLISHED'
              AND g.deleted_at IS NULL
            "#
        );

        let row = sqlx::query_as::<_, GalleryRow>(&query)
            .bind(tenant_id)
            .bind(slug)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch published gallery by slug"))?;

        let mut gallery = match row {
            Some(r) => Gallery::try_from(r)?,
            None => {
                tx.commit().await.map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to commit find_published_by_slug gallery: {e}"
                    ))
                })?;
                return Ok(None);
            }
        };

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
            .bind(gallery.id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch gallery items"))?
            .into_iter()
            .map(GalleryItem::from)
            .collect();

        gallery.items_count = i64::try_from(items.len()).unwrap_or(gallery.items_count);
        gallery.items = Some(items);

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to commit find_published_by_slug gallery: {e}"
            ))
        })?;

        Ok(Some(gallery))
    }

    pub(super) async fn update_gallery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateGalleryData,
    ) -> Result<Gallery, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let select_query = format!(
            r#"
            SELECT {GALLERY_SELECT_COLUMNS}
            FROM galleries g
            WHERE g.tenant_id = $1 AND g.id = $2 AND g.deleted_at IS NULL
            FOR UPDATE
            "#
        );
        let current_row = sqlx::query_as::<_, GalleryRow>(&select_query)
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to lock gallery for update"))?
            .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))?;

        let title = data.title.unwrap_or(current_row.title);
        let slug = data.slug.unwrap_or(current_row.slug);
        let description = match data.description {
            Some(opt) => opt,
            None => current_row.description,
        };
        let cover_image_url = match data.cover_image_url {
            Some(opt) => opt,
            None => current_row.cover_image_url,
        };
        let display_order = data.display_order.unwrap_or(current_row.display_order);
        let event_date = match data.event_date {
            Some(opt) => opt,
            None => current_row.event_date,
        };
        let category = match data.category {
            Some(opt) => opt,
            None => current_row.category,
        };
        let tags = data.tags.unwrap_or(current_row.tags);
        let location = match data.location {
            Some(opt) => opt,
            None => current_row.location,
        };
        let credit = match data.credit {
            Some(opt) => opt,
            None => current_row.credit,
        };
        let is_featured = data.is_featured.unwrap_or(current_row.is_featured);
        let seo_json = match data.seo {
            Some(s) => serde_json::to_value(&s).map_err(|e| {
                AppError::BadRequest(format!("Failed to serialize gallery seo: {e}"))
            })?,
            None => current_row.seo,
        };
        let metadata = data.metadata.unwrap_or(current_row.metadata);

        let update_query = r#"
            UPDATE galleries
            SET title = $3,
                slug = $4,
                description = $5,
                cover_image_url = $6,
                display_order = $7,
                event_date = $8,
                category = $9,
                tags = $10,
                location = $11,
                credit = $12,
                is_featured = $13,
                seo = $14,
                metadata = $15,
                updated_by = COALESCE($16, updated_by),
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            RETURNING
                id, tenant_id, slug, title, description, cover_image_url,
                status, display_order, event_date, category, tags,
                location, credit, is_featured, seo, metadata,
                published_at, updated_by, created_at, updated_at, deleted_at,
                (
                    SELECT COUNT(*)
                    FROM gallery_items gi
                    WHERE gi.gallery_id = galleries.id
                      AND gi.tenant_id = galleries.tenant_id
                      AND gi.deleted_at IS NULL
                ) AS items_count
        "#;

        let updated_row = sqlx::query_as::<_, GalleryRow>(update_query)
            .bind(tenant_id)
            .bind(id)
            .bind(&title)
            .bind(&slug)
            .bind(&description)
            .bind(&cover_image_url)
            .bind(display_order)
            .bind(event_date)
            .bind(&category)
            .bind(&tags)
            .bind(&location)
            .bind(&credit)
            .bind(is_featured)
            .bind(&seo_json)
            .bind(&metadata)
            .bind(data.updated_by)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to update gallery"))?;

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
            .bind(id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch gallery items after update"))?
            .into_iter()
            .map(GalleryItem::from)
            .collect();

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update gallery: {e}"))
        })?;

        let mut gallery = Gallery::try_from(updated_row)?;
        gallery.items_count = i64::try_from(items.len()).unwrap_or(gallery.items_count);
        gallery.items = Some(items);
        Ok(gallery)
    }

    pub(super) async fn update_gallery_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: GalleryStatus,
        updated_by: Option<Uuid>,
    ) -> Result<Gallery, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let query = r#"
            UPDATE galleries
            SET status = $3,
                published_at = CASE
                    WHEN $3 = 'PUBLISHED' THEN COALESCE(published_at, NOW())
                    ELSE published_at
                END,
                updated_by = COALESCE($4, updated_by),
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            RETURNING
                id, tenant_id, slug, title, description, cover_image_url,
                status, display_order, event_date, category, tags,
                location, credit, is_featured, seo, metadata,
                published_at, updated_by, created_at, updated_at, deleted_at,
                (
                    SELECT COUNT(*)
                    FROM gallery_items gi
                    WHERE gi.gallery_id = galleries.id
                      AND gi.tenant_id = galleries.tenant_id
                      AND gi.deleted_at IS NULL
                ) AS items_count
        "#;

        let row = sqlx::query_as::<_, GalleryRow>(query)
            .bind(tenant_id)
            .bind(id)
            .bind(status.as_str())
            .bind(updated_by)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to update gallery status"))?
            .ok_or_else(|| AppError::NotFound(format!("Gallery '{id}' not found")))?;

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
            .bind(id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to fetch gallery items after status update"))?
            .into_iter()
            .map(GalleryItem::from)
            .collect();

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update gallery status: {e}"))
        })?;

        let mut gallery = Gallery::try_from(row)?;
        gallery.items_count = i64::try_from(items.len()).unwrap_or(gallery.items_count);
        gallery.items = Some(items);
        Ok(gallery)
    }

    pub(super) async fn soft_delete_gallery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        updated_by: Option<Uuid>,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let res = sqlx::query(
            r#"
            UPDATE galleries
            SET deleted_at = NOW(),
                updated_by = COALESCE($3, updated_by),
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(id)
        .bind(updated_by)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to delete gallery"))?;

        if res.rows_affected() == 0 {
            return Err(AppError::NotFound(format!("Gallery '{id}' not found")));
        }

        sqlx::query(
            r#"
            UPDATE gallery_items
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND gallery_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to delete gallery items"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit soft_delete gallery: {e}"))
        })?;

        Ok(())
    }
}
