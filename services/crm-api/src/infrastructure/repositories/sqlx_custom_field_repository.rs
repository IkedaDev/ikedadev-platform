use crate::domain::models::{ClientCustomField, CustomFieldType};
use crate::domain::repositories::CustomFieldRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct CustomFieldRow {
    id: Uuid,
    tenant_id: Uuid,
    key: String,
    label: String,
    field_type: String,
    options: Vec<String>,
    placeholder: Option<String>,
    is_required: bool,
    sort_order: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<CustomFieldRow> for ClientCustomField {
    type Error = AppError;

    fn try_from(r: CustomFieldRow) -> Result<Self, Self::Error> {
        let field_type = CustomFieldType::parse_str(&r.field_type).ok_or_else(|| {
            AppError::DatabaseError(format!(
                "Invalid custom field type in DB: '{}'",
                r.field_type
            ))
        })?;
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            key: r.key,
            label: r.label,
            field_type,
            options: r.options,
            placeholder: r.placeholder,
            is_required: r.is_required,
            sort_order: r.sort_order,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

/// PostgreSQL + RLS implementation of `CustomFieldRepository`.
pub struct SqlxCustomFieldRepository {
    pool: PgPool,
}

impl SqlxCustomFieldRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

fn map_write_error(context: &str, err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "A custom field with the same key already exists in this tenant".to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("{context}: {err}"))
}

#[async_trait]
impl CustomFieldRepository for SqlxCustomFieldRepository {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<ClientCustomField>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, CustomFieldRow>(
            r#"
            SELECT id, tenant_id, key, label, field_type, options, placeholder,
                   is_required, sort_order, created_at, updated_at
            FROM client_custom_fields
            WHERE tenant_id = $1
            ORDER BY sort_order ASC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list custom fields: {e}")))?;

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
            FROM client_custom_fields
            WHERE tenant_id = $1
            "#,
        )
        .bind(tenant_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to count custom fields: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(usize::try_from(count).unwrap_or(0))
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<ClientCustomField>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CustomFieldRow>(
            r#"
            SELECT id, tenant_id, key, label, field_type, options, placeholder,
                   is_required, sort_order, created_at, updated_at
            FROM client_custom_fields
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find custom field by ID: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        key: &str,
    ) -> Result<Option<ClientCustomField>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CustomFieldRow>(
            r#"
            SELECT id, tenant_id, key, label, field_type, options, placeholder,
                   is_required, sort_order, created_at, updated_at
            FROM client_custom_fields
            WHERE key = $1 AND tenant_id = $2
            "#,
        )
        .bind(key)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find custom field by key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn create(
        &self,
        tenant_id: Uuid,
        field: &ClientCustomField,
    ) -> Result<ClientCustomField, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CustomFieldRow>(
            r#"
            INSERT INTO client_custom_fields (
                id, tenant_id, key, label, field_type, options, placeholder,
                is_required, sort_order, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING id, tenant_id, key, label, field_type, options, placeholder,
                      is_required, sort_order, created_at, updated_at
            "#,
        )
        .bind(field.id)
        .bind(tenant_id)
        .bind(&field.key)
        .bind(&field.label)
        .bind(field.field_type.as_str())
        .bind(&field.options)
        .bind(&field.placeholder)
        .bind(field.is_required)
        .bind(field.sort_order)
        .bind(field.created_at)
        .bind(field.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_write_error("Failed to insert custom field", e))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.try_into()
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        field: &ClientCustomField,
    ) -> Result<ClientCustomField, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CustomFieldRow>(
            r#"
            UPDATE client_custom_fields
            SET label = $1, field_type = $2, options = $3, placeholder = $4,
                is_required = $5, sort_order = $6, updated_at = NOW()
            WHERE id = $7 AND tenant_id = $8
            RETURNING id, tenant_id, key, label, field_type, options, placeholder,
                      is_required, sort_order, created_at, updated_at
            "#,
        )
        .bind(&field.label)
        .bind(field.field_type.as_str())
        .bind(&field.options)
        .bind(&field.placeholder)
        .bind(field.is_required)
        .bind(field.sort_order)
        .bind(field.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_write_error("Failed to update custom field", e))?
        .ok_or_else(|| AppError::NotFound(format!("Custom field '{}' not found", field.id)))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.try_into()
    }

    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            DELETE FROM client_custom_fields
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete custom field: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }
}
