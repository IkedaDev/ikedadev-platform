use crate::domain::models::{CalendarSettings, CalendarWhatsappMode};
use crate::domain::repositories::CalendarRepository;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Request payload for `PATCH /v1/calendar-settings`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateCalendarSettingsCommand {
    /// WhatsApp routing strategy for public web bookings (`GENERAL` or `PER_CALENDAR`).
    pub whatsapp_mode: CalendarWhatsappMode,
}

/// Use case: reads per-tenant calendar settings (defaulting to `GENERAL`).
pub struct GetCalendarSettingsUseCase {
    calendar_repo: Arc<dyn CalendarRepository>,
}

impl GetCalendarSettingsUseCase {
    /// Constructs a new `GetCalendarSettingsUseCase`.
    pub fn new(calendar_repo: Arc<dyn CalendarRepository>) -> Self {
        Self { calendar_repo }
    }

    /// Reads the tenant's calendar settings under RLS.
    pub async fn execute(&self, tenant_id: Uuid) -> Result<CalendarSettings, AppError> {
        self.calendar_repo.get_settings(tenant_id).await
    }
}

/// Use case: updates per-tenant calendar settings.
pub struct UpdateCalendarSettingsUseCase {
    calendar_repo: Arc<dyn CalendarRepository>,
}

impl UpdateCalendarSettingsUseCase {
    /// Constructs a new `UpdateCalendarSettingsUseCase`.
    pub fn new(calendar_repo: Arc<dyn CalendarRepository>) -> Self {
        Self { calendar_repo }
    }

    /// Persists the tenant's calendar settings under RLS.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: UpdateCalendarSettingsCommand,
    ) -> Result<CalendarSettings, AppError> {
        let settings = CalendarSettings {
            whatsapp_mode: cmd.whatsapp_mode,
        };
        self.calendar_repo
            .upsert_settings(tenant_id, &settings)
            .await
    }
}
