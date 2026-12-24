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

export type CalendarWhatsappMode = 'GENERAL' | 'PER_CALENDAR';

/**
 * Per-tenant calendar settings returned by `GET/PATCH /v1/calendar-settings`.
 */
export interface CalendarSettings {
  whatsapp_mode: CalendarWhatsappMode;
}

/**
 * Zero-PII public web-default calendar returned inside `GET /v1/public/calendars`.
 * Never includes `owner_user_id`, emails, or internal user metadata.
 */
export interface PublicWebCalendar {
  id: string;
  name: string;
  public_label: string | null;
  timezone: string;
  slot_interval_minutes: number;
  contact_phone: string | null;
  display_order: number;
}

/**
 * Zero-PII response payload for `GET /v1/public/calendars`.
 */
export interface PublicCalendarsResponse {
  whatsapp_mode: CalendarWhatsappMode;
  calendars: PublicWebCalendar[];
}

export interface Calendar {
  id: string;
  tenant_id: string;
  name: string;
  timezone: string;
  allow_overlaps: boolean;
  is_public: boolean;
  owner_user_id: string | null;
  is_web_default: boolean;
  public_label: string | null;
  contact_phone: string | null;
  display_order: number;
  working_hours: WorkingHoursMap | Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export type CalendarEventStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

export interface CreateCalendarEventPayload {
  calendar_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  description?: string | null;
  timezone?: string;
  rrule?: string | null;
  status?: CalendarEventStatus;
  external_resource_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface CalendarEvent {
  id: string;
  tenant_id: string;
  calendar_id: string;
  title: string;
  description: string | null;
  time_range: PublicTimeBlock;
  timezone: string;
  rrule: string | null;
  status: CalendarEventStatus;
  external_resource_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
