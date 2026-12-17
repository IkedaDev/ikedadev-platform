import { describe, expect, it, vi } from 'vitest';
import { CriteriaBuilder, createIkedaClient } from '../src/index.js';

describe('CRM, Bookings, Media & Events write helpers', () => {
  it('supports CRM client search/create, event creation, booking with Idempotency-Key, and media listing', async () => {
    const calendarId = '550e8400-e29b-41d4-a716-446655440050';
    const clientId = '550e8400-e29b-41d4-a716-446655440051';
    const eventId = '550e8400-e29b-41d4-a716-446655440052';
    const itemId = '550e8400-e29b-41d4-a716-446655440053';
    const bookingId = '550e8400-e29b-41d4-a716-446655440054';

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [],
            pagination: {
              page: 1,
              limit: 1,
              total_items: 0,
              total_pages: 0,
              has_next_page: false,
              has_prev_page: false,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              id: clientId,
              tenant_id: '550e8400-e29b-41d4-a716-446655440001',
              full_name: 'Camila Rojas',
              email: 'camila@example.com',
              phone: '+56912345678',
              tax_id: null,
              address: null,
              notes: null,
              external_user_id: null,
              is_active: true,
              tags: [],
              metadata: {},
              created_at: '2026-12-17T12:00:00Z',
              updated_at: '2026-12-17T12:00:00Z',
              deleted_at: null,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              id: eventId,
              tenant_id: '550e8400-e29b-41d4-a716-446655440001',
              calendar_id: calendarId,
              title: 'Masaje Descontracturante — Camila Rojas',
              description: null,
              time_range: {
                starts_at: '2026-12-18T14:00:00Z',
                ends_at: '2026-12-18T15:00:00Z',
              },
              timezone: 'America/Santiago',
              rrule: null,
              status: 'CONFIRMED',
              external_resource_id: null,
              metadata: {},
              created_at: '2026-12-17T12:00:00Z',
              updated_at: '2026-12-17T12:00:00Z',
              deleted_at: null,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              id: bookingId,
              tenant_id: '550e8400-e29b-41d4-a716-446655440001',
              booking_code: 'BK-20261218-12345678',
              client_id: clientId,
              calendar_id: calendarId,
              event_id: eventId,
              starts_at: '2026-12-18T14:00:00Z',
              ends_at: '2026-12-18T15:00:00Z',
              timezone: 'America/Santiago',
              status: 'SCHEDULED',
              subtotal: 45000,
              tax_total: 0,
              total_price: 45000,
              total_duration_minutes: 60,
              currency: 'CLP',
              notes: null,
              cancellation_reason: null,
              cancelled_at: null,
              completed_at: null,
              metadata: {},
              items: [],
              created_at: '2026-12-17T12:00:00Z',
              updated_at: '2026-12-17T12:00:00Z',
              deleted_at: null,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [],
            pagination: {
              page: 1,
              limit: 24,
              total_items: 0,
              total_pages: 0,
              has_next_page: false,
              has_prev_page: false,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_demo_server_key' },
      fetch: mockFetch,
    });

    const found = await client.crm.searchClients(
      CriteriaBuilder.create().eq('email', 'camila@example.com').limit(1),
    );
    expect(found.data).toHaveLength(0);

    const createdClient = await client.crm.createClient({
      full_name: 'Camila Rojas',
      email: 'camila@example.com',
      phone: '+56912345678',
    });
    expect(createdClient.id).toBe(clientId);

    const createdEvent = await client.events.createEvent(
      {
        calendar_id: calendarId,
        title: 'Masaje Descontracturante — Camila Rojas',
        starts_at: '2026-12-18T14:00:00Z',
        ends_at: '2026-12-18T15:00:00Z',
        timezone: 'America/Santiago',
      },
      { idempotencyKey: 'evt-key-1' },
    );
    expect(createdEvent.id).toBe(eventId);

    const booking = await client.bookings.createBooking(
      {
        client_id: clientId,
        calendar_id: calendarId,
        event_id: eventId,
        starts_at: '2026-12-18T14:00:00Z',
        ends_at: '2026-12-18T15:00:00Z',
        timezone: 'America/Santiago',
        currency: 'CLP',
        items: [
          {
            catalog_item_id: itemId,
            name_snapshot: 'Masaje Descontracturante',
            unit_price_snapshot: 45000,
            duration_minutes_snapshot: 60,
          },
        ],
      },
      { idempotencyKey: 'bk-key-1' },
    );
    expect(booking.booking_code).toBe('BK-20261218-12345678');

    const bkHeaders = mockFetch.mock.calls[3]?.[1]?.headers as Headers;
    expect(bkHeaders.get('Idempotency-Key')).toBe('bk-key-1');

    const media = await client.media.listMedia({ context: 'content', page: 1, pageSize: 24 });
    expect(media.data).toEqual([]);
  });
});
