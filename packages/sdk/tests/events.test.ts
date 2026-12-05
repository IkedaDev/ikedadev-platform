import { describe, expect, it, vi } from 'vitest';
import {
  createIkedaClient,
  IkedaApiError,
  IkedaValidationError,
  type PublicCalendarSchedule,
} from '../src/index.js';

const CALENDAR_ID = 'e980cd04-26d5-4e45-9ded-711eb7e5e7fe';

const SAMPLE_SCHEDULE: PublicCalendarSchedule = {
  timezone: 'America/Santiago',
  working_hours: {
    mon: [{ start: '09:00', end: '18:00' }],
  },
  busy_blocks: [
    { starts_at: '2026-12-07T14:00:00Z', ends_at: '2026-12-07T15:00:00Z' },
  ],
  available_slots: [
    { starts_at: '2026-12-07T12:00:00Z', ends_at: '2026-12-07T12:30:00Z' },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('EventsModule.getPublicCalendarSchedule', () => {
  it('works with auth: { type: "none" } in monolith mode and returns zero-PII schedule', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        success: true,
        data: SAMPLE_SCHEDULE,
        timestamp: '2026-12-05T16:00:00Z',
      }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'none' },
      fetch: fetchMock,
      retry: false,
    });

    const schedule = await client.events.getPublicCalendarSchedule(CALENDAR_ID, {
      from: '2026-12-07',
      to: '2026-12-13',
      slotDurationMinutes: 45,
    });

    expect(schedule).toEqual(SAMPLE_SCHEDULE);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://api.example.com/events/v1/public/calendars/${CALENDAR_ID}/schedule?from=2026-12-07&to=2026-12-13&slot_duration_minutes=45`,
    );
    const headers = init?.headers as Headers;
    expect(headers.has('X-Api-Key')).toBe(false);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('omits private credentials (skipAuth) even when client uses apiKey in microservices mode', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        success: true,
        data: SAMPLE_SCHEDULE,
        timestamp: '2026-12-05T16:00:00Z',
      }),
    );

    const client = createIkedaClient({
      routing: {
        mode: 'microservices',
        urls: { events: 'https://events-api.example.com' },
      },
      auth: { type: 'apiKey', apiKey: 'ik_live_secret_do_not_send' },
      fetch: fetchMock,
      retry: false,
    });

    await client.events.getPublicCalendarSchedule(CALENDAR_ID, {
      from: '2026-12-07',
      to: '2026-12-07',
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://events-api.example.com/v1/public/calendars/${CALENDAR_ID}/schedule?from=2026-12-07&to=2026-12-07`,
    );
    const headers = init?.headers as Headers;
    expect(headers.has('X-Api-Key')).toBe(false);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('validates UUID, date format, inverted range, and slotDurationMinutes before network call', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'none' },
      fetch: fetchMock,
      retry: false,
    });

    await expect(
      client.events.getPublicCalendarSchedule('not-a-uuid', {
        from: '2026-12-07',
        to: '2026-12-08',
      }),
    ).rejects.toThrow(IkedaValidationError);

    await expect(
      client.events.getPublicCalendarSchedule(CALENDAR_ID, {
        from: '07-12-2026',
        to: '2026-12-08',
      }),
    ).rejects.toThrow(IkedaValidationError);

    await expect(
      client.events.getPublicCalendarSchedule(CALENDAR_ID, {
        from: '2026-12-10',
        to: '2026-12-07',
      }),
    ).rejects.toThrow(IkedaValidationError);

    await expect(
      client.events.getPublicCalendarSchedule(CALENDAR_ID, {
        from: '2026-12-07',
        to: '2026-12-08',
        slotDurationMinutes: 2,
      }),
    ).rejects.toThrow(IkedaValidationError);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps 404 (private/missing calendar) and 422 (range > 31 days) to IkedaApiError', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, message: 'Calendar not found', data: null, timestamp: '2026-12-05T16:00:00Z' },
          404,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            message: 'Invalid public schedule query parameters',
            data: [{ field: 'to', message: 'Date range cannot exceed 31 days', code: 'range_too_large' }],
            timestamp: '2026-12-05T16:00:00Z',
          },
          422,
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'none' },
      fetch: fetchMock,
      retry: false,
    });

    await expect(
      client.events.getPublicCalendarSchedule(CALENDAR_ID, {
        from: '2026-12-07',
        to: '2026-12-07',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      client.events.getPublicCalendarSchedule(CALENDAR_ID, {
        from: '2026-12-01',
        to: '2027-01-15',
      }),
    ).rejects.toBeInstanceOf(IkedaApiError);
  });
});
