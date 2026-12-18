use crate::domain::models::{
    ImportSectionsResult, SectionFieldDefinition, SectionImportMode, SectionStatus, SiteSection,
};
use crate::domain::ports::{
    CreateSectionData, ImportBlueprintOutcome, ImportSectionPreparedItem, SectionRepository,
    UpdateSectionData,
};
use crate::domain::section_services::validate_and_sanitize_content;
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct SectionRow {
    id: Uuid,
    tenant_id: Uuid,
    section_key: String,
    title: String,
    description: Option<String>,
    display_order: i32,
    fields_schema: serde_json::Value,
    content: serde_json::Value,
    status: String,
    is_structure_locked: bool,
    published_at: Option<DateTime<Utc>>,
    updated_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<SectionRow> for SiteSection {
    type Error = AppError;

    fn try_from(r: SectionRow) -> Result<Self, Self::Error> {
        let fields_schema: Vec<SectionFieldDefinition> = serde_json::from_value(r.fields_schema)
            .map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to deserialize site_sections.fields_schema: {e}"
                ))
            })?;
        let status = SectionStatus::parse(&r.status).ok_or_else(|| {
            AppError::InternalServerError(format!("Invalid section status in DB: '{}'", r.status))
        })?;

        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            section_key: r.section_key,
            title: r.title,
            description: r.description,
            display_order: r.display_order,
            fields_schema,
            content: r.content,
            status,
            is_structure_locked: r.is_structure_locked,
            published_at: r.published_at,
            updated_by: r.updated_by,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        })
    }
}

pub struct SqlxSectionRepository {
    pool: PgPool,
}

impl SqlxSectionRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const SECTION_COLUMNS: &str = r#"
    id, tenant_id, section_key, title, description, display_order,
    fields_schema, content, status, is_structure_locked,
    published_at, updated_by, created_at, updated_at, deleted_at
"#;

#[async_trait]
impl SectionRepository for SqlxSectionRepository {
    async fn create(&self, data: CreateSectionData) -> Result<SiteSection, AppError> {
        let schema_json = serde_json::to_value(&data.fields_schema)
            .map_err(|e| AppError::BadRequest(format!("Failed to serialize fields_schema: {e}")))?;

        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;
        let query = format!(
            r#"
            INSERT INTO site_sections (
                tenant_id, section_key, title, description, display_order,
                fields_schema, content, status, is_structure_locked, updated_by
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'DRAFT', $8, $9)
            RETURNING {SECTION_COLUMNS}
            "#
        );

        let row = sqlx::query_as::<_, SectionRow>(&query)
            .bind(data.tenant_id)
            .bind(&data.section_key)
            .bind(&data.title)
            .bind(&data.description)
            .bind(data.display_order)
            .bind(&schema_json)
            .bind(&data.content)
            .bind(data.is_structure_locked)
            .bind(data.updated_by)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to create site section"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit create site_section: {e}"))
        })?;

        SiteSection::try_from(row)
    }

    async fn list(
        &self,
        tenant_id: Uuid,
        status: Option<SectionStatus>,
    ) -> Result<Vec<SiteSection>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = if let Some(st) = status {
            let query = format!(
                r#"
                SELECT {SECTION_COLUMNS}
                FROM site_sections
                WHERE tenant_id = $1 AND status = $2 AND deleted_at IS NULL
                ORDER BY display_order ASC, created_at ASC
                "#
            );
            sqlx::query_as::<_, SectionRow>(&query)
                .bind(tenant_id)
                .bind(st.as_str())
                .fetch_all(&mut *tx)
                .await
                .map_err(|e| map_sqlx_error(e, "Failed to list site sections"))?
        } else {
            let query = format!(
                r#"
                SELECT {SECTION_COLUMNS}
                FROM site_sections
                WHERE tenant_id = $1 AND deleted_at IS NULL
                ORDER BY display_order ASC, created_at ASC
                "#
            );
            sqlx::query_as::<_, SectionRow>(&query)
                .bind(tenant_id)
                .fetch_all(&mut *tx)
                .await
                .map_err(|e| map_sqlx_error(e, "Failed to list site sections"))?
        };

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit list site_sections: {e}"))
        })?;

        rows.into_iter().map(SiteSection::try_from).collect()
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<SiteSection>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let query = format!(
            r#"
            SELECT {SECTION_COLUMNS}
            FROM site_sections
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#
        );

        let row = sqlx::query_as::<_, SectionRow>(&query)
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to find site section by id"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_by_id site_section: {e}"))
        })?;

        row.map(SiteSection::try_from).transpose()
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        section_key: &str,
    ) -> Result<Option<SiteSection>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let query = format!(
            r#"
            SELECT {SECTION_COLUMNS}
            FROM site_sections
            WHERE tenant_id = $1 AND section_key = $2 AND deleted_at IS NULL
            "#
        );

        let row = sqlx::query_as::<_, SectionRow>(&query)
            .bind(tenant_id)
            .bind(section_key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to find site section by key"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_by_key site_section: {e}"))
        })?;

        row.map(SiteSection::try_from).transpose()
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateSectionData,
    ) -> Result<SiteSection, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let current_query = format!(
            r#"
            SELECT {SECTION_COLUMNS}
            FROM site_sections
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#
        );
        let current = sqlx::query_as::<_, SectionRow>(&current_query)
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to lock site section for update"))?
            .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))?;

        let section_key = data.section_key.unwrap_or(current.section_key);
        let title = data.title.unwrap_or(current.title);
        let description = match data.description {
            Some(opt) => opt,
            None => current.description,
        };
        let display_order = data.display_order.unwrap_or(current.display_order);
        let fields_schema = match data.fields_schema {
            Some(schema) => serde_json::to_value(&schema).map_err(|e| {
                AppError::BadRequest(format!("Failed to serialize fields_schema: {e}"))
            })?,
            None => current.fields_schema,
        };
        let content = data.content.unwrap_or(current.content);
        let is_structure_locked = data
            .is_structure_locked
            .unwrap_or(current.is_structure_locked);
        let updated_by = data.updated_by.or(current.updated_by);

        let update_query = format!(
            r#"
            UPDATE site_sections
            SET section_key = $3,
                title = $4,
                description = $5,
                display_order = $6,
                fields_schema = $7,
                content = $8,
                is_structure_locked = $9,
                updated_by = $10,
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            RETURNING {SECTION_COLUMNS}
            "#
        );

        let row = sqlx::query_as::<_, SectionRow>(&update_query)
            .bind(tenant_id)
            .bind(id)
            .bind(&section_key)
            .bind(&title)
            .bind(&description)
            .bind(display_order)
            .bind(&fields_schema)
            .bind(&content)
            .bind(is_structure_locked)
            .bind(updated_by)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to update site section"))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update site_section: {e}"))
        })?;

        SiteSection::try_from(row)
    }

    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: SectionStatus,
        published_at: Option<DateTime<Utc>>,
        updated_by: Option<Uuid>,
    ) -> Result<SiteSection, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let query = format!(
            r#"
            UPDATE site_sections
            SET status = $3,
                published_at = $4,
                updated_by = COALESCE($5, updated_by),
                updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            RETURNING {SECTION_COLUMNS}
            "#
        );

        let row = sqlx::query_as::<_, SectionRow>(&query)
            .bind(tenant_id)
            .bind(id)
            .bind(status.as_str())
            .bind(published_at)
            .bind(updated_by)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to update site section status"))?
            .ok_or_else(|| AppError::NotFound(format!("Section {id} not found")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update_status site_section: {e}"))
        })?;

        SiteSection::try_from(row)
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let result = sqlx::query(
            r#"
            UPDATE site_sections
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to delete site section"))?;

        if result.rows_affected() == 0 {
            return Err(AppError::NotFound(format!("Section {id} not found")));
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit soft_delete site_section: {e}"))
        })?;

        Ok(())
    }

    async fn import_blueprint(
        &self,
        tenant_id: Uuid,
        mode: SectionImportMode,
        overwrite_existing_content: bool,
        allow_http_urls: bool,
        updated_by: Option<Uuid>,
        items: Vec<ImportSectionPreparedItem>,
    ) -> Result<ImportBlueprintOutcome, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let now = Utc::now();

        let mut created = 0usize;
        let mut updated = 0usize;
        let mut skipped = 0usize;
        let mut section_keys = Vec::with_capacity(items.len());
        let mut published_webhook_target: Option<(Uuid, String)> = None;

        for item in items {
            let existing: Option<(Uuid, String)> = sqlx::query_as(
                r#"
                SELECT id, status
                FROM site_sections
                WHERE tenant_id = $1 AND section_key = $2 AND deleted_at IS NULL
                FOR UPDATE
                "#,
            )
            .bind(tenant_id)
            .bind(&item.section_key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_sqlx_error(e, "Failed to lookup site section during import"))?;

            match existing {
                None => {
                    let schema_json = serde_json::to_value(&item.fields_schema).map_err(|e| {
                        AppError::BadRequest(format!("Failed to serialize fields_schema: {e}"))
                    })?;
                    let published_at = if item.new_status == SectionStatus::Published {
                        Some(now)
                    } else {
                        None
                    };

                    let inserted_id: Uuid = sqlx::query_scalar(
                        r#"
                        INSERT INTO site_sections (
                            tenant_id, section_key, title, description, display_order,
                            fields_schema, content, status, is_structure_locked,
                            published_at, updated_by
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                        RETURNING id
                        "#,
                    )
                    .bind(tenant_id)
                    .bind(&item.section_key)
                    .bind(&item.title)
                    .bind(&item.description)
                    .bind(item.display_order)
                    .bind(&schema_json)
                    .bind(&item.new_content)
                    .bind(item.new_status.as_str())
                    .bind(item.is_structure_locked)
                    .bind(published_at)
                    .bind(updated_by)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|e| map_sqlx_error(e, "Failed to insert imported site section"))?;

                    created += 1;
                    if item.new_status == SectionStatus::Published
                        && published_webhook_target.is_none()
                    {
                        published_webhook_target = Some((inserted_id, item.section_key.clone()));
                    }
                    section_keys.push(item.section_key);
                }
                Some((existing_id, existing_status_raw)) => match mode {
                    SectionImportMode::CreateOnly => {
                        skipped += 1;
                    }
                    SectionImportMode::SyncSchema => {
                        let existing_status = SectionStatus::parse(&existing_status_raw)
                            .unwrap_or(SectionStatus::Draft);
                        let schema_json =
                            serde_json::to_value(&item.fields_schema).map_err(|e| {
                                AppError::BadRequest(format!(
                                    "Failed to serialize fields_schema: {e}"
                                ))
                            })?;

                        if overwrite_existing_content {
                            let raw_content = item
                                .raw_overwrite_content
                                .unwrap_or_else(|| serde_json::json!({}));
                            let sanitized_content = validate_and_sanitize_content(
                                &item.fields_schema,
                                &raw_content,
                                existing_status == SectionStatus::Published,
                                allow_http_urls,
                            )?;
                            sqlx::query(
                                r#"
                                UPDATE site_sections
                                SET title = $3,
                                    description = $4,
                                    display_order = $5,
                                    fields_schema = $6,
                                    content = $7,
                                    is_structure_locked = $8,
                                    updated_by = COALESCE($9, updated_by),
                                    updated_at = NOW()
                                WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
                                "#,
                            )
                            .bind(tenant_id)
                            .bind(existing_id)
                            .bind(&item.title)
                            .bind(&item.description)
                            .bind(item.display_order)
                            .bind(&schema_json)
                            .bind(&sanitized_content)
                            .bind(item.is_structure_locked)
                            .bind(updated_by)
                            .execute(&mut *tx)
                            .await
                            .map_err(|e| {
                                map_sqlx_error(e, "Failed to sync site section with content")
                            })?;
                        } else {
                            sqlx::query(
                                r#"
                                UPDATE site_sections
                                SET title = $3,
                                    description = $4,
                                    display_order = $5,
                                    fields_schema = $6,
                                    is_structure_locked = $7,
                                    updated_by = COALESCE($8, updated_by),
                                    updated_at = NOW()
                                WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
                                "#,
                            )
                            .bind(tenant_id)
                            .bind(existing_id)
                            .bind(&item.title)
                            .bind(&item.description)
                            .bind(item.display_order)
                            .bind(&schema_json)
                            .bind(item.is_structure_locked)
                            .bind(updated_by)
                            .execute(&mut *tx)
                            .await
                            .map_err(|e| map_sqlx_error(e, "Failed to sync site section schema"))?;
                        }

                        updated += 1;
                        if existing_status == SectionStatus::Published
                            && published_webhook_target.is_none()
                        {
                            published_webhook_target =
                                Some((existing_id, item.section_key.clone()));
                        }
                        section_keys.push(item.section_key);
                    }
                },
            }
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit import site_sections: {e}"))
        })?;

        Ok(ImportBlueprintOutcome {
            result: ImportSectionsResult {
                created,
                updated,
                skipped,
                section_keys,
            },
            published_webhook_target,
        })
    }
}
