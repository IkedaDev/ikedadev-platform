use crate::domain::models::{EventStatus, PublicCalendarSchedule, TimeRange};
use crate::domain::repositories::{CalendarRepository, EventRepository};
use crate::domain::services::{
    calculate_free_slots, expand_recurrence, merge_busy_intervals, non_working_intervals_for_range,
};
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use std::sync::Arc;
use uuid::Uuid;

/// Maximum inclusive date span allowed on the public schedule endpoint (31 days).
pub const MAX_PUBLIC_SCHEDULE_DAYS: i64 = 31;

/// Default slot duration in minutes for public availability computation.
pub const DEFAULT_PUBLIC_SLOT_MINUTES: i64 = 30;

/// Minimum allowed slot duration in minutes.
pub const MIN_PUBLIC_SLOT_MINUTES: i64 = 5;

/// Maximum allowed slot duration in minutes.
pub const MAX_PUBLIC_SLOT_MINUTES: i64 = 480;

/// Input parameters for querying an opt-in public calendar's schedule.
#[derive(Debug, Clone)]
pub struct PublicCalendarScheduleQuery {
    /// Target calendar UUID.
    pub calendar_id: Uuid,
    /// Inclusive start date in `YYYY-MM-DD` format (calendar local timezone).
    pub from: String,
    /// Inclusive end date in `YYYY-MM-DD` format (calendar local timezone).
    pub to: String,
    /// Optional slot duration in minutes (`5..=480`, defaults to `30`).
    pub slot_duration_minutes: Option<i64>,
}

/// Resolves a local `NaiveDateTime` in `tz` to UTC without panicking on DST gaps/ambiguities.
fn local_to_utc(tz: Tz, naive: NaiveDateTime) -> DateTime<Utc> {
    match tz.from_local_datetime(&naive) {
        chrono::LocalResult::Single(dt) => dt.with_timezone(&Utc),
        chrono::LocalResult::Ambiguous(earliest, _) => earliest.with_timezone(&Utc),
        chrono::LocalResult::None => {
            // DST spring-forward gap: step forward 1 hour to the next valid local instant
            let shifted = naive + Duration::hours(1);
            match tz.from_local_datetime(&shifted) {
                chrono::LocalResult::Single(dt) => dt.with_timezone(&Utc),
                chrono::LocalResult::Ambiguous(earliest, _) => earliest.with_timezone(&Utc),
                chrono::LocalResult::None => Utc.from_utc_datetime(&naive),
            }
        }
    }
}

/// Use case for computing a zero-PII public schedule for an opt-in public calendar.
pub struct GetPublicCalendarScheduleUseCase {
    calendar_repo: Arc<dyn CalendarRepository>,
    event_repo: Arc<dyn EventRepository>,
}

impl GetPublicCalendarScheduleUseCase {
    /// Injects required repositories.
    pub fn new(
        calendar_repo: Arc<dyn CalendarRepository>,
        event_repo: Arc<dyn EventRepository>,
    ) -> Self {
        Self {
            calendar_repo,
            event_repo,
        }
    }

    /// Validates dates/limits, verifies the calendar is active and `is_public = true`
    /// (returning `404` otherwise), and returns a zero-PII schedule.
    pub async fn execute(
        &self,
        query: PublicCalendarScheduleQuery,
    ) -> Result<PublicCalendarSchedule, AppError> {
        let mut errors = Vec::new();

        let from_date = match NaiveDate::parse_from_str(query.from.trim(), "%Y-%m-%d") {
            Ok(d) => Some(d),
            Err(_) => {
                errors.push(
                    ValidationErrorDetail::new("from", "from must be a valid YYYY-MM-DD date")
                        .with_code("invalid_date"),
                );
                None
            }
        };

        let to_date = match NaiveDate::parse_from_str(query.to.trim(), "%Y-%m-%d") {
            Ok(d) => Some(d),
            Err(_) => {
                errors.push(
                    ValidationErrorDetail::new("to", "to must be a valid YYYY-MM-DD date")
                        .with_code("invalid_date"),
                );
                None
            }
        };

        let slot_duration_minutes = query
            .slot_duration_minutes
            .unwrap_or(DEFAULT_PUBLIC_SLOT_MINUTES);
        if !(MIN_PUBLIC_SLOT_MINUTES..=MAX_PUBLIC_SLOT_MINUTES).contains(&slot_duration_minutes) {
            errors.push(
                ValidationErrorDetail::new(
                    "slot_duration_minutes",
                    format!(
                        "slot_duration_minutes must be between {MIN_PUBLIC_SLOT_MINUTES} and {MAX_PUBLIC_SLOT_MINUTES}"
                    ),
                )
                .with_code("out_of_range"),
            );
        }

        if let (Some(from_d), Some(to_d)) = (from_date, to_date) {
            if from_d > to_d {
                errors.push(
                    ValidationErrorDetail::new("from", "from must be on or before to")
                        .with_code("invalid_range"),
                );
            } else {
                let inclusive_days = (to_d - from_d).num_days() + 1;
                if inclusive_days > MAX_PUBLIC_SCHEDULE_DAYS {
                    errors.push(
                        ValidationErrorDetail::new(
                            "to",
                            format!("Date range cannot exceed {MAX_PUBLIC_SCHEDULE_DAYS} days"),
                        )
                        .with_code("range_too_large"),
                    );
                }
            }
        }

        if !errors.is_empty() {
            return Err(AppError::UnprocessableEntity {
                message: "Invalid public schedule query parameters".to_string(),
                errors,
            });
        }

        // Safe: both were validated above before returning early.
        let (Some(from_d), Some(to_d)) = (from_date, to_date) else {
            return Err(AppError::UnprocessableEntity {
                message: "Invalid public schedule query parameters".to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "from",
                    "from and to are required",
                )],
            });
        };

        // Always return 404 when calendar does not exist, is soft-deleted, or is_public = false
        // so private calendar UUIDs can never be enumerated.
        let public_cal = self
            .calendar_repo
            .find_public_by_id(query.calendar_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Calendar not found".to_string()))?;

        let tz: Tz = public_cal.timezone.parse::<Tz>().unwrap_or(chrono_tz::UTC);
        let next_day = to_d
            .succ_opt()
            .ok_or_else(|| AppError::UnprocessableEntity {
                message: "Invalid public schedule query parameters".to_string(),
                errors: vec![ValidationErrorDetail::new("to", "to date is out of range")
                    .with_code("invalid_date")],
            })?;

        let start_utc = local_to_utc(tz, from_d.and_time(NaiveTime::MIN));
        let end_utc = local_to_utc(tz, next_day.and_time(NaiveTime::MIN));
        let range = TimeRange::new(start_utc, end_utc)?;

        // Subsequent queries run inside standard tenant-scoped RLS transactions (`ikeda_app`).
        let events = self
            .event_repo
            .find_in_range(public_cal.tenant_id, public_cal.id, &range)
            .await?;

        let recurring_ids: Vec<Uuid> = events
            .iter()
            .filter(|e| e.is_recurring())
            .map(|e| e.id)
            .collect();
        let exceptions_map = self
            .event_repo
            .find_exceptions_batch(public_cal.tenant_id, &recurring_ids)
            .await?;

        let mut busy_intervals = Vec::new();
        for event in &events {
            let exceptions = exceptions_map
                .get(&event.id)
                .map(Vec::as_slice)
                .unwrap_or(&[]);

            let instances = expand_recurrence(event, &range, exceptions)?;
            for inst in instances {
                if inst.status != EventStatus::Cancelled {
                    busy_intervals.push(inst.time_range);
                }
            }
        }

        let merged_busy = merge_busy_intervals(&busy_intervals);
        let non_working = non_working_intervals_for_range(
            public_cal.working_hours.as_ref(),
            &public_cal.timezone,
            &range,
        )?;

        let mut unavailable = Vec::with_capacity(merged_busy.len() + non_working.len());
        unavailable.extend_from_slice(&merged_busy);
        unavailable.extend_from_slice(&non_working);

        let available_slots = calculate_free_slots(
            &range,
            &unavailable,
            Duration::minutes(slot_duration_minutes),
        )?;

        Ok(PublicCalendarSchedule {
            timezone: public_cal.timezone,
            working_hours: public_cal.working_hours,
            busy_blocks: merged_busy,
            available_slots,
        })
    }
}
