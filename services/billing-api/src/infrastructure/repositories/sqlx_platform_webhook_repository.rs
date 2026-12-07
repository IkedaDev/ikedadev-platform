use crate::domain::models::PlatformBillingWebhook;
use crate::domain::repositories::PlatformBillingWebhookRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct PlatformWebhookRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    target_url: String,
    signing_secret: Option<String>,
    events: Vec<String>,
    is_active: bool,
    last_triggered_at: Option<DateTime<Utc>>,
    last_status_code: Option<i16>,
    last_error: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl From<PlatformWebhookRow> for PlatformBillingWebhook {
    fn from(row: PlatformWebhookRow) -> Self {
        Self {
            id: row.id,
            tenant_id: row.tenant_id,
            name: row.name,
            target_url: row.target_url,
            signing_secret: row.signing_secret,
            events: row.events,
            is_active: row.is_active,
            last_triggered_at: row.last_triggered_at,
            last_status_code: row.last_status_code,
            last_error: row.last_error,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        }
    }
}

pub struct SqlxPlatformBillingWebhookRepository {
    pool: PgPool,
}

impl SqlxPlatformBillingWebhookRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const SELECT_COLS: &str = "id, tenant_id, name, target_url, signing_secret, events, is_active, last_triggered_at, last_status_code, last_error, created_at, updated_at, deleted_at";

#[async_trait]
impl PlatformBillingWebhookRepository for SqlxPlatformBillingWebhookRepository {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PlatformBillingWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, PlatformWebhookRow>(&format!(
            "SELECT {SELECT_COLS}
             FROM platform_billing_webhooks
             WHERE deleted_at IS NULL
             ORDER BY created_at DESC"
        ))
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to list platform billing webhooks: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn list_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<PlatformBillingWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, PlatformWebhookRow>(&format!(
            "SELECT {SELECT_COLS}
             FROM platform_billing_webhooks
             WHERE deleted_at IS NULL
               AND is_active = true
               AND $1 = ANY(events)
             ORDER BY created_at ASC"
        ))
        .bind(event)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to list active platform billing webhooks for event: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PlatformBillingWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformWebhookRow>(&format!(
            "SELECT {SELECT_COLS}
             FROM platform_billing_webhooks
             WHERE id = $1 AND deleted_at IS NULL"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch platform billing webhook: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn create(
        &self,
        tenant_id: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformWebhookRow>(&format!(
            "INSERT INTO platform_billing_webhooks (
                id, tenant_id, name, target_url, signing_secret, events, is_active, created_at, updated_at
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             RETURNING {SELECT_COLS}"
        ))
        .bind(hook.id)
        .bind(tenant_id)
        .bind(&hook.name)
        .bind(&hook.target_url)
        .bind(&hook.signing_secret)
        .bind(&hook.events)
        .bind(hook.is_active)
        .bind(hook.created_at)
        .bind(hook.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to create platform billing webhook: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.into())
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformWebhookRow>(&format!(
            "UPDATE platform_billing_webhooks
             SET name = $2,
                 target_url = $3,
                 signing_secret = $4,
                 events = $5,
                 is_active = $6,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {SELECT_COLS}"
        ))
        .bind(hook.id)
        .bind(&hook.name)
        .bind(&hook.target_url)
        .bind(&hook.signing_secret)
        .bind(&hook.events)
        .bind(hook.is_active)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to update platform billing webhook: {e}"))
        })?
        .ok_or_else(|| AppError::NotFound("Platform billing webhook not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.into())
    }

    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
        error: Option<&str>,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            "UPDATE platform_billing_webhooks
             SET last_triggered_at = NOW(),
                 last_status_code = $2,
                 last_error = $3,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(status_code)
        .bind(error)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to record platform billing webhook delivery: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(())
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE platform_billing_webhooks
             SET deleted_at = NOW(), is_active = false, updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to delete platform billing webhook: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
