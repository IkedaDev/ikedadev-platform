use crate::domain::models::IdempotencyRecord;
use crate::domain::repositories::IdempotencyRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct IdempotencyRow {
    id: Uuid,
    tenant_id: Uuid,
    idempotency_key: String,
    request_hash: String,
    response_status: i16,
    response_body: serde_json::Value,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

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
    async fn find(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<IdempotencyRecord>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, IdempotencyRow>(
            r#"
            SELECT id, tenant_id, idempotency_key, request_hash, response_status,
                   response_body, created_at, expires_at
            FROM idempotency_keys
            WHERE idempotency_key = $1 AND expires_at > NOW()
            LIMIT 1
            "#,
        )
        .bind(idempotency_key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch idempotency key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.map(|r| IdempotencyRecord {
            id: r.id,
            tenant_id: r.tenant_id,
            idempotency_key: r.idempotency_key,
            request_hash: r.request_hash,
            response_status: r.response_status,
            response_body: r.response_body,
            created_at: r.created_at,
            expires_at: r.expires_at,
        }))
    }

    async fn save(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        request_hash: &str,
        response_status: i16,
        response_body: &serde_json::Value,
        expires_at: DateTime<Utc>,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            r#"
            INSERT INTO idempotency_keys (
                tenant_id, idempotency_key, request_hash, response_status, response_body, expires_at
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
            "#,
        )
        .bind(tenant_id)
        .bind(idempotency_key)
        .bind(request_hash)
        .bind(response_status)
        .bind(response_body)
        .bind(expires_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to save idempotency key: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(())
    }
}
