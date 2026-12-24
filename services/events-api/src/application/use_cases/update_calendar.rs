use crate::domain::models::{
    validate_and_normalize_contact_phone, validate_and_normalize_public_label, Calendar,
};
use crate::domain::repositories::CalendarRepository;
use crate::domain::services::validate_working_hours;
use ikeda_core::error::AppError;
use serde::{Deserialize, Deserializer, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

/// Request command for updating an existing calendar.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateCalendarCommand {
    /// Optional updated calendar display name.
    pub name: Option<String>,
    /// Optional updated primary timezone identifier (e.g. "America/Santiago").
    pub timezone: Option<String>,
    /// Optional updated flag indicating whether concurrent overlapping bookings are permitted.
    pub allow_overlaps: Option<bool>,
    /// Optional updated flag indicating whether opt-in public availability is enabled.
    pub is_public: Option<bool>,
    /// Optional updated collaborator user ID (`null` unassigns the collaborator).
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<Uuid>, nullable = true)]
    pub owner_user_id: Option<Option<Uuid>>,
    /// Optional updated flag indicating whether this calendar is the default web calendar for its owner.
    pub is_web_default: Option<bool>,
    /// Optional updated public-facing label (`null` or empty clears it).
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>, nullable = true)]
    pub public_label: Option<Option<String>>,
    /// Optional updated WhatsApp/contact phone (`null` or empty clears it).
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>, nullable = true)]
    pub contact_phone: Option<Option<String>>,
    /// Optional updated ascending display order on the public website.
    pub display_order: Option<i32>,
    /// Optional updated weekly operating hours specification.
    pub working_hours: Option<serde_json::Value>,
}

/// Application use case: updates an existing calendar's configuration.
pub struct UpdateCalendarUseCase {
    calendar_repo: Arc<dyn CalendarRepository>,
}

impl UpdateCalendarUseCase {
    /// Constructs a new `UpdateCalendarUseCase`.
    pub fn new(calendar_repo: Arc<dyn CalendarRepository>) -> Self {
        Self { calendar_repo }
    }

    /// Executes the calendar update, validating timezone, phone, and constraints.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        cmd: UpdateCalendarCommand,
    ) -> Result<Calendar, AppError> {
        let mut calendar = self
            .calendar_repo
            .find_by_id(tenant_id, calendar_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Calendar '{calendar_id}' not found")))?;

        if let Some(name) = cmd.name {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Calendar name cannot be empty".to_string(),
                ));
            }
            calendar.name = trimmed.to_string();
        }

        if let Some(tz_str) = cmd.timezone {
            let trimmed = tz_str.trim();
            trimmed.parse::<chrono_tz::Tz>().map_err(|_| {
                AppError::BadRequest(format!("Invalid IANA timezone identifier: '{trimmed}'"))
            })?;
            calendar.timezone = trimmed.to_string();
        }

        if let Some(allow_overlaps) = cmd.allow_overlaps {
            calendar.allow_overlaps = allow_overlaps;
        }

        if let Some(is_public) = cmd.is_public {
            calendar.is_public = is_public;
        }

        if let Some(owner_user_id) = cmd.owner_user_id {
            calendar.owner_user_id = owner_user_id;
        }

        if let Some(is_web_default) = cmd.is_web_default {
            calendar.is_web_default = is_web_default;
        }

        if let Some(public_label_opt) = cmd.public_label {
            calendar.public_label = match public_label_opt {
                Some(raw) => validate_and_normalize_public_label(&raw)?,
                None => None,
            };
        }

        if let Some(contact_phone_opt) = cmd.contact_phone {
            calendar.contact_phone = match contact_phone_opt {
                Some(raw) => validate_and_normalize_contact_phone(&raw)?,
                None => None,
            };
        }

        if let Some(display_order) = cmd.display_order {
            calendar.display_order = display_order;
        }

        if let Some(working_hours) = cmd.working_hours {
            validate_working_hours(&working_hours)?;
            calendar.working_hours = if working_hours.is_null() {
                None
            } else {
                Some(working_hours)
            };
        }

        self.calendar_repo.update(tenant_id, &calendar).await
    }
}
