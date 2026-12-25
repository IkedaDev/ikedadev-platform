use crate::domain::ports::IdempotencyRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use sqlx::PgPool;
use uuid::Uuid;

pub struct SqlxIdempotencyRepository {
    pool: PgPool,
}

impl SqlxIdempotencyRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl IdempotencyRepository for SqlxIdempotencyRepository {
    async fn find_delivery_id(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<Uuid>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let id = sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT delivery_id
            FROM notification_idempotency_keys
            WHERE tenant_id = $1 AND idempotency_key = $2
            "#,
        )
        .bind(tenant_id)
        .bind(idempotency_key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to query idempotency key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        Ok(id)
    }

    async fn try_reserve(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            r#"
            INSERT INTO notification_idempotency_keys (tenant_id, idempotency_key, delivery_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
            "#,
        )
        .bind(tenant_id)
        .bind(idempotency_key)
        .bind(delivery_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to reserve idempotency key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        Ok(res.rows_affected() == 1)
    }

    async fn release(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            r#"
            DELETE FROM notification_idempotency_keys
            WHERE tenant_id = $1 AND idempotency_key = $2 AND delivery_id = $3
            "#,
        )
        .bind(tenant_id)
        .bind(idempotency_key)
        .bind(delivery_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to release idempotency key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        Ok(())
    }
}
