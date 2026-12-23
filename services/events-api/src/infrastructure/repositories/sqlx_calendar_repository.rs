use crate::domain::models::{Calendar, CalendarSettings, CalendarWhatsappMode, PublicCalendarInfo};
use crate::domain::repositories::CalendarRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct CalendarRow {
    id: Uuid,
    tenant_id: Uuid,
    name: String,
    timezone: String,
    allow_overlaps: bool,
    is_public: bool,
    owner_user_id: Option<Uuid>,
    is_web_default: bool,
    public_label: Option<String>,
    contact_phone: Option<String>,
    display_order: i32,
    working_hours: Option<serde_json::Value>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
struct PublicCalendarRow {
    id: Uuid,
    tenant_id: Uuid,
    timezone: String,
    working_hours: Option<serde_json::Value>,
}

impl From<CalendarRow> for Calendar {
    fn from(row: CalendarRow) -> Self {
        Self {
            id: row.id,
            tenant_id: row.tenant_id,
            name: row.name,
            timezone: row.timezone,
            allow_overlaps: row.allow_overlaps,
            is_public: row.is_public,
            owner_user_id: row.owner_user_id,
            is_web_default: row.is_web_default,
            public_label: row.public_label,
            contact_phone: row.contact_phone,
            display_order: row.display_order,
            working_hours: row.working_hours,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        }
    }
}

impl From<PublicCalendarRow> for PublicCalendarInfo {
    fn from(row: PublicCalendarRow) -> Self {
        Self {
            id: row.id,
            tenant_id: row.tenant_id,
            timezone: row.timezone,
            working_hours: row.working_hours,
        }
    }
}

/// PostgreSQL implementation of `CalendarRepository` using SQLx and RLS.
pub struct SqlxCalendarRepository {
    pool: PgPool,
}

impl SqlxCalendarRepository {
    /// Constructs a repository backed by a PostgreSQL connection pool.
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl CalendarRepository for SqlxCalendarRepository {
    async fn create(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Atomic swap: if this calendar is marked as web default for an owner,
        // unset any existing web-default calendar for the same (tenant_id, owner_user_id).
        if calendar.is_web_default {
            if let Some(owner_id) = calendar.owner_user_id {
                sqlx::query(
                    r#"
                    UPDATE calendars
                    SET is_web_default = false, updated_at = NOW()
                    WHERE tenant_id = $1
                      AND owner_user_id = $2
                      AND is_web_default = true
                      AND deleted_at IS NULL
                    "#,
                )
                .bind(tenant_id)
                .bind(owner_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to clear previous web-default calendar: {e}"
                    ))
                })?;
            }
        }

        let row = sqlx::query_as::<_, CalendarRow>(
            r#"
            INSERT INTO calendars (
                id, tenant_id, name, timezone, allow_overlaps, is_public,
                owner_user_id, is_web_default, public_label, contact_phone, display_order,
                working_hours, created_at, updated_at, deleted_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING id, tenant_id, name, timezone, allow_overlaps, is_public,
                      owner_user_id, is_web_default, public_label, contact_phone, display_order,
                      working_hours, created_at, updated_at, deleted_at
            "#,
        )
        .bind(calendar.id)
        .bind(tenant_id)
        .bind(&calendar.name)
        .bind(&calendar.timezone)
        .bind(calendar.allow_overlaps)
        .bind(calendar.is_public)
        .bind(calendar.owner_user_id)
        .bind(calendar.is_web_default)
        .bind(&calendar.public_label)
        .bind(&calendar.contact_phone)
        .bind(calendar.display_order)
        .bind(&calendar.working_hours)
        .bind(calendar.created_at)
        .bind(calendar.updated_at)
        .bind(calendar.deleted_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to insert calendar: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit calendar transaction: {e}"))
        })?;

        Ok(row.into())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Calendar>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, CalendarRow>(
            r#"
            SELECT id, tenant_id, name, timezone, allow_overlaps, is_public,
                   owner_user_id, is_web_default, public_label, contact_phone, display_order,
                   working_hours, created_at, updated_at, deleted_at
            FROM calendars
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find calendar: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn find_public_by_id(&self, id: Uuid) -> Result<Option<PublicCalendarInfo>, AppError> {
        let row = sqlx::query_as::<_, PublicCalendarRow>(
            r#"
            SELECT id, tenant_id, timezone, working_hours
            FROM resolve_public_calendar($1)
            "#,
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to resolve public calendar: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, CalendarRow>(
            r#"
            SELECT id, tenant_id, name, timezone, allow_overlaps, is_public,
                   owner_user_id, is_web_default, public_label, contact_phone, display_order,
                   working_hours, created_at, updated_at, deleted_at
            FROM calendars
            WHERE tenant_id = $1 AND deleted_at IS NULL
            ORDER BY display_order ASC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list calendars: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn find_public_web_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let rows = sqlx::query_as::<_, CalendarRow>(
            r#"
            SELECT id, tenant_id, name, timezone, allow_overlaps, is_public,
                   owner_user_id, is_web_default, public_label, contact_phone, display_order,
                   working_hours, created_at, updated_at, deleted_at
            FROM calendars
            WHERE tenant_id = $1
              AND is_public = true
              AND is_web_default = true
              AND deleted_at IS NULL
            ORDER BY display_order ASC, created_at ASC
            "#,
        )
        .bind(tenant_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list public calendars: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(rows.into_iter().map(Into::into).collect())
    }

    async fn update(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Lock target calendar row inside the same RLS transaction before performing atomic swap
        let existing_exists: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT id
            FROM calendars
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(calendar.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock calendar for update: {e}")))?;

        if existing_exists.is_none() {
            return Err(AppError::NotFound(format!(
                "Calendar with ID '{}' not found",
                calendar.id
            )));
        }

        // Atomic swap using effective (owner_user_id, is_web_default) before applying UPDATE,
        // preventing 23505 unique constraint collisions on uq_calendars_owner_web_default.
        if calendar.is_web_default {
            if let Some(effective_owner_id) = calendar.owner_user_id {
                sqlx::query(
                    r#"
                    UPDATE calendars
                    SET is_web_default = false, updated_at = NOW()
                    WHERE tenant_id = $1
                      AND owner_user_id = $2
                      AND is_web_default = true
                      AND deleted_at IS NULL
                      AND id <> $3
                    "#,
                )
                .bind(tenant_id)
                .bind(effective_owner_id)
                .bind(calendar.id)
                .execute(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to clear previous web-default calendar: {e}"
                    ))
                })?;
            }
        }

        let row = sqlx::query_as::<_, CalendarRow>(
            r#"
            UPDATE calendars
            SET name = $1,
                timezone = $2,
                allow_overlaps = $3,
                is_public = $4,
                owner_user_id = $5,
                is_web_default = $6,
                public_label = $7,
                contact_phone = $8,
                display_order = $9,
                working_hours = $10,
                updated_at = NOW()
            WHERE id = $11 AND tenant_id = $12 AND deleted_at IS NULL
            RETURNING id, tenant_id, name, timezone, allow_overlaps, is_public,
                      owner_user_id, is_web_default, public_label, contact_phone, display_order,
                      working_hours, created_at, updated_at, deleted_at
            "#,
        )
        .bind(&calendar.name)
        .bind(&calendar.timezone)
        .bind(calendar.allow_overlaps)
        .bind(calendar.is_public)
        .bind(calendar.owner_user_id)
        .bind(calendar.is_web_default)
        .bind(&calendar.public_label)
        .bind(&calendar.contact_phone)
        .bind(calendar.display_order)
        .bind(&calendar.working_hours)
        .bind(calendar.id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update calendar: {e}")))?
        .ok_or_else(|| {
            AppError::NotFound(format!("Calendar with ID '{}' not found", calendar.id))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(row.into())
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            UPDATE calendars
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete calendar: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }

    async fn get_settings(&self, tenant_id: Uuid) -> Result<CalendarSettings, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let raw_mode: Option<String> = sqlx::query_scalar(
            r#"
            SELECT whatsapp_mode
            FROM calendar_settings
            WHERE tenant_id = $1
            "#,
        )
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to read calendar settings: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Transaction commit failed: {e}")))?;

        Ok(CalendarSettings {
            whatsapp_mode: raw_mode
                .as_deref()
                .map(CalendarWhatsappMode::from_db_str)
                .unwrap_or_default(),
        })
    }

    async fn upsert_settings(
        &self,
        tenant_id: Uuid,
        settings: &CalendarSettings,
    ) -> Result<CalendarSettings, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let saved_mode: String = sqlx::query_scalar(
            r#"
            INSERT INTO calendar_settings (tenant_id, whatsapp_mode)
            VALUES ($1, $2)
            ON CONFLICT (tenant_id)
            DO UPDATE SET whatsapp_mode = EXCLUDED.whatsapp_mode, updated_at = NOW()
            RETURNING whatsapp_mode
            "#,
        )
        .bind(tenant_id)
        .bind(settings.whatsapp_mode.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to upsert calendar settings: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit calendar settings tx: {e}"))
        })?;

        Ok(CalendarSettings {
            whatsapp_mode: CalendarWhatsappMode::from_db_str(&saved_mode),
        })
    }
}
