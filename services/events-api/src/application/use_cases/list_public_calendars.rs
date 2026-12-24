use crate::domain::models::{Calendar, PublicCalendarsResponse, PublicWebCalendar};
use crate::domain::repositories::CalendarRepository;
use ikeda_core::error::AppError;
use std::sync::Arc;
use uuid::Uuid;

/// Use case: lists active public web-default calendars plus `whatsapp_mode` for a tenant (zero PII).
pub struct ListPublicCalendarsUseCase {
    calendar_repo: Arc<dyn CalendarRepository>,
}

impl ListPublicCalendarsUseCase {
    /// Constructs a new `ListPublicCalendarsUseCase`.
    pub fn new(calendar_repo: Arc<dyn CalendarRepository>) -> Self {
        Self { calendar_repo }
    }

    /// Returns `(calendars_for_etag, PublicCalendarsResponse)` ordered by `display_order ASC, created_at ASC`.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
    ) -> Result<(Vec<Calendar>, PublicCalendarsResponse), AppError> {
        let settings = self.calendar_repo.get_settings(tenant_id).await?;
        let calendars = self
            .calendar_repo
            .find_public_web_by_tenant(tenant_id)
            .await?;
        let public_dtos = calendars.iter().map(PublicWebCalendar::from).collect();
        Ok((
            calendars,
            PublicCalendarsResponse {
                whatsapp_mode: settings.whatsapp_mode,
                calendars: public_dtos,
            },
        ))
    }
}
