use crate::domain::models::{Event, EventException, EventStatus, TimeRange};
use chrono::{DateTime, Utc};
use ikeda_core::criteria::sqlx_builder::{resolve_metadata_field, ColumnKind, ResolvedField};
use ikeda_core::error::AppError;
use sqlx::{FromRow, Postgres, Transaction};
use std::collections::HashMap;
use uuid::Uuid;
pub(super) fn resolve_event_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "calendar_id" => Ok(ResolvedField::new("calendar_id", ColumnKind::Uuid)),
        "title" => Ok(ResolvedField::new("title", ColumnKind::Text)),
        "description" => Ok(ResolvedField::new("description", ColumnKind::Text)),
        "starts_at" => Ok(ResolvedField::new("starts_at", ColumnKind::Timestamp)),
        "ends_at" => Ok(ResolvedField::new("ends_at", ColumnKind::Timestamp)),
        "timezone" => Ok(ResolvedField::new("timezone", ColumnKind::Text)),
        "status" => Ok(ResolvedField::new("status", ColumnKind::Text)),
        "external_resource_id" => Ok(ResolvedField::new("external_resource_id", ColumnKind::Text)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported event search/sort field: '{other}'"
            )))
        }
    }
}

pub(super) async fn lock_calendar_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    calendar_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))")
        .bind(tenant_id)
        .bind(calendar_id)
        .execute(&mut **tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to acquire calendar lock: {e}")))?;
    Ok(())
}

pub(super) async fn fetch_in_range_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    calendar_id: Uuid,
    range: &TimeRange,
) -> Result<Vec<Event>, AppError> {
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
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to find events in range: {e}")))?;

    let mut events = Vec::with_capacity(rows.len());
    for row in rows {
        events.push(row.into_event()?);
    }
    Ok(events)
}

pub(super) async fn fetch_exceptions_batch_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    event_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<EventException>>, AppError> {
    if event_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows = sqlx::query_as::<_, EventExceptionRow>(
        r#"
        SELECT id, tenant_id, event_id, original_starts_at, is_cancelled,
               rescheduled_starts_at, rescheduled_ends_at, created_at
        FROM event_exceptions
        WHERE tenant_id = $1 AND event_id = ANY($2)
        ORDER BY original_starts_at ASC
        "#,
    )
    .bind(tenant_id)
    .bind(event_ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to batch-load event exceptions: {e}")))?;

    let mut map: HashMap<Uuid, Vec<EventException>> = HashMap::new();
    for row in rows {
        let ex = row.into_exception()?;
        map.entry(ex.event_id).or_default().push(ex);
    }
    Ok(map)
}

pub(super) fn map_exception_write_err(err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "An exception for this occurrence already exists".to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("Failed to insert exception: {err}"))
}

#[derive(Debug, FromRow)]
pub(super) struct EventRow {
    id: Uuid,
    tenant_id: Uuid,
    calendar_id: Uuid,
    title: String,
    description: Option<String>,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    timezone: String,
    rrule: Option<String>,
    status: String,
    external_resource_id: Option<String>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl EventRow {
    pub(super) fn into_event(self) -> Result<Event, AppError> {
        let time_range = TimeRange::new(self.starts_at, self.ends_at)?;
        let status = match self.status.as_str() {
            "CONFIRMED" => EventStatus::Confirmed,
            "TENTATIVE" => EventStatus::Tentative,
            "CANCELLED" => EventStatus::Cancelled,
            _ => EventStatus::Confirmed,
        };

        Ok(Event {
            id: self.id,
            tenant_id: self.tenant_id,
            calendar_id: self.calendar_id,
            title: self.title,
            description: self.description,
            time_range,
            timezone: self.timezone,
            rrule: self.rrule,
            status,
            external_resource_id: self.external_resource_id,
            metadata: self.metadata,
            created_at: self.created_at,
            updated_at: self.updated_at,
            deleted_at: self.deleted_at,
        })
    }
}

#[derive(Debug, FromRow)]
pub(super) struct EventExceptionRow {
    id: Uuid,
    tenant_id: Uuid,
    event_id: Uuid,
    original_starts_at: DateTime<Utc>,
    is_cancelled: bool,
    rescheduled_starts_at: Option<DateTime<Utc>>,
    rescheduled_ends_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

impl EventExceptionRow {
    pub(super) fn into_exception(self) -> Result<EventException, AppError> {
        let rescheduled_time_range = match (self.rescheduled_starts_at, self.rescheduled_ends_at) {
            (Some(s), Some(e)) => Some(TimeRange::new(s, e)?),
            _ => None,
        };

        Ok(EventException {
            id: self.id,
            tenant_id: self.tenant_id,
            event_id: self.event_id,
            original_starts_at: self.original_starts_at,
            is_cancelled: self.is_cancelled,
            rescheduled_time_range,
            created_at: self.created_at,
        })
    }
}
