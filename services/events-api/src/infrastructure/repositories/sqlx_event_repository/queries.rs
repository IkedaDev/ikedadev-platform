use super::rows::{
    fetch_exceptions_batch_tx, map_exception_write_err, resolve_event_field, EventExceptionRow,
    EventRow,
};
use super::SqlxEventRepository;
use crate::domain::models::{Event, EventException, EventStatus, TimeRange};
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::criteria::sqlx_builder::{append_filter_group, append_order_by};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

impl SqlxEventRepository {
    pub(super) async fn create_event(
        &self,
        tenant_id: Uuid,
        event: &Event,
    ) -> Result<Event, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Idempotency check: if external_resource_id is set and already exists for this tenant/calendar, return it
        if let Some(ext_id) = &event.external_resource_id {
            let existing = sqlx::query_as::<_, EventRow>(
                r#"
                SELECT id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                       timezone, rrule, status, external_resource_id, metadata,
                       created_at, updated_at, deleted_at
                FROM events
                WHERE tenant_id = $1 AND calendar_id = $2 AND external_resource_id = $3 AND deleted_at IS NULL
                "#,
            )
            .bind(tenant_id)
            .bind(event.calendar_id)
            .bind(ext_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Idempotency lookup failed: {e}")))?;

            if let Some(row) = existing {
                tx.commit().await.map_err(|e| {
                    AppError::DatabaseError(format!("Transaction commit failed: {e}"))
                })?;
                return row.into_event();
            }
        }

        let status_str = match event.status {
            EventStatus::Confirmed => "CONFIRMED",
            EventStatus::Tentative => "TENTATIVE",
            EventStatus::Cancelled => "CANCELLED",
        };

        let row = sqlx::query_as::<_, EventRow>(
            r#"
            INSERT INTO events (
                id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                timezone, rrule, status, external_resource_id, metadata,
                created_at, updated_at, deleted_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                      timezone, rrule, status, external_resource_id, metadata,
                      created_at, updated_at, deleted_at
            "#,
        )
        .bind(event.id)
        .bind(tenant_id)
        .bind(event.calendar_id)
        .bind(&event.title)
        .bind(&event.description)
        .bind(event.time_range.starts_at)
        .bind(event.time_range.ends_at)
        .bind(&event.timezone)
        .bind(&event.rrule)
        .bind(status_str)
        .bind(&event.external_resource_id)
        .bind(&event.metadata)
        .bind(event.created_at)
        .bind(event.updated_at)
        .bind(event.deleted_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to insert event: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit event transaction: {e}"))
        })?;

        row.into_event()
    }

    pub(super) async fn find_event_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<Event>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, EventRow>(
            r#"
            SELECT id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                   timezone, rrule, status, external_resource_id, metadata,
                   created_at, updated_at, deleted_at
            FROM events
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find event: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        match row {
            Some(r) => Ok(Some(r.into_event()?)),
            None => Ok(None),
        }
    }

    pub(super) async fn find_events_in_range(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        range: &TimeRange,
    ) -> Result<Vec<Event>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Fetches non-recurring events that overlap, or recurring events where starts_at <= range.ends_at
        let rows = sqlx::query_as::<_, EventRow>(
            r#"
            SELECT id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                   timezone, rrule, status, external_resource_id, metadata,
                   created_at, updated_at, deleted_at
            FROM events
            WHERE tenant_id = $1
              AND calendar_id = $2
              AND deleted_at IS NULL
              AND (
                  (rrule IS NULL AND starts_at < $4 AND ends_at > $3)
                  OR (rrule IS NOT NULL AND starts_at <= $4)
              )
            ORDER BY starts_at ASC
            "#,
        )
        .bind(tenant_id)
        .bind(calendar_id)
        .bind(range.starts_at)
        .bind(range.ends_at)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find events in range: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let mut events = Vec::with_capacity(rows.len());
        for row in rows {
            events.push(row.into_event()?);
        }

        Ok(events)
    }

    pub(super) async fn find_events_by_criteria(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        criteria: &Criteria,
    ) -> Result<Vec<Event>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, calendar_id, title, description, starts_at, ends_at, \
             timezone, rrule, status, external_resource_id, metadata, \
             created_at, updated_at, deleted_at \
             FROM events WHERE tenant_id = ",
        );
        qb.push_bind(tenant_id);
        qb.push(" AND calendar_id = ");
        qb.push_bind(calendar_id);
        qb.push(" AND deleted_at IS NULL");

        if let Some(ref filter) = criteria.filter {
            qb.push(" AND ");
            append_filter_group(&mut qb, filter, &resolve_event_field)?;
        }

        append_order_by(
            &mut qb,
            criteria.order_by.as_deref().unwrap_or(&[]),
            "starts_at ASC",
            &resolve_event_field,
        )?;

        let pagination = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pagination.sql_limit()).unwrap_or(100);
        let offset = i64::try_from(pagination.offset()).unwrap_or(0);
        qb.push(" LIMIT ");
        qb.push_bind(limit);
        qb.push(" OFFSET ");
        qb.push_bind(offset);

        let rows: Vec<EventRow> = qb
            .build_query_as()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to search events: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let mut events = Vec::with_capacity(rows.len());
        for row in rows {
            events.push(row.into_event()?);
        }

        Ok(events)
    }

    pub(super) async fn find_event_exceptions_batch(
        &self,
        tenant_id: Uuid,
        event_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, Vec<EventException>>, AppError> {
        if event_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let map = fetch_exceptions_batch_tx(&mut tx, tenant_id, event_ids).await?;
        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;
        Ok(map)
    }

    pub(super) async fn find_event_exceptions(
        &self,
        tenant_id: Uuid,
        event_id: Uuid,
    ) -> Result<Vec<EventException>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, EventExceptionRow>(
            r#"
            SELECT id, tenant_id, event_id, original_starts_at, is_cancelled,
                   rescheduled_starts_at, rescheduled_ends_at, created_at
            FROM event_exceptions
            WHERE tenant_id = $1 AND event_id = $2
            ORDER BY original_starts_at ASC
            "#,
        )
        .bind(tenant_id)
        .bind(event_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list event exceptions: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        let mut exceptions = Vec::with_capacity(rows.len());
        for row in rows {
            exceptions.push(row.into_exception()?);
        }

        Ok(exceptions)
    }

    pub(super) async fn add_event_exception(
        &self,
        tenant_id: Uuid,
        exception: &EventException,
    ) -> Result<EventException, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let (rescheduled_s, rescheduled_e) = match exception.rescheduled_time_range {
            Some(range) => (Some(range.starts_at), Some(range.ends_at)),
            None => (None, None),
        };

        let row = sqlx::query_as::<_, EventExceptionRow>(
            r#"
            INSERT INTO event_exceptions (
                id, tenant_id, event_id, original_starts_at, is_cancelled,
                rescheduled_starts_at, rescheduled_ends_at, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id, tenant_id, event_id, original_starts_at, is_cancelled,
                      rescheduled_starts_at, rescheduled_ends_at, created_at
            "#,
        )
        .bind(exception.id)
        .bind(tenant_id)
        .bind(exception.event_id)
        .bind(exception.original_starts_at)
        .bind(exception.is_cancelled)
        .bind(rescheduled_s)
        .bind(rescheduled_e)
        .bind(exception.created_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_exception_write_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.into_exception()
    }

    pub(super) async fn update_event(
        &self,
        tenant_id: Uuid,
        event: &Event,
    ) -> Result<Event, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let status_str = match event.status {
            EventStatus::Confirmed => "CONFIRMED",
            EventStatus::Tentative => "TENTATIVE",
            EventStatus::Cancelled => "CANCELLED",
        };

        let row = sqlx::query_as::<_, EventRow>(
            r#"
            UPDATE events
            SET title = $1, description = $2, starts_at = $3, ends_at = $4,
                timezone = $5, rrule = $6, status = $7, metadata = $8, updated_at = NOW()
            WHERE id = $9 AND tenant_id = $10 AND deleted_at IS NULL
            RETURNING id, tenant_id, calendar_id, title, description, starts_at, ends_at,
                      timezone, rrule, status, external_resource_id, metadata,
                      created_at, updated_at, deleted_at
            "#,
        )
        .bind(&event.title)
        .bind(&event.description)
        .bind(event.time_range.starts_at)
        .bind(event.time_range.ends_at)
        .bind(&event.timezone)
        .bind(&event.rrule)
        .bind(status_str)
        .bind(&event.metadata)
        .bind(event.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update event: {e}")))?
        .ok_or_else(|| AppError::NotFound(format!("Event with ID '{}' not found", event.id)))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        row.into_event()
    }

    pub(super) async fn soft_delete_event(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            UPDATE events
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to soft delete event: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }
}
