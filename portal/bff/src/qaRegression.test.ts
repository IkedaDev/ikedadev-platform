import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import {
  canReadBookings,
  canReadCatalog,
  canReadCrm,
  canReadEvents,
} from './auth/permissions.js';
import {
  clearAllSessionsForTest,
  createSession,
  getSessionCount,
  getValidSession,
  markTenantSessionsForRefresh,
  MemorySessionStore,
  refreshSessionTokens,
  SessionRefreshTransientError,
} from './auth/sessionStore.js';
import { authClient } from './clients/authClient.js';
import { bookingsClient } from './clients/bookingsClient.js';
import { catalogClient } from './clients/catalogClient.js';
import { crmClient } from './clients/crmClient.js';
import { eventsClient } from './clients/eventsClient.js';
import { UpstreamApiError } from './clients/http.js';
import { identityClient } from './clients/identityClient.js';
import { telemetryClient } from './clients/telemetryClient.js';
import { config } from './config.js';
import { requireAuth } from './middleware/auth.js';
import { authRoutes } from './routes/auth.js';
import { bookingsRoutes } from './routes/bookings.js';
import { calendarsRoutes } from './routes/calendars.js';
import { categoriesRoutes } from './routes/catalog/categories.js';
import { clientsRoutes } from './routes/clients.js';
import { eventsRoutes } from './routes/events.js';
import { identityRoutes } from './routes/identity.js';
import { platformTenantsRoutes } from './routes/platformTenants/index.js';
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

function buildFakeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.fake-sig`;
}

describe('[QA-REG] [INV-BUG-01] markTenantSessionsForRefresh & PATCH /api/platform/tenants/:id', () => {
  const OTHER_TENANT_ID = '55555555-5555-4555-8555-555555555555';
  const origAuthRefresh = authClient.refresh;
  const origGetTenant = identityClient.getTenant;
  const origPatchTenant = identityClient.patchTenant;
  const origEmitAudit = telemetryClient.emitAuditEventAsync;

  afterEach(() => {
    clearAllSessionsForTest();
    authClient.refresh = origAuthRefresh;
    identityClient.getTenant = origGetTenant;
    identityClient.patchTenant = origPatchTenant;
    telemetryClient.emitAuditEventAsync = origEmitAudit;
  });

  it('MemorySessionStore.markTenantSessionsForRefresh marks matching tenant & impersonating sessions and leaves other tenants untouched', async () => {
    const store = new MemorySessionStore();
    const futureExp = Date.now() + 10 * 60 * 1000;
    const sessionExp = Date.now() + 8 * 60 * 60 * 1000;

    await store.set({
      id: 'sess-t1-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: futureExp,
      sessionExpiresAt: sessionExp,
      user: {
        id: 'u1',
        email: 'a@t1.test',
        name: 'User A',
        tenant_id: TENANT_ID,
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });
    await store.set({
      id: 'sess-t1-impersonating',
      accessToken: 'tok-imp',
      refreshToken: 'ref-imp',
      expiresAt: futureExp,
      sessionExpiresAt: sessionExp,
      homeTenantId: OTHER_TENANT_ID,
      impersonatingTenant: { id: TENANT_ID.toUpperCase(), slug: 't1', name: 'Tenant 1' },
      user: {
        id: 'u-platform',
        email: 'admin@platform.test',
        name: 'Platform Admin',
        tenant_id: TENANT_ID.toUpperCase(),
        roles: ['platform:admin'],
        features: ['crm'],
      },
    });
    await store.set({
      id: 'sess-t2',
      accessToken: 'tok-b',
      refreshToken: 'ref-b',
      expiresAt: futureExp,
      sessionExpiresAt: sessionExp,
      user: {
        id: 'u2',
        email: 'b@t2.test',
        name: 'User B',
        tenant_id: OTHER_TENANT_ID,
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });

    const markedCount = await store.markTenantSessionsForRefresh(TENANT_ID);
    assert.equal(markedCount, 2);

    const s1 = await store.get('sess-t1-a');
    const sImp = await store.get('sess-t1-impersonating');
    const s2 = await store.get('sess-t2');
    assert.equal(s1?.expiresAt, 0);
    assert.equal(sImp?.expiresAt, 0);
    assert.equal(s2?.expiresAt, futureExp);
  });

  it('requireAuth refreshes marked sessions immediately, propagates new features/status, and revokes unauthorized sessions cleanly', async () => {
    const initialJwt = buildFakeJwt({
      sub: 'user-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
      tenant_status: 'ACTIVE',
    });
    const session = await createSession({
      access_token: initialJwt,
      refresh_token: 'refresh-1',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_expires_in: 3600,
      user: {
        id: 'user-1',
        tenant_id: TENANT_ID,
        tenant_status: 'ACTIVE',
        email: 'admin@t1.test',
        full_name: 'Admin T1',
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });

    const refreshedJwt = buildFakeJwt({
      sub: 'user-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'inventory'],
      tenant_status: 'ACTIVE',
    });

    let refreshCalls = 0;
    authClient.refresh = async (rt) => {
      refreshCalls += 1;
      assert.equal(rt, 'refresh-1');
      return {
        ok: true,
        tokens: {
          access_token: refreshedJwt,
          refresh_token: 'refresh-2',
          token_type: 'Bearer',
          expires_in: 900,
          refresh_expires_in: 3600,
          user: {
            id: 'user-1',
            tenant_id: TENANT_ID,
            tenant_status: 'ACTIVE',
            email: 'admin@t1.test',
            full_name: 'Admin T1',
            roles: ['tenant:admin'],
            features: ['crm', 'inventory'],
          },
        },
      };
    };

    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.get('/api/probe', (c) =>
      c.json({
        features: c.get('features' as never),
        tenantStatus: c.get('tenantStatus' as never),
      }),
    );

    // Mark tenant sessions for immediate refresh
    const marked = await markTenantSessionsForRefresh(TENANT_ID);
    assert.equal(marked, 1);

    const res1 = await app.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(res1.status, 200);
    assert.equal(refreshCalls, 1);
    const body1 = (await res1.json()) as { features: string[]; tenantStatus: string };
    assert.deepEqual(body1.features, ['crm', 'inventory']);
    assert.equal(body1.tenantStatus, 'ACTIVE');

    // Now simulate tenant suspension for a non-admin (identity-api rejects refresh -> 401 invalid_token)
    authClient.refresh = async () => ({ ok: false, reason: 'invalid_token', status: 401 });
    await markTenantSessionsForRefresh(TENANT_ID);

    const res2 = await app.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(res2.status, 401);
    const body2 = (await res2.json()) as { code: string };
    assert.equal(body2.code, 'UNAUTHENTICATED');
  });

  it('PATCH /api/platform/tenants/:id triggers refresh for features or status changes, but not for name-only updates', async () => {
    const targetJwt = buildFakeJwt({
      sub: 'target-user',
      tenant_id: OTHER_TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
      tenant_status: 'ACTIVE',
    });
    const targetSession = await createSession({
      access_token: targetJwt,
      refresh_token: 'target-rt-1',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_expires_in: 3600,
      user: {
        id: 'target-user',
        tenant_id: OTHER_TENANT_ID,
        tenant_status: 'ACTIVE',
        email: 'target@biz.test',
        full_name: 'Target Admin',
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });

    const callerJwt = buildFakeJwt({
      sub: 'platform-admin',
      tenant_id: TENANT_ID,
      roles: ['platform:admin'],
      features: ['crm', 'inventory'],
      tenant_status: 'ACTIVE',
    });
    const callerSession = await createSession({
      access_token: callerJwt,
      refresh_token: 'caller-rt-1',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_expires_in: 3600,
      user: {
        id: 'platform-admin',
        tenant_id: TENANT_ID,
        tenant_status: 'ACTIVE',
        email: 'platform@ikeda.test',
        full_name: 'Platform Admin',
        roles: ['platform:admin'],
        features: ['crm', 'inventory'],
      },
    });

    telemetryClient.emitAuditEventAsync = () => undefined;
    identityClient.getTenant = async (id) =>
      ({
        id,
        name: 'Target Biz',
        slug: 'target-biz',
        status: 'ACTIVE',
        config: { features: { crm: true, inventory: false } },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }) as never;
    identityClient.patchTenant = async (id, cmd) =>
      ({
        id,
        name: cmd.name ?? 'Target Biz',
        slug: cmd.slug ?? 'target-biz',
        status: cmd.status ?? 'ACTIVE',
        config: cmd.config ?? { features: { crm: true, inventory: true } },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }) as never;

    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_ID as never);
      c.set('actorId' as never, 'platform-admin' as never);
      c.set('roles' as never, ['platform:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, `Bearer ${callerJwt}` as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);

    const probeApp = new Hono();
    probeApp.use('/api/*', requireAuth);
    probeApp.get('/api/probe', (c) => c.json({ ok: true }));

    let refreshCount = 0;
    authClient.refresh = async () => {
      refreshCount += 1;
      return {
        ok: true,
        tokens: {
          access_token: buildFakeJwt({
            sub: 'target-user',
            tenant_id: OTHER_TENANT_ID,
            roles: ['tenant:admin'],
            features: ['crm', 'inventory'],
            tenant_status: 'ACTIVE',
          }),
          refresh_token: `target-rt-${refreshCount + 1}`,
          token_type: 'Bearer',
          expires_in: 900,
          refresh_expires_in: 3600,
          user: {
            id: 'target-user',
            tenant_id: OTHER_TENANT_ID,
            tenant_status: 'ACTIVE',
            email: 'target@biz.test',
            full_name: 'Target Admin',
            roles: ['tenant:admin'],
            features: ['crm', 'inventory'],
          },
        },
      };
    };

    // 1. Name-only PATCH should NOT force refresh on target tenant's session
    const nameRes = await app.request(`/api/platform/tenants/${OTHER_TENANT_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Target Biz Renamed' }),
    });
    assert.equal(nameRes.status, 200);

    const probeAfterName = await probeApp.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${targetSession.id}` },
    });
    assert.equal(probeAfterName.status, 200);
    assert.equal(refreshCount, 0);

    // 2. Features PATCH MUST force refresh on target tenant's session (not caller's)
    const featRes = await app.request(`/api/platform/tenants/${OTHER_TENANT_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ features: { inventory: true } }),
    });
    assert.equal(featRes.status, 200);

    // Caller's session (different tenant) should NOT be forced to refresh
    const probeCaller = await probeApp.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${callerSession.id}` },
    });
    assert.equal(probeCaller.status, 200);
    assert.equal(refreshCount, 0);

    // Target tenant's session MUST refresh on next request
    const probeAfterFeat = await probeApp.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${targetSession.id}` },
    });
    assert.equal(probeAfterFeat.status, 200);
    assert.equal(refreshCount, 1);

    // 3. Status PATCH MUST also force refresh on target tenant's session
    const statusRes = await app.request(`/api/platform/tenants/${OTHER_TENANT_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(statusRes.status, 200);

    const probeAfterStatus = await probeApp.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${targetSession.id}` },
    });
    assert.equal(probeAfterStatus.status, 200);
    assert.equal(refreshCount, 2);
  });
});

describe('[QA-REG] [QA-BUG-01] authClient.refresh typed errors & transient-safe session preservation', () => {
  const origFetch = globalThis.fetch;
  const origAuthRefresh = authClient.refresh;

  afterEach(() => {
    globalThis.fetch = origFetch;
    authClient.refresh = origAuthRefresh;
    clearAllSessionsForTest();
  });

  function makeJwt(payload: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.sig`;
  }

  function makeTokenResponse(accessToken: string, refreshToken: string) {
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: 900,
      refresh_expires_in: 3600,
      user: {
        id: 'user-qa-bug-01',
        tenant_id: TENANT_ID,
        tenant_status: 'ACTIVE',
        email: 'admin@qa-bug-01.test',
        full_name: 'Admin QA',
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    };
  }

  it('classifies authClient.refresh HTTP/network responses into ok, invalid_token, and transient', async () => {
    const tokens = makeTokenResponse(
      makeJwt({ sub: 'user-qa-bug-01', tenant_id: TENANT_ID, roles: ['tenant:admin'] }),
      'rt-2',
    );

    // 200 OK
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, data: tokens }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const okRes = await authClient.refresh('rt-1');
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.tokens.refresh_token, 'rt-2');
    }

    // 401 -> invalid_token
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: false, message: 'Token revoked' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const res401 = await authClient.refresh('rt-1');
    assert.deepEqual(res401, { ok: false, reason: 'invalid_token', status: 401 });

    // 400 invalid_grant -> invalid_token
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const res400 = await authClient.refresh('rt-1');
    assert.deepEqual(res400, { ok: false, reason: 'invalid_token', status: 400 });

    // 429 -> transient
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Rate limited' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const res429 = await authClient.refresh('rt-1');
    assert.deepEqual(res429, { ok: false, reason: 'transient', status: 429 });

    // 500 / 503 -> transient
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Internal Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const res500 = await authClient.refresh('rt-1');
    assert.deepEqual(res500, { ok: false, reason: 'transient', status: 500 });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Service Unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const res503 = await authClient.refresh('rt-1');
    assert.deepEqual(res503, { ok: false, reason: 'transient', status: 503 });

    // Network error -> transient without status
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed: ECONNREFUSED');
    }) as typeof fetch;
    const resNet = await authClient.refresh('rt-1');
    assert.deepEqual(resNet, { ok: false, reason: 'transient' });
  });

  it('updates tokens and preserves session on successful refresh', async () => {
    const initialJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
    });
    const nextJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'bookings'],
    });

    const session = await createSession(makeTokenResponse(initialJwt, 'rt-initial'));
    assert.equal(getSessionCount(), 1);

    authClient.refresh = async () => ({
      ok: true,
      tokens: makeTokenResponse(nextJwt, 'rt-rotated'),
    });

    const updated = await refreshSessionTokens(session);
    assert.ok(updated);
    assert.equal(updated.id, session.id);
    assert.equal(updated.accessToken, nextJwt);
    assert.equal(updated.refreshToken, 'rt-rotated');
    assert.equal(getSessionCount(), 1);
  });

  it('deletes session from store on 401 invalid_token', async () => {
    const initialJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
    });
    const session = await createSession(makeTokenResponse(initialJwt, 'rt-revoked'));
    assert.equal(getSessionCount(), 1);

    authClient.refresh = async () => ({
      ok: false,
      reason: 'invalid_token',
      status: 401,
    });

    const result = await refreshSessionTokens(session);
    assert.equal(result, null);
    assert.equal(getSessionCount(), 0);
  });

  it('preserves session intact on 429 transient error and recovers on retry without deleting cookie', async () => {
    const initialJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
    });
    const recoveredJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'inventory'],
    });

    const session = await createSession(makeTokenResponse(initialJwt, 'rt-429'));
    assert.equal(getSessionCount(), 1);

    // Force immediate refresh (expired access token)
    await markTenantSessionsForRefresh(TENANT_ID);

    authClient.refresh = async () => ({
      ok: false,
      reason: 'transient',
      status: 429,
    });

    await assert.rejects(
      () => refreshSessionTokens(session),
      (err: unknown) =>
        err instanceof SessionRefreshTransientError &&
        err.status === 429 &&
        err.code === 'AUTH_UPSTREAM_UNAVAILABLE',
    );
    // Session MUST still be intact in the store
    assert.equal(getSessionCount(), 1);

    // requireAuth and /auth/refresh return 429 without deleting the session or cookie
    const app = new Hono();
    app.route('/auth', authRoutes);
    app.use('/api/*', requireAuth);
    app.get('/api/probe', (c) => c.json({ ok: true }));

    const apiRes = await app.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(apiRes.status, 429);
    assert.equal(getSessionCount(), 1);

    const refreshRes = await app.request('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(refreshRes.status, 429);
    assert.equal(refreshRes.headers.get('set-cookie'), null);
    assert.equal(getSessionCount(), 1);

    // Once identity-api recovers, the preserved session refreshes cleanly
    authClient.refresh = async () => ({
      ok: true,
      tokens: makeTokenResponse(recoveredJwt, 'rt-recovered'),
    });

    const recoveredRes = await app.request('/api/probe', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(recoveredRes.status, 200);
    assert.equal(getSessionCount(), 1);
  });

  it('preserves session intact on 500, 503, and network errors (transient) and keeps proactive-window requests alive', async () => {
    const initialJwt = makeJwt({
      sub: 'user-qa-bug-01',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
    });
    const session = await createSession(makeTokenResponse(initialJwt, 'rt-5xx'));
    assert.equal(getSessionCount(), 1);

    // 500 Internal Server Error
    authClient.refresh = async () => ({
      ok: false,
      reason: 'transient',
      status: 500,
    });
    await assert.rejects(
      () => refreshSessionTokens(session),
      (err: unknown) => err instanceof SessionRefreshTransientError && err.status === 503,
    );
    assert.equal(getSessionCount(), 1);

    // 503 Service Unavailable
    authClient.refresh = async () => ({
      ok: false,
      reason: 'transient',
      status: 503,
    });
    await assert.rejects(
      () => refreshSessionTokens(session),
      (err: unknown) => err instanceof SessionRefreshTransientError && err.status === 503,
    );
    assert.equal(getSessionCount(), 1);

    // Network error (status undefined)
    authClient.refresh = async () => ({
      ok: false,
      reason: 'transient',
    });
    await assert.rejects(
      () => refreshSessionTokens(session),
      (err: unknown) => err instanceof SessionRefreshTransientError && err.status === 503,
    );
    assert.equal(getSessionCount(), 1);

    // Proactive refresh window (token still has 15s left): getValidSession serves existing session
    session.expiresAt = Date.now() + 15_000;
    const validDuringProactive = await getValidSession(session.id);
    assert.ok(validDuringProactive);
    assert.equal(validDuringProactive.accessToken, initialJwt);
    assert.equal(getSessionCount(), 1);

    // After token truly expires: GET /auth/me returns 503 without clearing cookie or session
    session.expiresAt = Date.now() - 1_000;
    const app = new Hono();
    app.route('/auth', authRoutes);
    const meRes = await app.request('/auth/me', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
    });
    assert.equal(meRes.status, 503);
    assert.equal(meRes.headers.get('set-cookie'), null);
    assert.equal(getSessionCount(), 1);
  });
});
