use super::time_range::TimeRange;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Availability query result detailing free and busy time intervals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AvailabilityResult {
    /// Target calendar ID.
    pub calendar_id: Uuid,
    /// The searched time window.
    pub query_range: TimeRange,
    /// Unoccupied, bookable time slots.
    pub available_slots: Vec<TimeRange>,
    /// Intervals occupied by existing events.
    pub busy_slots: Vec<TimeRange>,
}

impl AvailabilityResult {
    /// Creates a new availability result.
    pub fn new(
        calendar_id: Uuid,
        query_range: TimeRange,
        available_slots: Vec<TimeRange>,
        busy_slots: Vec<TimeRange>,
    ) -> Self {
        Self {
            calendar_id,
            query_range,
            available_slots,
            busy_slots,
        }
    }
}

/// Zero-PII public schedule payload for opt-in public calendars (`is_public = true`).
/// Exposes strictly timezone, working hours, busy blocks, and available slots.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PublicCalendarSchedule {
    /// Primary IANA timezone of the calendar (e.g. "America/Santiago").
    pub timezone: String,
    /// Configured weekly working hours (if any).
    pub working_hours: Option<serde_json::Value>,
    /// Merged busy intervals in UTC (no titles, descriptions, attendees, or metadata).
    pub busy_blocks: Vec<TimeRange>,
    /// Free bookable slots in UTC computed for the requested `slot_duration_minutes` (default 30).
    pub available_slots: Vec<TimeRange>,
}
