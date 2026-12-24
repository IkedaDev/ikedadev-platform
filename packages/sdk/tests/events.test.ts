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

describe('EventsModule.listPublicCalendars & CalendarSettings', () => {
  it('fetches zero-PII { whatsapp_mode, calendars } with ETag and handles 304 Not Modified', async () => {
    const samplePayload = {
      whatsapp_mode: 'PER_CALENDAR' as const,
      calendars: [
        {
          id: CALENDAR_ID,
          name: 'Box Camila',
          public_label: 'Camila · Masoterapia',
          timezone: 'America/Santiago',
          slot_interval_minutes: 30,
          contact_phone: '+56 9 1234 5678',
          display_order: 1,
        },
      ],
    };

    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: samplePayload,
            timestamp: '2026-12-24T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              ETag: '"abc123def456"',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: {
            ETag: '"abc123def456"',
          },
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_public_read_key' },
      fetch: fetchMock,
      retry: false,
    });

    const first = await client.events.listPublicCalendars();
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe('"abc123def456"');
    if (!first.notModified) {
      expect(first.data).toEqual(samplePayload);
      expect(first.data.whatsapp_mode).toBe('PER_CALENDAR');
      expect('owner_user_id' in first.data.calendars[0]!).toBe(false);
    }

    const second = await client.events.listPublicCalendars({
      ifNoneMatch: '"abc123def456"',
    });
    expect(second.notModified).toBe(true);
    expect(second.etag).toBe('"abc123def456"');

    const [url1, init1] = fetchMock.mock.calls[0]!;
    expect(url1).toBe('https://api.example.com/events/v1/public/calendars');
    expect((init1?.headers as Headers).get('X-Api-Key')).toBe('ik_live_public_read_key');

    const [, init2] = fetchMock.mock.calls[1]!;
    expect((init2?.headers as Headers).get('If-None-Match')).toBe('"abc123def456"');
  });

  it('reads and updates calendar settings via GET/PATCH /v1/calendar-settings', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { whatsapp_mode: 'GENERAL' },
          timestamp: '2026-12-24T12:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { whatsapp_mode: 'PER_CALENDAR' },
          timestamp: '2026-12-24T12:00:00Z',
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'bearer', token: 'admin-jwt' },
      fetch: fetchMock,
      retry: false,
    });

    const current = await client.events.getCalendarSettings();
    expect(current.whatsapp_mode).toBe('GENERAL');

    const updated = await client.events.updateCalendarSettings({
      whatsapp_mode: 'PER_CALENDAR',
    });
    expect(updated.whatsapp_mode).toBe('PER_CALENDAR');

    const [url1, init1] = fetchMock.mock.calls[0]!;
    expect(url1).toBe('https://api.example.com/events/v1/calendar-settings');
    expect(init1?.method).toBe('GET');

    const [url2, init2] = fetchMock.mock.calls[1]!;
    expect(url2).toBe('https://api.example.com/events/v1/calendar-settings');
    expect(init2?.method).toBe('PATCH');
    expect(init2?.body).toBe(JSON.stringify({ whatsapp_mode: 'PER_CALENDAR' }));
  });
});
