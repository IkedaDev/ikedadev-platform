use crate::domain::models::Warehouse;
use crate::domain::repositories::{CreateWarehouseData, UpdateWarehouseData, WarehouseRepository};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct WarehouseRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    code: String,
    is_default: bool,
    is_active: bool,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl From<WarehouseRow> for Warehouse {
    fn from(r: WarehouseRow) -> Self {
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            name: r.name,
            code: r.code,
            is_default: r.is_default,
            is_active: r.is_active,
            metadata: r.metadata,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

pub struct SqlxWarehouseRepository {
    pool: PgPool,
}

impl SqlxWarehouseRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl WarehouseRepository for SqlxWarehouseRepository {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<Warehouse>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, WarehouseRow>(
            r#"
            SELECT id, tenant_id, name, code, is_default, is_active, metadata,
                   created_at, updated_at, deleted_at
            FROM warehouses
            WHERE tenant_id = $1 AND deleted_at IS NULL
            ORDER BY is_default DESC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list warehouses: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(rows.into_iter().map(Warehouse::from).collect())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
    ) -> Result<Option<Warehouse>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, WarehouseRow>(
            r#"
            SELECT id, tenant_id, name, code, is_default, is_active, metadata,
                   created_at, updated_at, deleted_at
            FROM warehouses
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(warehouse_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find warehouse: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.map(Warehouse::from))
    }

    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if data.is_default {
            sqlx::query(
                r#"
                UPDATE warehouses
                SET is_default = false, updated_at = NOW()
                WHERE tenant_id = $1 AND is_default = true AND deleted_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to unset previous default warehouse: {e}"))
            })?;
        }

        let row = sqlx::query_as::<_, WarehouseRow>(
            r#"
            INSERT INTO warehouses (tenant_id, name, code, is_default, is_active, metadata)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, tenant_id, name, code, is_default, is_active, metadata,
                      created_at, updated_at, deleted_at
            "#,
        )
        .bind(tenant_id)
        .bind(&data.name)
        .bind(&data.code)
        .bind(data.is_default)
        .bind(data.is_active)
        .bind(&data.metadata)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to create warehouse"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(Warehouse::from(row))
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
        data: UpdateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, WarehouseRow>(
            r#"
            SELECT id, tenant_id, name, code, is_default, is_active, metadata,
                   created_at, updated_at, deleted_at
            FROM warehouses
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .bind(warehouse_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock warehouse: {e}")))?;

        let Some(existing) = existing else {
            return Err(AppError::NotFound(format!(
                "Warehouse '{warehouse_id}' not found"
            )));
        };

        let next_is_default = data.is_default.unwrap_or(existing.is_default);
        if next_is_default && !existing.is_default {
            sqlx::query(
                r#"
                UPDATE warehouses
                SET is_default = false, updated_at = NOW()
                WHERE tenant_id = $1 AND is_default = true AND id <> $2 AND deleted_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .bind(warehouse_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to unset previous default warehouse: {e}"))
            })?;
        }

        let next_name = data.name.unwrap_or(existing.name);
        let next_code = data.code.unwrap_or(existing.code);
        let next_is_active = data.is_active.unwrap_or(existing.is_active);
        let next_metadata = data.metadata.unwrap_or(existing.metadata);

        let updated = sqlx::query_as::<_, WarehouseRow>(
            r#"
            UPDATE warehouses
            SET name = $1,
                code = $2,
                is_default = $3,
                is_active = $4,
                metadata = $5,
                updated_at = NOW()
            WHERE tenant_id = $6 AND id = $7 AND deleted_at IS NULL
            RETURNING id, tenant_id, name, code, is_default, is_active, metadata,
                      created_at, updated_at, deleted_at
            "#,
        )
        .bind(&next_name)
        .bind(&next_code)
        .bind(next_is_default)
        .bind(next_is_active)
        .bind(&next_metadata)
        .bind(tenant_id)
        .bind(warehouse_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "Failed to update warehouse"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(Warehouse::from(updated))
    }

    async fn soft_delete(&self, tenant_id: Uuid, warehouse_id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let has_active_stock_or_res: bool = sqlx::query_scalar(
            r#"
            SELECT EXISTS (
                SELECT 1 FROM stock_levels
                WHERE tenant_id = $1 AND warehouse_id = $2 AND (on_hand <> 0 OR reserved > 0)
            ) OR EXISTS (
                SELECT 1 FROM stock_reservations
                WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'ACTIVE' AND expires_at > NOW()
            )
            "#,
        )
        .bind(tenant_id)
        .bind(warehouse_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to check warehouse stock before delete: {e}"))
        })?;

        if has_active_stock_or_res {
            return Err(AppError::Conflict(
                "Cannot delete warehouse with non-zero stock or active reservations".to_string(),
            ));
        }

        let res = sqlx::query(
            r#"
            UPDATE warehouses
            SET deleted_at = NOW(), is_default = false, is_active = false, updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(warehouse_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete warehouse: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
