use crate::domain::models::{Gallery, GalleryItem, GallerySeo, GalleryStatus};
use crate::domain::ports::{
    CreateGalleryData, CreateGalleryItemData, GalleryListFilter, GalleryRepository,
    UpdateGalleryData, UpdateGalleryItemData,
};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct GalleryRow {
    id: Uuid,
    tenant_id: Uuid,
    slug: String,
    title: String,
    description: Option<String>,
    cover_image_url: Option<String>,
    status: String,
    display_order: i32,
    event_date: Option<NaiveDate>,
    category: Option<String>,
    tags: Vec<String>,
    location: Option<String>,
    credit: Option<String>,
    is_featured: bool,
    seo: serde_json::Value,
    metadata: serde_json::Value,
    published_at: Option<DateTime<Utc>>,
    updated_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
    items_count: i64,
}

#[derive(Debug, FromRow)]
struct GalleryItemRow {
    id: Uuid,
    tenant_id: Uuid,
    gallery_id: Uuid,
    title: Option<String>,
    caption: Option<String>,
    image_url: String,
    alt_text: Option<String>,
    display_order: i32,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<GalleryRow> for Gallery {
    type Error = AppError;

    fn try_from(r: GalleryRow) -> Result<Self, Self::Error> {
        let status = GalleryStatus::parse(&r.status).ok_or_else(|| {
            AppError::InternalServerError(format!("Invalid gallery status in DB: '{}'", r.status))
        })?;
        let seo: GallerySeo = serde_json::from_value(r.seo).unwrap_or_default();

        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            slug: r.slug,
            title: r.title,
            description: r.description,
            cover_image_url: r.cover_image_url,
            status,
            display_order: r.display_order,
            event_date: r.event_date,
            category: r.category,
            tags: r.tags,
            location: r.location,
            credit: r.credit,
            is_featured: r.is_featured,
            seo,
            metadata: r.metadata,
            published_at: r.published_at,
            updated_by: r.updated_by,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
            items_count: r.items_count,
            items: None,
        })
    }
}

impl From<GalleryItemRow> for GalleryItem {
    fn from(r: GalleryItemRow) -> Self {
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            gallery_id: r.gallery_id,
            title: r.title,
            caption: r.caption,
            image_url: r.image_url,
            alt_text: r.alt_text,
            display_order: r.display_order,
            metadata: r.metadata,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

pub struct SqlxGalleryRepository {
    pool: PgPool,
}

impl SqlxGalleryRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const GALLERY_SELECT_COLUMNS: &str = r#"
    g.id, g.tenant_id, g.slug, g.title, g.description, g.cover_image_url,
    g.status, g.display_order, g.event_date, g.category, g.tags,
    g.location, g.credit, g.is_featured, g.seo, g.metadata,
    g.published_at, g.updated_by, g.created_at, g.updated_at, g.deleted_at,
    (
        SELECT COUNT(*)
        FROM gallery_items gi
        WHERE gi.gallery_id = g.id
          AND gi.tenant_id = g.tenant_id
          AND gi.deleted_at IS NULL
    ) AS items_count
"#;

const GALLERY_ITEM_COLUMNS: &str = r#"
    id, tenant_id, gallery_id, title, caption, image_url, alt_text,
    display_order, metadata, created_at, updated_at, deleted_at
"#;

#[async_trait]
impl GalleryRepository for SqlxGalleryRepository {
    async fn create(&self, data: CreateGalleryData) -> Result<Gallery, AppError> {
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

    async fn list(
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

    async fn find_by_id(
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

    async fn find_published_by_slug(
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

    async fn update(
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

    async fn update_status(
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

    async fn soft_delete(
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

    async fn create_item(&self, data: CreateGalleryItemData) -> Result<GalleryItem, AppError> {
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

    async fn create_items_batch(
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

    async fn update_item(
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

    async fn reorder_items(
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

    async fn soft_delete_item(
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
