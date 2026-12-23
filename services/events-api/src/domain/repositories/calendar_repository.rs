use crate::domain::models::{Calendar, CalendarSettings, PublicCalendarInfo};
use async_trait::async_trait;
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Port defining persistence operations for `Calendar` entities and per-tenant calendar settings.
#[async_trait]
pub trait CalendarRepository: Send + Sync {
    /// Persists a new calendar (atomically unsetting any previous web-default for the same owner).
    async fn create(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError>;

    /// Finds a calendar by its unique identifier within the tenant.
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Calendar>, AppError>;

    /// Resolves an active, opt-in public calendar (`is_public = true`) without prior tenant context.
    /// Returns `None` if the calendar does not exist, is soft-deleted, or is not public.
    async fn find_public_by_id(&self, id: Uuid) -> Result<Option<PublicCalendarInfo>, AppError>;

    /// Lists all active calendars belonging to the tenant.
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError>;

    /// Lists active public web-default calendars belonging to the tenant
    /// (`is_public = true AND is_web_default = true AND deleted_at IS NULL`),
    /// ordered by `display_order ASC, created_at ASC`.
    async fn find_public_web_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError>;

    /// Updates calendar details (atomically unsetting any previous web-default for the effective owner).
    async fn update(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError>;

    /// Soft-deletes a calendar by ID.
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;

    /// Returns per-tenant calendar settings, defaulting to `{ whatsapp_mode: GENERAL }` when no row exists.
    async fn get_settings(&self, tenant_id: Uuid) -> Result<CalendarSettings, AppError>;

    /// Upserts per-tenant calendar settings inside an RLS-scoped transaction.
    async fn upsert_settings(
        &self,
        tenant_id: Uuid,
        settings: &CalendarSettings,
    ) -> Result<CalendarSettings, AppError>;
}
