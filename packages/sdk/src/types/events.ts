/**
 * UTC time interval returned by public calendar schedule endpoints (zero PII).
 */
export interface PublicTimeBlock {
  starts_at: string;
  ends_at: string;
}

/**
 * Single daily operating interval (`HH:MM` 24h format).
 */
export interface WorkingHoursInterval {
  start: string;
  end: string;
}

/**
 * Weekly operating hours map keyed by 3-letter weekday abbreviations.
 */
export interface WorkingHoursMap {
  mon?: WorkingHoursInterval[];
  tue?: WorkingHoursInterval[];
  wed?: WorkingHoursInterval[];
  thu?: WorkingHoursInterval[];
  fri?: WorkingHoursInterval[];
  sat?: WorkingHoursInterval[];
  sun?: WorkingHoursInterval[];
}

/**
 * Zero-PII public schedule payload from `GET /v1/public/calendars/{id}/schedule`.
 */
export interface PublicCalendarSchedule {
  timezone: string;
  working_hours: WorkingHoursMap | Record<string, unknown> | null;
  busy_blocks: PublicTimeBlock[];
  available_slots: PublicTimeBlock[];
}

/**
 * Query parameters for `client.events.getPublicCalendarSchedule(...)`.
 */
export interface GetPublicCalendarScheduleParams {
  /** Inclusive start date in `YYYY-MM-DD` format (calendar local timezone). */
  from: string;
  /** Inclusive end date in `YYYY-MM-DD` format (calendar local timezone; max 31 days). */
  to: string;
  /** Optional slot duration in minutes (`5..=480`, server default `30`). */
  slotDurationMinutes?: number;
}
