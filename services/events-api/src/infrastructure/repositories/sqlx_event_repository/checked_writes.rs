use super::rows::{
    fetch_exceptions_batch_tx, fetch_in_range_tx, lock_calendar_tx, map_exception_write_err,
    EventExceptionRow, EventRow,
};
use super::SqlxEventRepository;
use crate::domain::models::{Event, EventException, EventStatus};
use crate::domain::repositories::{bounding_time_range, candidate_overlap_windows};
use crate::domain::services::{detect_overlaps, expand_recurrence};
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::error::AppError;
use uuid::Uuid;

impl SqlxEventRepository {
    pub(super) async fn create_event_checked(
        &self,
        tenant_id: Uuid,
        event: &Event,
        allow_overlaps: bool,
    ) -> Result<Event, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if !allow_overlaps || event.external_resource_id.is_some() {
            lock_calendar_tx(&mut tx, tenant_id, event.calendar_id).await?;
        }

        // 1. Idempotency check BEFORE overlap detection so retries never false-conflict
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
                let existing_event = row.into_event()?;
                if existing_event.time_range.starts_at != event.time_range.starts_at
                    || existing_event.time_range.ends_at != event.time_range.ends_at
                    || existing_event.rrule != event.rrule
                    || existing_event.title != event.title
                {
                    return Err(AppError::Conflict(
                        "Idempotency key or external_resource_id already used with a different event payload"
                            .to_string(),
                    ));
                }
                tx.commit().await.map_err(|e| {
                    AppError::DatabaseError(format!("Transaction commit failed: {e}"))
                })?;
                return Ok(existing_event);
            }
        }

        // 2. Overlap validation under calendar advisory lock
        if !allow_overlaps {
            let candidate_windows = candidate_overlap_windows(event)?;
            let query_span = bounding_time_range(&candidate_windows, event.time_range)?;
            let existing_events =
                fetch_in_range_tx(&mut tx, tenant_id, event.calendar_id, &query_span).await?;

            let recurring_ids: Vec<Uuid> = existing_events
                .iter()
                .filter(|e| e.is_recurring())
                .map(|e| e.id)
                .collect();
            let exceptions_map =
                fetch_exceptions_batch_tx(&mut tx, tenant_id, &recurring_ids).await?;

            let mut all_instances = Vec::new();
            for existing in &existing_events {
                let exceptions = exceptions_map
                    .get(&existing.id)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let instances = expand_recurrence(existing, &query_span, exceptions)?;
                all_instances.extend(instances);
            }

            for window in &candidate_windows {
                if detect_overlaps(&all_instances, window) {
                    return Err(AppError::Conflict(
                        "Event time window conflicts with an existing reservation on this calendar"
                            .to_string(),
                    ));
                }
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

    pub(super) async fn update_event_checked(
        &self,
        tenant_id: Uuid,
        event: &Event,
        allow_overlaps: bool,
    ) -> Result<Event, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if !allow_overlaps {
            lock_calendar_tx(&mut tx, tenant_id, event.calendar_id).await?;

            let candidate_windows = candidate_overlap_windows(event)?;
            let query_span = bounding_time_range(&candidate_windows, event.time_range)?;
            let existing_events =
                fetch_in_range_tx(&mut tx, tenant_id, event.calendar_id, &query_span).await?;

            let recurring_ids: Vec<Uuid> = existing_events
                .iter()
                .filter(|e| e.id != event.id && e.is_recurring())
                .map(|e| e.id)
                .collect();
            let exceptions_map =
                fetch_exceptions_batch_tx(&mut tx, tenant_id, &recurring_ids).await?;

            let mut all_instances = Vec::new();
            for existing in &existing_events {
                if existing.id == event.id {
                    continue;
                }
                let exceptions = exceptions_map
                    .get(&existing.id)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let instances = expand_recurrence(existing, &query_span, exceptions)?;
                all_instances.extend(instances);
            }

            for window in &candidate_windows {
                if detect_overlaps(&all_instances, window) {
                    return Err(AppError::Conflict(
                        "Event overlaps with an existing reservation on this calendar".to_string(),
                    ));
                }
            }
        }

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

    pub(super) async fn add_event_exception_checked(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        exception: &EventException,
        allow_overlaps: bool,
    ) -> Result<EventException, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        if !allow_overlaps && !exception.is_cancelled {
            if let Some(rescheduled) = exception.rescheduled_time_range {
                lock_calendar_tx(&mut tx, tenant_id, calendar_id).await?;

                let existing_events =
                    fetch_in_range_tx(&mut tx, tenant_id, calendar_id, &rescheduled).await?;
                let recurring_ids: Vec<Uuid> = existing_events
                    .iter()
                    .filter(|e| e.is_recurring())
                    .map(|e| e.id)
                    .collect();
                let exceptions_map =
                    fetch_exceptions_batch_tx(&mut tx, tenant_id, &recurring_ids).await?;

                let mut all_instances = Vec::new();
                for existing in &existing_events {
                    let mut exceptions = exceptions_map
                        .get(&existing.id)
                        .cloned()
                        .unwrap_or_default();
                    if existing.id == exception.event_id {
                        exceptions.push(EventException::cancel(
                            tenant_id,
                            exception.event_id,
                            exception.original_starts_at,
                        ));
                    }
                    let instances = expand_recurrence(existing, &rescheduled, &exceptions)?;
                    all_instances.extend(instances);
                }

                if detect_overlaps(&all_instances, &rescheduled) {
                    return Err(AppError::Conflict(
                        "Rescheduled occurrence overlaps with an existing reservation on this calendar"
                            .to_string(),
                    ));
                }
            }
        }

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
}
