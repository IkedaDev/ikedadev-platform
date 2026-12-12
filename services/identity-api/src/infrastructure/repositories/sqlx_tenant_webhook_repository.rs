use crate::domain::models::TenantWebhook;
use crate::domain::repositories::{
    CreateTenantWebhookData, TenantWebhookRepository, UpdateTenantWebhookData,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use ikeda_core::webhooks::WebhookTriggerMode;
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use uuid::Uuid;

async fn begin_tenant_tx<'a>(
    pool: &'a PgPool,
    tenant_id: Uuid,
) -> Result<Transaction<'a, Postgres>, AppError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to begin transaction: {e}")))?;

    sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
        .bind(tenant_id.to_string())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to set app.current_tenant for RLS: {e}"))
        })?;

    Ok(tx)
}

#[derive(Debug, FromRow)]
struct TenantWebhookRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    target_url: String,
    events: Vec<String>,
    is_active: bool,
    trigger_mode: String,
    cooldown_seconds: i32,
    pending_since: Option<DateTime<Utc>>,
    pending_changes_count: i32,
    last_triggered_at: Option<DateTime<Utc>>,
    last_status_code: Option<i16>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl From<TenantWebhookRow> for TenantWebhook {
    fn from(r: TenantWebhookRow) -> Self {
        let trigger_mode = WebhookTriggerMode::try_from(r.trigger_mode.as_str())
            .unwrap_or(WebhookTriggerMode::Debounced);
        let has_pending_changes = r.pending_since.is_some();
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            name: r.name,
            target_url: r.target_url,
            events: r.events,
            is_active: r.is_active,
            trigger_mode,
            cooldown_seconds: r.cooldown_seconds,
            has_pending_changes,
            pending_changes_count: r.pending_changes_count,
            pending_since: r.pending_since,
            last_triggered_at: r.last_triggered_at,
            last_status_code: r.last_status_code,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct ClaimedTenantWebhookRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    target_url: String,
    events: Vec<String>,
    is_active: bool,
    trigger_mode: String,
    cooldown_seconds: i32,
    pending_since: Option<DateTime<Utc>>,
    pending_changes_count: i32,
    last_triggered_at: Option<DateTime<Utc>>,
    last_status_code: Option<i16>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
    flushed_changes: i32,
}

impl ClaimedTenantWebhookRow {
    fn into_pair(self) -> (TenantWebhook, i32) {
        let flushed = self.flushed_changes;
        let row = TenantWebhookRow {
            id: self.id,
            tenant_id: self.tenant_id,
            name: self.name,
            target_url: self.target_url,
            events: self.events,
            is_active: self.is_active,
            trigger_mode: self.trigger_mode,
            cooldown_seconds: self.cooldown_seconds,
            pending_since: self.pending_since,
            pending_changes_count: self.pending_changes_count,
            last_triggered_at: self.last_triggered_at,
            last_status_code: self.last_status_code,
            created_at: self.created_at,
            updated_at: self.updated_at,
            deleted_at: self.deleted_at,
        };
        (row.into(), flushed)
    }
}

/// PostgreSQL + RLS implementation of [`TenantWebhookRepository`].
pub struct SqlxTenantWebhookRepository {
    pool: PgPool,
}

impl SqlxTenantWebhookRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl TenantWebhookRepository for SqlxTenantWebhookRepository {
    async fn create(&self, data: CreateTenantWebhookData) -> Result<TenantWebhook, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;

        let row = sqlx::query_as::<_, TenantWebhookRow>(
            r#"
            INSERT INTO tenant_webhooks (
                tenant_id, name, target_url, events, is_active, trigger_mode, cooldown_seconds
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING
                id, tenant_id, name, target_url, events, is_active,
                trigger_mode, cooldown_seconds, pending_since, pending_changes_count,
                last_triggered_at, last_status_code, created_at, updated_at, deleted_at
            "#,
        )
        .bind(data.tenant_id)
        .bind(&data.name)
        .bind(&data.target_url)
        .bind(&data.events)
        .bind(data.is_active)
        .bind(data.trigger_mode.as_str())
        .bind(data.cooldown_seconds)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to create tenant webhook: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.into())
    }

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<TenantWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, TenantWebhookRow>(
            r#"
            SELECT
                id, tenant_id, name, target_url, events, is_active,
                trigger_mode, cooldown_seconds, pending_since, pending_changes_count,
                last_triggered_at, last_status_code, created_at, updated_at, deleted_at
            FROM tenant_webhooks
            WHERE tenant_id = $1 AND deleted_at IS NULL
            ORDER BY created_at DESC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list tenant webhooks: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<TenantWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, TenantWebhookRow>(
            r#"
            SELECT
                id, tenant_id, name, target_url, events, is_active,
                trigger_mode, cooldown_seconds, pending_since, pending_changes_count,
                last_triggered_at, last_status_code, created_at, updated_at, deleted_at
            FROM tenant_webhooks
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch tenant webhook: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateTenantWebhookData,
    ) -> Result<TenantWebhook, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, TenantWebhookRow>(
            r#"
            UPDATE tenant_webhooks
            SET
                name = COALESCE($1, name),
                target_url = COALESCE($2, target_url),
                events = COALESCE($3, events),
                is_active = COALESCE($4, is_active),
                trigger_mode = COALESCE($5, trigger_mode),
                cooldown_seconds = COALESCE($6, cooldown_seconds),
                updated_at = NOW()
            WHERE id = $7 AND tenant_id = $8 AND deleted_at IS NULL
            RETURNING
                id, tenant_id, name, target_url, events, is_active,
                trigger_mode, cooldown_seconds, pending_since, pending_changes_count,
                last_triggered_at, last_status_code, created_at, updated_at, deleted_at
            "#,
        )
        .bind(&data.name)
        .bind(&data.target_url)
        .bind(&data.events)
        .bind(data.is_active)
        .bind(data.trigger_mode.map(|m| m.as_str()))
        .bind(data.cooldown_seconds)
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update tenant webhook: {e}")))?
        .ok_or_else(|| AppError::NotFound(format!("Tenant webhook '{id}' not found")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.into())
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let res = sqlx::query(
            r#"
            UPDATE tenant_webhooks
            SET deleted_at = NOW(), is_active = false, updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete tenant webhook: {e}")))?;

        if res.rows_affected() == 0 {
            return Err(AppError::NotFound(format!(
                "Tenant webhook '{id}' not found"
            )));
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(())
    }

    async fn find_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<TenantWebhook>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, TenantWebhookRow>(
            r#"
            SELECT
                id, tenant_id, name, target_url, events, is_active,
                trigger_mode, cooldown_seconds, pending_since, pending_changes_count,
                last_triggered_at, last_status_code, created_at, updated_at, deleted_at
            FROM tenant_webhooks
            WHERE tenant_id = $1
              AND deleted_at IS NULL
              AND is_active = true
              AND $2 = ANY(events)
            "#,
        )
        .bind(tenant_id)
        .bind(event)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to query active tenant webhooks: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn mark_pending(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, (bool, i32)>(
            r#"
            WITH prev AS (
                SELECT (
                    pending_since IS NULL
                    OR pending_since < NOW() - make_interval(secs => GREATEST(cooldown_seconds * 2, cooldown_seconds + 120))
                ) AS should_schedule
                FROM tenant_webhooks
                WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND is_active = true
                FOR UPDATE
            )
            UPDATE tenant_webhooks w
            SET
                pending_since = CASE WHEN prev.should_schedule THEN NOW() ELSE w.pending_since END,
                pending_changes_count = w.pending_changes_count + 1,
                updated_at = NOW()
            FROM prev
            WHERE w.id = $1 AND w.tenant_id = $2 AND w.deleted_at IS NULL AND w.is_active = true
            RETURNING prev.should_schedule, w.cooldown_seconds
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to mark tenant webhook pending: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row)
    }

    async fn claim_pending_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(TenantWebhook, i32)>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, ClaimedTenantWebhookRow>(
            r#"
            WITH prev AS (
                SELECT id, pending_changes_count
                FROM tenant_webhooks
                WHERE id = $1
                  AND tenant_id = $2
                  AND deleted_at IS NULL
                  AND is_active = true
                  AND pending_since IS NOT NULL
                FOR UPDATE
            )
            UPDATE tenant_webhooks w
            SET
                pending_since = NULL,
                pending_changes_count = 0,
                updated_at = NOW()
            FROM prev
            WHERE w.id = prev.id
            RETURNING
                w.id, w.tenant_id, w.name, w.target_url, w.events, w.is_active,
                w.trigger_mode, w.cooldown_seconds, w.pending_since, w.pending_changes_count,
                w.last_triggered_at, w.last_status_code, w.created_at, w.updated_at, w.deleted_at,
                prev.pending_changes_count AS flushed_changes
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to claim pending tenant webhook: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(row.map(ClaimedTenantWebhookRow::into_pair))
    }

    async fn claim_all_pending(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<(TenantWebhook, i32)>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, ClaimedTenantWebhookRow>(
            r#"
            WITH prev AS (
                SELECT id, pending_changes_count
                FROM tenant_webhooks
                WHERE tenant_id = $1
                  AND deleted_at IS NULL
                  AND is_active = true
                  AND pending_since IS NOT NULL
                FOR UPDATE
            )
            UPDATE tenant_webhooks w
            SET
                pending_since = NULL,
                pending_changes_count = 0,
                updated_at = NOW()
            FROM prev
            WHERE w.id = prev.id
            RETURNING
                w.id, w.tenant_id, w.name, w.target_url, w.events, w.is_active,
                w.trigger_mode, w.cooldown_seconds, w.pending_since, w.pending_changes_count,
                w.last_triggered_at, w.last_status_code, w.created_at, w.updated_at, w.deleted_at,
                prev.pending_changes_count AS flushed_changes
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to claim pending tenant webhooks: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(rows
            .into_iter()
            .map(ClaimedTenantWebhookRow::into_pair)
            .collect())
    }

    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        sqlx::query(
            r#"
            UPDATE tenant_webhooks
            SET last_triggered_at = NOW(), last_status_code = $1, updated_at = NOW()
            WHERE id = $2 AND tenant_id = $3
            "#,
        )
        .bind(status_code)
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to record tenant webhook delivery: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(())
    }
}
