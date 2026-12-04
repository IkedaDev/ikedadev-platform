use crate::domain::models::{ClientTag, TagTone};
use crate::domain::repositories::ClientTagRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct ClientTagRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    tone: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<ClientTagRow> for ClientTag {
    type Error = AppError;

    fn try_from(r: ClientTagRow) -> Result<Self, Self::Error> {
        let tone = TagTone::parse_str(&r.tone).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid client tag tone in DB: '{}'", r.tone))
        })?;
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            name: r.name,
            tone,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

/// PostgreSQL + RLS implementation of `ClientTagRepository`.
pub struct SqlxClientTagRepository {
    pool: PgPool,
}

impl SqlxClientTagRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

fn map_write_error(context: &str, err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "A client tag with the same name already exists in this tenant".to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("{context}: {err}"))
}

#[async_trait]
impl ClientTagRepository for SqlxClientTagRepository {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<ClientTag>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, ClientTagRow>(
            r#"
            SELECT id, tenant_id, name, tone, created_at, updated_at
            FROM client_tags
            WHERE tenant_id = $1
            ORDER BY lower(name) ASC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list client tags: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn count(&self, tenant_id: Uuid) -> Result<usize, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let count: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*)
            FROM client_tags
            WHERE tenant_id = $1
            "#,
        )
        .bind(tenant_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to count client tags: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(usize::try_from(count).unwrap_or(0))
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<ClientTag>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, ClientTagRow>(
            r#"
            SELECT id, tenant_id, name, tone, created_at, updated_at
            FROM client_tags
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find client tag by ID: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_name_ci(
        &self,
        tenant_id: Uuid,
        name: &str,
    ) -> Result<Option<ClientTag>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, ClientTagRow>(
            r#"
            SELECT id, tenant_id, name, tone, created_at, updated_at
            FROM client_tags
            WHERE tenant_id = $1 AND lower(name) = lower($2)
            LIMIT 1
            "#,
        )
        .bind(tenant_id)
        .bind(name)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find client tag by name: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn create(&self, tenant_id: Uuid, tag: &ClientTag) -> Result<ClientTag, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, ClientTagRow>(
            r#"
            INSERT INTO client_tags (id, tenant_id, name, tone, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, tenant_id, name, tone, created_at, updated_at
            "#,
        )
        .bind(tag.id)
        .bind(tenant_id)
        .bind(&tag.name)
        .bind(tag.tone.as_str())
        .bind(tag.created_at)
        .bind(tag.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_write_error("Failed to insert client tag", e))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.try_into()
    }

    async fn update_with_propagation(
        &self,
        tenant_id: Uuid,
        tag: &ClientTag,
        old_name: Option<&str>,
    ) -> Result<ClientTag, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, ClientTagRow>(
            r#"
            UPDATE client_tags
            SET name = $1, tone = $2, updated_at = NOW()
            WHERE id = $3 AND tenant_id = $4
            RETURNING id, tenant_id, name, tone, created_at, updated_at
            "#,
        )
        .bind(&tag.name)
        .bind(tag.tone.as_str())
        .bind(tag.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_write_error("Failed to update client tag", e))?
        .ok_or_else(|| AppError::NotFound(format!("Client tag '{}' not found", tag.id)))?;

        if let Some(prev_name) = old_name {
            if prev_name != tag.name {
                sqlx::query(
                    r#"
                    UPDATE clients
                    SET tags = array_replace(tags, $1, $2), updated_at = NOW()
                    WHERE tenant_id = $3 AND deleted_at IS NULL AND tags @> ARRAY[$1]::text[]
                    "#,
                )
                .bind(prev_name)
                .bind(&tag.name)
                .bind(tenant_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to propagate renamed client tag to clients: {e}"
                    ))
                })?;
            }
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.try_into()
    }

    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            DELETE FROM client_tags
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete client tag: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }
}
