import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import {
  canReadBookings,
  canReadCatalog,
  canReadCrm,
  canReadEvents,
} from './auth/permissions.js';
import { bookingsClient } from './clients/bookingsClient.js';
import { catalogClient } from './clients/catalogClient.js';
import { crmClient } from './clients/crmClient.js';
import { eventsClient } from './clients/eventsClient.js';
import { UpstreamApiError } from './clients/http.js';
import { telemetryClient } from './clients/telemetryClient.js';
import { requireAuth } from './middleware/auth.js';
import { bookingsRoutes } from './routes/bookings.js';
import { calendarsRoutes } from './routes/calendars.js';
import { categoriesRoutes } from './routes/catalog/categories.js';
import { clientsRoutes } from './routes/clients.js';
import { eventsRoutes } from './routes/events.js';
import { identityRoutes } from './routes/identity.js';
import { updateTenantSchema } from './routes/platformTenants/schemas.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = '22222222-2222-4222-8222-222222222222';
const CALENDAR_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';

describe('[QA-REG] [BUG-01] Bookings orchestration: no client.id as external_resource_id + concurrency & recurring', () => {
  const origGetClient = crmClient.getClient;
  const origBatchGetItems = catalogClient.batchGetItems;
  const origGetCalendar = eventsClient.getCalendar;
  const origCreateEvent = eventsClient.createEvent;
  const origCreateBooking = bookingsClient.createBooking;
  const origEmitAudit = telemetryClient.emitAuditEventAsync;

  afterEach(() => {
    crmClient.getClient = origGetClient;
    catalogClient.batchGetItems = origBatchGetItems;
    eventsClient.getCalendar = origGetCalendar;
    eventsClient.createEvent = origCreateEvent;
    bookingsClient.createBooking = origCreateBooking;
    telemetryClient.emitAuditEventAsync = origEmitAudit;
  });

  function buildBookingsApp() {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_ID as never);
      c.set('actorId' as never, '99999999-9999-4999-8999-999999999999' as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer test-jwt' as never);
      await next();
    });
    app.onError((err, c) => {
      if (err instanceof UpstreamApiError) {
        return c.json(
          { success: false, code: err.upstreamCode ?? 'UPSTREAM_ERROR', message: err.message },
          err.status as 400 | 409 | 500,
        );
      }
      return c.json({ success: false, message: err.message }, 500);
    });
    app.route('/api/bookings', bookingsRoutes);
    return app;
  }

  it('omits external_resource_id when Idempotency-Key is absent, creates distinct events for same client on different days, and propagates 409 on same-slot concurrency', async () => {
    const capturedEventPayloads: Array<Record<string, unknown>> = [];
    const bookedSlots = new Set<string>();
    let seq = 0;

    crmClient.getClient = async () =>
      ({
        id: CLIENT_ID,
        tenant_id: TENANT_ID,
        full_name: 'Ana Recurrente',
        email: 'ana@example.com',
        phone: '+56911111111',
        is_active: true,
        tags: [],
        metadata: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }) as never;

    catalogClient.batchGetItems = async () =>
      [
        {
          id: ITEM_ID,
          tenant_id: TENANT_ID,
          name: 'Masaje',
          item_type: 'SERVICE',
          base_price: 35000,
          currency: 'CLP',
          tax_rate_bps: 0,
          tax_included: true,
          duration_minutes: 60,
          buffer_minutes: 0,
          is_active: true,
          metadata: {},
          option_schema: [],
          variants: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ] as never;

    eventsClient.getCalendar = async () =>
      ({
        id: CALENDAR_ID,
        tenant_id: TENANT_ID,
        name: 'Agenda Principal',
        timezone: 'America/Santiago',
        allow_overlaps: false,
      }) as never;

    eventsClient.createEvent = async (payload) => {
      capturedEventPayloads.push(payload as unknown as Record<string, unknown>);
      const slotKey = `${payload.calendar_id}:${payload.starts_at}`;
      if (bookedSlots.has(slotKey)) {
        throw new UpstreamApiError(
          'events-api',
          409,
          'Event time window conflicts with an existing reservation',
        );
      }
      bookedSlots.add(slotKey);
      seq += 1;
      return {
        id: `ev-${seq}`,
        calendar_id: payload.calendar_id,
        title: payload.title,
        time_range: { starts_at: payload.starts_at, ends_at: payload.ends_at },
        timezone: payload.timezone ?? 'UTC',
        status: 'CONFIRMED',
      } as never;
    };

    bookingsClient.createBooking = async (payload) =>
      ({
        id: `bk-${seq}`,
        booking_code: `BK-${seq}`,
        client_id: payload.client_id,
        calendar_id: payload.calendar_id,
        event_id: payload.event_id,
        starts_at: payload.starts_at,
        ends_at: payload.ends_at,
        timezone: payload.timezone,
        status: 'SCHEDULED',
        items: [],
        subtotal: 35000,
        tax_total: 0,
        total_price: 35000,
        total_duration_minutes: 60,
        currency: 'CLP',
        metadata: {},
        created_at: new Date().toISOString(),
      }) as never;

    telemetryClient.emitAuditEventAsync = () => {};

    const app = buildBookingsApp();

    // 1. Concurrent same-client same-slot requests -> exactly 1 wins (201), rest 409
    const concurrent = await Promise.all(
      Array.from({ length: 4 }, () =>
        app.request('/api/bookings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientId: CLIENT_ID,
            calendarId: CALENDAR_ID,
            catalogItemIds: [ITEM_ID],
            startsAt: '2027-01-18T15:00:00.000Z',
          }),
        }),
      ),
    );
    const statuses = concurrent.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409]);

    // 2. Recurring client on Day 2 -> creates a brand-new event_id (ev-2 != ev-1)
    const day2Res = await app.request('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-day2' },
      body: JSON.stringify({
        clientId: CLIENT_ID,
        calendarId: CALENDAR_ID,
        catalogItemIds: [ITEM_ID],
        startsAt: '2027-01-19T14:00:00.000Z',
      }),
    });
    assert.equal(day2Res.status, 201);
    const day2Json = (await day2Res.json()) as { data: { event_id: string } };
    assert.equal(day2Json.data.event_id, 'ev-2');

    // Verify external_resource_id was NEVER set to client.id and only propagated when Idempotency-Key was sent
    assert.equal(capturedEventPayloads[0]?.external_resource_id, undefined);
    const lastPayload = capturedEventPayloads[capturedEventPayloads.length - 1];
    assert.equal(lastPayload?.external_resource_id, 'bff-booking:idem-day2');
  });
});

describe('[QA-REG] [BUG-03] Strict RBAC for tenant:member across CRM, Catalog, Events, and Bookings', () => {
  it('denies implicit read for plain tenant:member and implies read from write', () => {
    const contentOnly = ['tenant:member', 'content:blog:write', 'media:read'];
    assert.equal(canReadCrm(contentOnly), false);
    assert.equal(canReadCatalog(contentOnly), false);
    assert.equal(canReadEvents(contentOnly), false);
    assert.equal(canReadBookings(contentOnly), false);

    assert.equal(canReadCrm(['tenant:member', 'crm:write']), true);
    assert.equal(canReadCatalog(['tenant:member', 'catalog:write']), true);
    assert.equal(canReadEvents(['tenant:member', 'events:write']), true);
    assert.equal(canReadBookings(['tenant:member', 'bookings:write']), true);
  });

  it('returns 403 on BFF GET/search endpoints for tenant:member without explicit domain read scope', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_ID as never);
      c.set('roles' as never, ['tenant:member', 'content:blog:read'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer test-jwt' as never);
      await next();
    });
    app.route('/api/clients', clientsRoutes);
    app.route('/api/categories', categoriesRoutes);
    app.route('/api/calendars', calendarsRoutes);
    app.route('/api/events', eventsRoutes);
    app.route('/api/bookings', bookingsRoutes);

    const responses = await Promise.all([
      app.request('/api/clients/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      app.request('/api/categories'),
      app.request('/api/calendars'),
      app.request('/api/events?calendar_id=' + CALENDAR_ID + '&starts_at=2027-01-01T00:00:00Z&ends_at=2027-01-02T00:00:00Z'),
      app.request('/api/bookings'),
    ]);

    for (const res of responses) {
      assert.equal(res.status, 403);
    }
  });
});

describe('[QA-REG] [BUG-09] [BUG-10] [BUG-14] [BUG-15] BFF hardening regressions', () => {
  it('[BUG-10] rejects malformed Bearer token in requireAuth with 401 UNAUTHENTICATED', async () => {
    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.get('/api/settings', (c) => c.json({ ok: true }));

    const r1 = await app.request('/api/settings', {
      headers: { Authorization: 'Bearer not-a-valid-jwt' },
    });
    assert.equal(r1.status, 401);
    const body1 = (await r1.json()) as { code: string };
    assert.equal(body1.code, 'UNAUTHENTICATED');

    // Valid 3-segment JWT without `sub` claim is also rejected with 401
    const noSubPayload = Buffer.from(JSON.stringify({ tenant_id: TENANT_ID })).toString('base64url');
    const r2 = await app.request('/api/settings', {
      headers: { Authorization: `Bearer eyJhbGciOiJSUzI1NiJ9.${noSubPayload}.sig` },
    });
    assert.equal(r2.status, 401);
  });

  it('[BUG-14] returns 403 PRIVILEGE_ESCALATION_FORBIDDEN when assigning wildcard * role', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer test-jwt' as never);
      await next();
    });
    app.route('/api/identity', identityRoutes);

    const res = await app.request(`/api/identity/users/${CLIENT_ID}/roles`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['tenant:member', '*'] }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'PRIVILEGE_ESCALATION_FORBIDDEN');
  });

  it('[BUG-15] updateTenantSchema accepts suspension_reasons, add_suspension_reason, and remove_suspension_reason', () => {
    assert.equal(
      updateTenantSchema.safeParse({ status: 'SUSPENDED', suspension_reasons: ['MAINTENANCE'] })
        .success,
      true,
    );
    assert.equal(
      updateTenantSchema.safeParse({ add_suspension_reason: 'BILLING' }).success,
      true,
    );
    assert.equal(
      updateTenantSchema.safeParse({ remove_suspension_reason: 'BILLING' }).success,
      true,
    );
  });
});
