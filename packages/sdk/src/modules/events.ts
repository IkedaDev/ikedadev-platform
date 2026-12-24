import { IkedaValidationError } from '../errors.js';
import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';
import type { ConditionalResult, RequestOptions } from '../types/core.js';
import type {
  Calendar,
  CalendarEvent,
  CalendarSettings,
  CreateCalendarEventPayload,
  GetPublicCalendarScheduleParams,
  PublicCalendarSchedule,
  PublicCalendarsResponse,
} from '../types/events.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE_REGEX.test(trimmed)) {
    throw new IkedaValidationError(
      `Invalid date format for '${fieldName}'; expected YYYY-MM-DD`,
      { field: fieldName, code: 'INVALID_DATE' },
    );
  }
  return trimmed;
}

export class EventsModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Fetches the zero-PII public schedule for an opt-in public calendar
   * (`GET /v1/public/calendars/{id}/schedule`).
   *
   * Never transmits private credentials (`skipAuth: true`) and works with
   * `auth: { type: 'none' }` as well as authenticated server clients.
   */
  public async getPublicCalendarSchedule(
    calendarId: string,
    params: GetPublicCalendarScheduleParams,
    options?: RequestOptions,
  ): Promise<PublicCalendarSchedule> {
    const validId = assertUuid(calendarId, 'calendarId');
    const from = assertIsoDate(params.from, 'from');
    const to = assertIsoDate(params.to, 'to');

    if (from > to) {
      throw new IkedaValidationError("'from' must be on or before 'to'", {
        field: 'from',
        code: 'INVALID_RANGE',
      });
    }

    if (params.slotDurationMinutes !== undefined) {
      if (
        !Number.isInteger(params.slotDurationMinutes) ||
        params.slotDurationMinutes < 5 ||
        params.slotDurationMinutes > 480
      ) {
        throw new IkedaValidationError(
          'slotDurationMinutes must be an integer between 5 and 480',
          { field: 'slotDurationMinutes', code: 'OUT_OF_RANGE' },
        );
      }
    }

    const result = await this.http.requestData<PublicCalendarSchedule>({
      service: 'events',
      method: 'GET',
      path: `/v1/public/calendars/${encodePathSegment(validId, 'calendarId')}/schedule`,
      query: {
        from,
        to,
        slot_duration_minutes: params.slotDurationMinutes,
      },
      options,
      skipAuth: true,
    });

    return result.data;
  }

  /**
   * Lists active public web-default calendars plus `whatsapp_mode` for the authenticated tenant
   * (`GET /v1/public/calendars`), ordered by `display_order ASC, created_at ASC`.
   *
   * Returns zero-PII `{ whatsapp_mode, calendars }` (never exposes `owner_user_id`).
   * Supports conditional caching via `options.ifNoneMatch` (`ETag` / `304 Not Modified`).
   */
  public async listPublicCalendars(
    options?: RequestOptions,
  ): Promise<ConditionalResult<PublicCalendarsResponse>> {
    return this.http.requestConditional<PublicCalendarsResponse>({
      service: 'events',
      method: 'GET',
      path: '/v1/public/calendars',
      options,
    });
  }

  /**
   * Retrieves per-tenant calendar settings (`GET /v1/calendar-settings`).
   */
  public async getCalendarSettings(options?: RequestOptions): Promise<CalendarSettings> {
    const result = await this.http.requestData<CalendarSettings>({
      service: 'events',
      method: 'GET',
      path: '/v1/calendar-settings',
      options,
    });
    return result.data;
  }

  /**
   * Updates per-tenant calendar settings (`PATCH /v1/calendar-settings`, admin only).
   */
  public async updateCalendarSettings(
    payload: CalendarSettings,
    options?: RequestOptions,
  ): Promise<CalendarSettings> {
    const result = await this.http.requestData<CalendarSettings>({
      service: 'events',
      method: 'PATCH',
      path: '/v1/calendar-settings',
      body: payload,
      options,
    });
    return result.data;
  }

  /**
   * Lists calendars for the active tenant (`GET /v1/calendars`).
   */
  public async listCalendars(options?: RequestOptions): Promise<Calendar[]> {
    const result = await this.http.requestData<Calendar[]>({
      service: 'events',
      method: 'GET',
      path: '/v1/calendars',
      options,
    });
    return result.data;
  }

  /**
   * Creates an event/time block on a calendar (`POST /v1/events`).
   * Pass `options.idempotencyKey` to propagate `Idempotency-Key`.
   */
  public async createEvent(
    payload: CreateCalendarEventPayload,
    options?: RequestOptions,
  ): Promise<CalendarEvent> {
    assertUuid(payload.calendar_id, 'calendar_id');
    const result = await this.http.requestData<CalendarEvent>({
      service: 'events',
      method: 'POST',
      path: '/v1/events',
      body: payload,
      options,
    });
    return result.data;
  }
}
