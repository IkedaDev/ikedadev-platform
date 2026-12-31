import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requireFeature } from './auth/permissions.js';
import {
  clearAllSessionsForTest,
  createSession,
  deleteSession,
  forceRefreshSession,
  forceRefreshSessionById,
  getSessionCount,
  getValidSession,
  refreshSessionTokens,
} from './auth/sessionStore.js';
import { authClient } from './clients/authClient.js';
import { bookingsClient } from './clients/bookingsClient.js';
import { catalogClient } from './clients/catalogClient.js';
import { contentClient } from './clients/contentClient.js';
import { crmClient } from './clients/crmClient.js';
import { eventsClient } from './clients/eventsClient.js';
import { ServiceHttpClient, UpstreamApiError } from './clients/http.js';
import { identityClient } from './clients/identityClient.js';
import { telemetryClient } from './clients/telemetryClient.js';
import {
  config,
  envSchema,
  parseAllowedOrigins,
  resolveCorsOrigin,
} from './config.js';
import { authRoutes } from './routes/auth.js';
import { billingRoutes } from './routes/billing.js';
import { bookingsRoutes } from './routes/bookings.js';
import { calendarsRoutes } from './routes/calendars.js';
import { itemsRoutes } from './routes/catalog/index.js';
import { clientsRoutes } from './routes/clients.js';
import { contentRoutes } from './routes/content/index.js';
import { identityRoutes } from './routes/identity.js';
import { createInternalBillingWebhookRoutes } from './routes/internalBillingWebhook.js';
import { inventoryRoutes } from './routes/inventory.js';
import { mediaRoutes } from './routes/media.js';
import { myPlanRoutes, platformBillingRoutes } from './routes/platformBilling.js';
import { platformTenantsRoutes } from './routes/platformTenants/index.js';
import {
  createPublishHooksRoutes,
  normalizeWebhookTargetUrl,
  publishHooksRoutes,
  type PublishHooksDeps,
} from './routes/publishHooks.js';
import { enforceReadOnlyViewAs, requireAuth } from './middleware/auth.js';
import { notificationsRoutes } from './routes/notifications.js';
import { createOffersRoutes } from './routes/offers/index.js';
import {
  resetSubscriptionNotificationHook,
  setSubscriptionNotificationHook,
} from './notifications/subscriptionNotifications.js';
import { createIpRateLimiter } from './middleware/rateLimit.js';
import {
  cacheTenantBranding,
  clearSlugBrandingCacheForTest,
  getSlugBrandingCacheSize,
  invalidateTenantBrandingCache,
  isSafeLogoUrl,
  isStrictHttpsLogoUrl,
  mergeTenantConfigWithDefaults,
  publicBrandingRoutes,
  resetPublicBrandingRateLimitForTest,
  sanitizePublicBranding,
  settingsRoutes,
} from './routes/settings.js';
import { telemetryRoutes } from './routes/telemetry.js';

const TENANT_A_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_B_ID = '22222222-2222-4222-8222-222222222222';
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('ServiceHttpClient — Strict Multi-Tenant Credential Isolation', () => {
  it('never sends X-Api-Key on logged-in user requests (even if smuggled in extraHeaders)', async () => {
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new ServiceHttpClient({
      serviceName: 'identity-api',
      baseUrl: 'http://localhost:8082',
    });

    await client.requestData('GET', '/v1/users', {
      ctx: {
        authorization: 'Bearer user-jwt-barberia-norte',
        tenantId: TENANT_B_ID,
        roles: ['tenant:admin'],
        authMethod: 'session',
      },
      extraHeaders: {
        'X-Api-Key': 'ik_live_should_be_stripped',
        'x-api-key': 'ik_live_should_also_be_stripped',
        'X-Custom-Header': 'kept',
      },
    });

    const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['Authorization'], 'Bearer user-jwt-barberia-norte');
    assert.equal(headerKeysLower.includes('x-api-key'), false);
    assert.equal(capturedHeaders['X-Custom-Header'], 'kept');
  });

  it('never sends both X-Api-Key and Authorization simultaneously when apiKeyOverride is used', async () => {
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new ServiceHttpClient({
      serviceName: 'identity-api',
      baseUrl: 'http://localhost:8082',
    });

    await client.requestData('GET', `/v1/tenants/${TENANT_A_ID}`, {
      ctx: {
        authorization: 'Bearer user-jwt',
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        authMethod: 'session',
      },
      apiKeyOverride: 'ik_live_platform_admin_key',
    });

    const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['X-Api-Key'], 'ik_live_platform_admin_key');
    assert.equal(headerKeysLower.includes('authorization'), false);
  });
});

describe('settingsRoutes — Session-Only Tenant Scoping & RBAC', () => {
  function mountSettingsWithSession(session: {
    tenantId: string;
    roles: string[];
    authMethod: 'session' | 'bearer';
    authorization: string;
  }) {
    const app = new Hono();
    app.use('/api/settings/*', async (c, next) => {
      c.set('tenantId' as never, session.tenantId as never);
      c.set('roles' as never, session.roles as never);
      c.set('authMethod' as never, session.authMethod as never);
      c.set('authorization' as never, session.authorization as never);
      await next();
    });
    app.route('/api/settings', settingsRoutes);
    return app;
  }

  it('ignores any client-injected tenantId in query/body and always targets session tenantId', async () => {
    const requestedTenantIds: string[] = [];
    const originalGetTenant = identityClient.getTenant;
    const originalPatchTenant = identityClient.patchTenant;
    const originalAudit = telemetryClient.emitAuditEventAsync;

    identityClient.getTenant = async (tenantId: string) => {
      requestedTenantIds.push(tenantId);
      return {
        id: tenantId,
        slug: 'barberia-norte',
        name: 'Barbería Norte',
        status: 'ACTIVE',
        config: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
    };
    identityClient.patchTenant = async (tenantId: string, cmd) => {
      requestedTenantIds.push(tenantId);
      return {
        id: tenantId,
        slug: 'barberia-norte',
        name: 'Barbería Norte',
        status: 'ACTIVE',
        config: cmd.config ?? {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
    };
    telemetryClient.emitAuditEventAsync = () => {};

    try {
      const app = mountSettingsWithSession({
        tenantId: TENANT_B_ID,
        roles: ['tenant:admin'],
        authMethod: 'session',
        authorization: 'Bearer session-jwt',
      });

      // Attempt to inject Tenant A via query param & body
      const res = await app.request(`/api/settings?tenantId=${TENANT_A_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: TENANT_A_ID,
          branding: { displayName: 'Barbería Norte Updated' },
        }),
      });

      assert.equal(res.status, 200);
      assert.deepEqual(requestedTenantIds, [TENANT_B_ID, TENANT_B_ID]);
    } finally {
      identityClient.getTenant = originalGetTenant;
      identityClient.patchTenant = originalPatchTenant;
      telemetryClient.emitAuditEventAsync = originalAudit;
    }
  });

  it('blocks non-admin (tenant:member) from PATCH /api/settings with 403', async () => {
    const app = mountSettingsWithSession({
      tenantId: TENANT_B_ID,
      roles: ['tenant:member'],
      authMethod: 'session',
      authorization: 'Bearer staff-jwt',
    });

    const res = await app.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branding: { displayName: 'Unauthorized' } }),
    });

    assert.equal(res.status, 403);
  });

  it('never uses PLATFORM_ADMIN_API_KEY in GET or PATCH /api/settings (always forwards user JWT)', async () => {
    let capturedGetOverride: string | undefined = 'SENTINEL';
    let capturedPatchOverride: string | undefined = 'SENTINEL';
    const originalGetTenant = identityClient.getTenant;
    const originalPatchTenant = identityClient.patchTenant;
    const originalAudit = telemetryClient.emitAuditEventAsync;
    const originalPlatformKey = config.PLATFORM_ADMIN_API_KEY;
    (config as { PLATFORM_ADMIN_API_KEY?: string }).PLATFORM_ADMIN_API_KEY = 'ik_live_secret_admin';

    identityClient.getTenant = async (tenantId: string, opts) => {
      capturedGetOverride = opts?.apiKeyOverride;
      return {
        id: tenantId,
        slug: 'barberia-norte',
        name: 'Barbería Norte',
        status: 'ACTIVE',
        config: { features: { telemetry: false } },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
    };
    identityClient.patchTenant = async (tenantId: string, cmd, opts) => {
      capturedPatchOverride = opts?.apiKeyOverride;
      return {
        id: tenantId,
        slug: 'barberia-norte',
        name: 'Barbería Norte',
        status: 'ACTIVE',
        config: { ...(cmd.config ?? {}), features: { telemetry: false } },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
    };
    telemetryClient.emitAuditEventAsync = () => {};

    try {
      const app = mountSettingsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        authMethod: 'session',
        authorization: 'Bearer user-session-jwt',
      });

      const getRes = await app.request('/api/settings', { method: 'GET' });
      assert.equal(getRes.status, 200);
      assert.equal(capturedGetOverride, undefined);
      const getBody = (await getRes.json()) as {
        data: { canEdit: boolean; canEditFeatures: boolean; settings: { features: { telemetry: boolean } } };
      };
      assert.equal(getBody.data.canEdit, true);
      assert.equal(getBody.data.canEditFeatures, false);
      assert.equal(getBody.data.settings.features.telemetry, false);

      const patchRes = await app.request('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branding: { displayName: 'Nueva Marca' } }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(capturedPatchOverride, undefined);
    } finally {
      identityClient.getTenant = originalGetTenant;
      identityClient.patchTenant = originalPatchTenant;
      telemetryClient.emitAuditEventAsync = originalAudit;
      (config as { PLATFORM_ADMIN_API_KEY?: string }).PLATFORM_ADMIN_API_KEY = originalPlatformKey;
    }
  });

  it('blocks tenant:admin from modifying features in PATCH /api/settings with 403 and omits features on branding/locale updates', async () => {
    let sentConfig: Record<string, unknown> | undefined;
    const originalGetTenant = identityClient.getTenant;
    const originalPatchTenant = identityClient.patchTenant;
    const originalAudit = telemetryClient.emitAuditEventAsync;

    identityClient.getTenant = async (tenantId: string) => ({
      id: tenantId,
      slug: 'anami',
      name: 'Anami',
      status: 'ACTIVE',
      config: { features: { crm: true, telemetry: false } },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });
    identityClient.patchTenant = async (tenantId: string, cmd) => {
      sentConfig = cmd.config;
      return {
        id: tenantId,
        slug: 'anami',
        name: 'Anami',
        status: 'ACTIVE',
        config: { ...(cmd.config ?? {}), features: { crm: true, telemetry: false } },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
    };
    telemetryClient.emitAuditEventAsync = () => {};

    try {
      const tenantAdminApp = mountSettingsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        authMethod: 'session',
        authorization: 'Bearer tenant-admin-jwt',
      });

      const forbiddenRes = await tenantAdminApp.request('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ features: { telemetry: true } }),
      });
      assert.equal(forbiddenRes.status, 403);

      const allowedRes = await tenantAdminApp.request('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branding: { displayName: 'Anami Spa' },
          locale: { currency: 'ARS' },
        }),
      });
      assert.equal(allowedRes.status, 200);
      assert.ok(sentConfig);
      assert.equal('features' in sentConfig, false);

      const platformAdminApp = mountSettingsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['platform:admin'],
        authMethod: 'session',
        authorization: 'Bearer platform-admin-jwt',
      });
      const platformRes = await platformAdminApp.request('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ features: { telemetry: true } }),
      });
      assert.equal(platformRes.status, 200);
      const platformBody = (await platformRes.json()) as { data: { canEditFeatures: boolean } };
      assert.equal(platformBody.data.canEditFeatures, true);
    } finally {
      identityClient.getTenant = originalGetTenant;
      identityClient.patchTenant = originalPatchTenant;
      telemetryClient.emitAuditEventAsync = originalAudit;
    }
  });
});

describe('identityRoutes — BFF RBAC Defense in Depth', () => {
  it('blocks tenant:member from creating/deleting users and managing API keys', async () => {
    const app = new Hono();
    app.use('/api/identity/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:member'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer staff-jwt' as never);
      await next();
    });
    app.route('/api/identity', identityRoutes);

    const r1 = await app.request('/api/identity/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.cl', full_name: 'Test', roles: ['tenant:member'] }),
    });
    assert.equal(r1.status, 403);

    const r2 = await app.request(`/api/identity/users/${TENANT_A_ID}`, { method: 'DELETE' });
    assert.equal(r2.status, 403);

    const r3 = await app.request('/api/identity/api-keys', { method: 'GET' });
    assert.equal(r3.status, 403);

    const r4 = await app.request('/api/identity/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Key', scopes: [] }),
    });
    assert.equal(r4.status, 403);

    const r5 = await app.request(`/api/identity/api-keys/${TENANT_A_ID}`, { method: 'DELETE' });
    assert.equal(r5.status, 403);
  });
});

describe('[BFF-01] CORS Origin Strict Allowlist', () => {
  it('rejects wildcard * in CORS_ORIGIN config schema and never reflects arbitrary Origin', async () => {
    const parsedWildcard = envSchema.safeParse({ CORS_ORIGIN: '*' });
    assert.equal(parsedWildcard.success, false);

    const allowed = parseAllowedOrigins('*, https://portal.kropy.cl');
    assert.deepEqual(allowed, ['https://portal.kropy.cl']);
    assert.equal(resolveCorsOrigin('https://evil.example', allowed), '');
    assert.equal(resolveCorsOrigin(undefined, allowed), '');
    assert.equal(resolveCorsOrigin('https://portal.kropy.cl', allowed), 'https://portal.kropy.cl');

    const app = new Hono();
    app.use(
      '*',
      cors({
        origin: (origin) => resolveCorsOrigin(origin, allowed),
        credentials: true,
      }),
    );
    app.get('/ping', (c) => c.json({ ok: true }));

    const evilRes = await app.request('/ping', {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilRes.headers.get('Access-Control-Allow-Origin'), null);

    const goodRes = await app.request('/ping', {
      headers: { Origin: 'https://portal.kropy.cl' },
    });
    assert.equal(goodRes.headers.get('Access-Control-Allow-Origin'), 'https://portal.kropy.cl');
  });
});

describe('[BFF-02] & [BFF-04] Session Store — Logout Refresh Race & Bounded Capacity', () => {
  afterEach(() => {
    clearAllSessionsForTest();
  });

  it('does not resurrect a logged-out session when an in-flight token refresh resolves', async () => {
    let resolveFetch!: (res: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      })) as typeof fetch;

    const session = await createSession({
      access_token: 'initial-access',
      refresh_token: 'initial-refresh',
      expires_in: 1, // < 30s triggers proactive refresh immediately
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: 'u-1',
        tenant_id: TENANT_A_ID,
        email: 'admin@demo.ikedadev.com',
        full_name: 'Admin Demo',
        roles: ['tenant:admin'],
      },
    });

    const refreshPromise = getValidSession(session.id);

    // User logs out while refresh fetch is in flight
    const deleted = await deleteSession(session.id);
    assert.ok(deleted);

    resolveFetch(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            access_token: 'refreshed-access',
            refresh_token: 'refreshed-refresh',
            expires_in: 300,
            refresh_expires_in: 3600,
            token_type: 'Bearer',
            user: {
              id: 'u-1',
              tenant_id: TENANT_A_ID,
              email: 'admin@demo.ikedadev.com',
              full_name: 'Admin Demo',
              roles: ['tenant:admin'],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await refreshPromise;
    assert.equal(result, null);
    assert.equal(getSessionCount(), 0);
  });

  it('enforces maxSessions cap and evicts oldest sessions FIFO', async () => {
    const createdIds: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const s = await createSession(
        {
          access_token: `tok-${i}`,
          refresh_token: `ref-${i}`,
          expires_in: 3600,
          refresh_expires_in: 7200,
          token_type: 'Bearer',
          user: {
            id: `u-${i}`,
            tenant_id: TENANT_A_ID,
            email: `u${i}@demo.test`,
            full_name: `User ${i}`,
            roles: ['tenant:member'],
          },
        },
        { maxSessions: 5 },
      );
      createdIds.push(s.id);
    }

    assert.equal(getSessionCount(), 5);
    assert.equal(await deleteSession(createdIds[0]), null);
    assert.equal(await deleteSession(createdIds[2]), null);
    assert.ok(await deleteSession(createdIds[7]));
  });
});

describe('[BFF-03] Path Parameter Validation & Encoding', () => {
  it('rejects non-UUID path params with 422 on clients, telemetry, and bookings routes', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer jwt' as never);
      await next();
    });
    app.route('/api/clients', clientsRoutes);
    app.route('/api/telemetry', telemetryRoutes);
    app.route('/api/bookings', bookingsRoutes);

    const r1 = await app.request('/api/clients/..%2Fadmin', { method: 'DELETE' });
    assert.equal(r1.status, 422);

    const r2 = await app.request('/api/telemetry/clients/..%2F..%2Fv1%2Fevents/timeline');
    assert.equal(r2.status, 422);

    const r3 = await app.request('/api/bookings/not-a-uuid/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'CANCELLED' }),
    });
    assert.equal(r3.status, 422);
  });

  it('percent-encodes path parameters in upstream client requests', async () => {
    let capturedUrl = '';
    globalThis.fetch = (async (input: unknown) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ success: true, data: { id: 'x' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await crmClient.getClient('../other?inject=1');
    assert.ok(capturedUrl.includes('/v1/clients/..%2Fother%3Finject%3D1'));
    assert.equal(new URL(capturedUrl).search, '');
  });
});

describe('[BFF-05] Telemetry Track — Anti-Audit-Forgery & Actor Integrity', () => {
  it('forces kind=TRACKING, server actor_id, request_id, and blocks source=bff spoofing', async () => {
    const ACTOR_UUID = '33333333-3333-4333-8333-333333333333';
    const SPOOFED_UUID = '44444444-4444-4444-8444-444444444444';
    let capturedEvents: unknown[] = [];

    const originalIngestBatch = telemetryClient.ingestBatch;
    telemetryClient.ingestBatch = async (events) => {
      capturedEvents = events;
      return { accepted: events.length, event_ids: [] };
    };

    try {
      const app = new Hono();
      app.use('/api/telemetry/*', async (c, next) => {
        c.set('actorId' as never, ACTOR_UUID as never);
        c.set('requestId' as never, 'req-server-123' as never);
        c.set('roles' as never, ['tenant:member', 'telemetry:write'] as never);
        c.set('authorization' as never, 'Bearer member-jwt' as never);
        await next();
      });
      app.route('/api/telemetry', telemetryRoutes);

      const res = await app.request('/api/telemetry/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          events: [
            {
              kind: 'AUDIT',
              event_name: 'settings.updated',
              source: 'bff',
              actor_id: SPOOFED_UUID,
              request_id: 'forged-req-id',
            },
          ],
        }),
      });

      assert.equal(res.status, 201);
      assert.equal(capturedEvents.length, 1);
      const ev = capturedEvents[0] as Record<string, unknown>;
      assert.equal(ev.kind, 'TRACKING');
      assert.equal(ev.source, 'web');
      assert.equal(ev.actor_id, ACTOR_UUID);
      assert.equal(ev.request_id, 'req-server-123');
    } finally {
      telemetryClient.ingestBatch = originalIngestBatch;
    }
  });
});

describe('[BFF-06] Native Auth Routes (Login, Refresh, Logout, 409, 429, Monolith Prefix)', () => {
  afterEach(() => {
    clearAllSessionsForTest();
  });

  it('logs in via identity-api, sets HttpOnly cookie, protects /api/*, and revokes on logout', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: 'native-access-jwt',
              refresh_token: 'native-refresh-1',
              token_type: 'Bearer',
              expires_in: 900,
              refresh_expires_in: 1209600,
              user: {
                id: '22222222-2222-4222-8222-222222222222',
                tenant_id: TENANT_A_ID,
                email: 'admin@demo.ikedadev.com',
                full_name: 'Admin Demo',
                roles: ['tenant:admin'],
                must_change_password: false,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/auth/logout')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 });
    }) as typeof fetch;

    const app = new Hono();
    app.route('/auth', authRoutes);
    app.use('/api/*', requireAuth);
    app.get('/api/ping', (c) => c.json({ ok: true }));

    // Unauthenticated /api/ping -> 401
    const unauth = await app.request('/api/ping');
    assert.equal(unauth.status, 401);

    // POST /auth/login -> 200 + HttpOnly cookie
    const loginRes = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
      body: JSON.stringify({ email: 'admin@demo.ikedadev.com', password: 'Admin123!' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes(`${config.SESSION_COOKIE_NAME}=`));
    assert.ok(setCookie.toLowerCase().includes('httponly'));
    const cookiePair = setCookie.split(';')[0];

    // Authenticated /api/ping -> 200
    const authPing = await app.request('/api/ping', { headers: { Cookie: cookiePair } });
    assert.equal(authPing.status, 200);

    // POST /auth/logout -> revokes upstream + clears cookie
    const logoutRes = await app.request('/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(calls.some((c) => c.includes('/v1/auth/logout')));

    // After logout, /api/ping -> 401 again
    const afterLogout = await app.request('/api/ping', { headers: { Cookie: cookiePair } });
    assert.equal(afterLogout.status, 401);
  });

  it('propagates 409 TENANT_SELECTION_REQUIRED and 429 Retry-After cleanly', async () => {
    let mode: '409' | '429' = '409';
    globalThis.fetch = (async () => {
      if (mode === '409') {
        return new Response(
          JSON.stringify({
            success: false,
            message: 'Multiple tenants',
            data: {
              code: 'TENANT_SELECTION_REQUIRED',
              tenants: [
                { slug: 'alpha', name: 'Alpha' },
                { slug: 'beta', name: 'Beta' },
              ],
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          success: false,
          message: 'Too many attempts',
          data: { retry_after_secs: 45 },
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
        },
      );
    }) as typeof fetch;

    const app = new Hono();
    app.route('/auth', authRoutes);

    const r409 = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'multi@demo.com', password: 'Secret123!' }),
    });
    assert.equal(r409.status, 409);
    const b409 = (await r409.json()) as { code: string; tenants: unknown[] };
    assert.equal(b409.code, 'TENANT_SELECTION_REQUIRED');
    assert.equal(b409.tenants.length, 2);

    mode = '429';
    const r429 = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'multi@demo.com', password: 'Secret123!' }),
    });
    assert.equal(r429.status, 429);
    assert.equal(r429.headers.get('Retry-After'), '45');
  });

  it('supports monolith path-prefixed upstream URLs in ServiceHttpClient and envSchema', async () => {
    const parsedMonolith = envSchema.safeParse({
      IDENTITY_API_URL: 'http://ikeda-monolith:8080/identity',
      CRM_API_URL: 'http://ikeda-monolith:8080/crm',
      EVENTS_API_URL: 'http://ikeda-monolith:8080/events',
      CATALOG_API_URL: 'http://ikeda-monolith:8080/catalog',
      BOOKINGS_API_URL: 'http://ikeda-monolith:8080/bookings',
    });
    assert.equal(parsedMonolith.success, true);

    let capturedUrl = '';
    globalThis.fetch = (async (input: unknown) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new ServiceHttpClient({
      serviceName: 'crm-api',
      baseUrl: 'http://ikeda-monolith:8080/crm/',
    });
    await client.requestData('GET', '/v1/clients');
    assert.equal(capturedUrl, 'http://ikeda-monolith:8080/crm/v1/clients');
  });
});

describe('[BFF-07] Outbound Fetch Timeouts', () => {
  it('maps aborted/timed-out upstream requests to UpstreamApiError 504', async () => {
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        // Keep the event loop ref'd until AbortSignal.timeout fires (in Node 22 its internal timer is unref'd).
        const keepAlive = setTimeout(() => {
          reject(new Error('Expected AbortSignal timeout to fire first'));
        }, 5_000);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(keepAlive);
            reject(init.signal?.reason ?? Object.assign(new Error('Timed out'), { name: 'TimeoutError' }));
          },
          { once: true },
        );
      })) as typeof fetch;

    const client = new ServiceHttpClient({
      serviceName: 'bookings-api',
      baseUrl: 'http://localhost:8084',
    });

    await assert.rejects(
      () => client.request('GET', '/v1/bookings', { timeoutMs: 30 }),
      (err: unknown) => err instanceof UpstreamApiError && err.status === 504,
    );
  });
});

describe('[BFF-08] Booking Orchestration Resilience', () => {
  function mountBookings() {
    const app = new Hono();
    app.use('/api/bookings/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('actorId' as never, TENANT_A_ID as never);
      c.set('requestId' as never, 'req-booking-test' as never);
      c.set('roles' as never, ['tenant:member', 'bookings:write', 'events:write'] as never);
      c.set('authorization' as never, 'Bearer jwt' as never);
      await next();
    });
    app.route('/api/bookings', bookingsRoutes);
    return app;
  }

  it('returns 422 on malformed JSON instead of throwing 500', async () => {
    const app = mountBookings();
    const res = await app.request('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(res.status, 422);
  });

  it('rejects POST /api/bookings with 404 when any requested catalogItemId is missing', async () => {
    const originalGetClient = crmClient.getClient;
    const originalBatch = catalogClient.batchGetItems;
    const originalGetCal = eventsClient.getCalendar;

    const item1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const item2Missing = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    crmClient.getClient = async () => ({
      id: TENANT_A_ID,
      tenant_id: TENANT_A_ID,
      external_user_id: null,
      full_name: 'Ana',
      email: 'ana@test.cl',
      phone: null,
      tax_id: null,
      address: null,
      notes: null,
      is_active: true,
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });
    catalogClient.batchGetItems = async () => [
      {
        id: item1,
        tenant_id: TENANT_A_ID,
        category_id: null,
        sku: 'S1',
        name: 'Corte',
        description: null,
        image_url: null,
        gallery_urls: [],
        base_price: 10000,
        currency: 'CLP',
        tax_rate_bps: 1900,
        tax_included: true,
        item_type: 'SERVICE',
        duration_minutes: 30,
        buffer_minutes: 0,
        is_active: true,
        metadata: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      },
    ];
    eventsClient.getCalendar = async () => ({
      id: TENANT_B_ID,
      tenant_id: TENANT_A_ID,
      name: 'Box 1',
      timezone: 'America/Santiago',
      allow_overlaps: false,
      is_public: false,
      owner_user_id: null,
      is_web_default: false,
      public_label: null,
      contact_phone: null,
      display_order: 0,
      working_hours: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });

    try {
      const app = mountBookings();
      const res = await app.request('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: TENANT_A_ID,
          calendarId: TENANT_B_ID,
          catalogItemIds: [item1, item2Missing],
          startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        }),
      });
      assert.equal(res.status, 404);
    } finally {
      crmClient.getClient = originalGetClient;
      catalogClient.batchGetItems = originalBatch;
      eventsClient.getCalendar = originalGetCal;
    }
  });

  it('cleans up duplicate event on idempotent replay and surfaces slotReleased=false when cancel deleteEvent fails', async () => {
    const originalTransition = bookingsClient.transitionStatus;
    const originalDeleteEvent = eventsClient.deleteEvent;
    const originalGetClient = crmClient.getClient;
    const originalListCals = eventsClient.listCalendars;
    const originalAudit = telemetryClient.emitAuditEventAsync;

    let deleteAttempts = 0;
    bookingsClient.transitionStatus = async () => ({
      id: TENANT_A_ID,
      tenant_id: TENANT_A_ID,
      booking_code: 'BK-001',
      client_id: TENANT_A_ID,
      calendar_id: TENANT_B_ID,
      event_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      starts_at: '2026-12-01T15:00:00.000Z',
      ends_at: '2026-12-01T15:30:00.000Z',
      timezone: 'America/Santiago',
      status: 'CANCELLED',
      items: [],
      subtotal: 10000,
      tax_total: 0,
      total_price: 10000,
      total_duration_minutes: 30,
      currency: 'CLP',
      notes: null,
      cancellation_reason: 'Test',
      cancelled_at: new Date().toISOString(),
      completed_at: null,
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    eventsClient.deleteEvent = async () => {
      deleteAttempts += 1;
      throw new UpstreamApiError('events-api', 503, 'Service Unavailable');
    };
    crmClient.getClient = async () => {
      throw new Error('skip');
    };
    eventsClient.listCalendars = async () => [];
    telemetryClient.emitAuditEventAsync = () => {};

    try {
      const app = mountBookings();
      const res = await app.request(`/api/bookings/${TENANT_A_ID}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'CANCELLED', cancellationReason: 'Test' }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { meta?: { slotReleased?: boolean } };
      assert.equal(deleteAttempts, 2); // initial + 1 retry on 5xx
      assert.equal(body.meta?.slotReleased, false);
    } finally {
      bookingsClient.transitionStatus = originalTransition;
      eventsClient.deleteEvent = originalDeleteEvent;
      crmClient.getClient = originalGetClient;
      eventsClient.listCalendars = originalListCals;
      telemetryClient.emitAuditEventAsync = originalAudit;
    }
  });
});

describe('[BFF-09] Public Branding Cache Bounds, TTL, Rate Limit & Strict Sanitization', () => {
  afterEach(() => {
    clearSlugBrandingCacheForTest();
    resetPublicBrandingRateLimitForTest();
  });

  it('rejects protocol-relative // and javascript: logoUrls in settings, and enforces strict https:// in public branding', () => {
    assert.equal(isSafeLogoUrl(''), true);
    assert.equal(isSafeLogoUrl('/assets/logo.png'), true);
    assert.equal(isSafeLogoUrl('https://cdn.kropy.cl/logo.png'), true);
    assert.equal(isSafeLogoUrl('//evil.example/logo.svg'), false);
    assert.equal(isSafeLogoUrl('javascript:alert(1)'), false);

    assert.equal(isStrictHttpsLogoUrl('https://cdn.kropy.cl/logo.webp'), true);
    assert.equal(isStrictHttpsLogoUrl('http://cdn.kropy.cl/logo.webp'), false);
    assert.equal(isStrictHttpsLogoUrl('javascript:alert(1)'), false);
    assert.equal(isStrictHttpsLogoUrl('data:image/png;base64,AAA'), false);
    assert.equal(isStrictHttpsLogoUrl('/assets/logo.png'), false);

    const sanitized = sanitizePublicBranding({
      displayName: 'Clínica Sur',
      logoUrl: 'http://insecure.example/logo.png',
      primaryColor: 'red; background:url(javascript:alert(1))',
      accentColor: '#abc',
      themeMode: 'dark',
      tenant_id: 'secret-id',
      status: 'ACTIVE',
      features: { billing: true },
      billing: { plan: 'enterprise' },
    });
    assert.deepEqual(Object.keys(sanitized).sort(), [
      'accentColor',
      'displayName',
      'logoUrl',
      'primaryColor',
      'themeMode',
    ]);
    assert.equal(sanitized.logoUrl, '');
    assert.equal(sanitized.primaryColor, '#059669');
    assert.equal(sanitized.accentColor, '#abc');
    assert.equal(sanitized.themeMode, 'dark');
  });

  it('returns identical generic 404 for invalid slug, missing tenant, and suspended tenant without leaking data', async () => {
    let upstreamCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      upstreamCalls += 1;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('authorization'), null);
      assert.equal(headers.get('x-api-key'), null);
      assert.ok(String(input).includes('/v1/tenants/by-slug/'));
      return new Response(
        JSON.stringify({ success: false, message: 'Tenant not found' }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = new Hono();
    app.route('/api/branding', publicBrandingRoutes);

    // Invalid slug must 404 immediately without calling identity-api
    const invalidRes = await app.request('/api/branding/-bad_slug!', {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    assert.equal(invalidRes.status, 404);
    assert.equal(upstreamCalls, 0);

    // Missing / suspended tenant returns the exact same generic 404 body
    const missingRes = await app.request('/api/branding/missing-tenant', {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    assert.equal(missingRes.status, 404);
    assert.equal(upstreamCalls, 1);

    const invalidBody = await invalidRes.json();
    const missingBody = await missingRes.json();
    assert.deepEqual(invalidBody, missingBody);
  });

  it('caches active tenant branding for 120s, enforces max cache size, and invalidates on demand', async () => {
    const branding = {
      displayName: 'Test Clinic',
      logoUrl: 'https://cdn.kropy.cl/clinic.webp',
      primaryColor: '#059669',
      accentColor: '#0f172a',
      themeMode: 'light' as const,
    };

    for (let i = 0; i < 6; i += 1) {
      cacheTenantBranding(`tenant-${i}`, { ...branding, displayName: `Tenant ${i}` }, { maxSize: 3 });
    }
    assert.equal(getSlugBrandingCacheSize(), 3);
    clearSlugBrandingCacheForTest();

    let upstreamCalls = 0;
    globalThis.fetch = (async () => {
      upstreamCalls += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            displayName: 'Anami Spa',
            logoUrl: 'https://cdn.kropy.cl/anami.webp',
            primaryColor: '#7c3aed',
            accentColor: '#1e1b4b',
            themeMode: 'dark',
            tenant_id: 'should-not-leak',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = new Hono();
    app.route('/api/branding', publicBrandingRoutes);

    const first = await app.request('/api/branding/anami-spa', {
      headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
    });
    assert.equal(first.status, 200);
    assert.equal(upstreamCalls, 1);
    const firstJson = (await first.json()) as { data: { branding: Record<string, unknown> } };
    assert.equal(firstJson.data.branding.displayName, 'Anami Spa');
    assert.equal(firstJson.data.branding.tenant_id, undefined);

    // Second request hits 120s cache without calling identity-api again
    const second = await app.request('/api/branding/anami-spa', {
      headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
    });
    assert.equal(second.status, 200);
    assert.equal(upstreamCalls, 1);

    // Invalidation forces fresh fetch
    invalidateTenantBrandingCache('anami-spa');
    const third = await app.request('/api/branding/anami-spa', {
      headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
    });
    assert.equal(third.status, 200);
    assert.equal(upstreamCalls, 2);
  });

  it('enforces per-IP rate limiting with 429 + Retry-After and bounded IP map', async () => {
    const limiter = createIpRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      maxEntries: 2,
    });
    const app = new Hono();
    app.get('/test', limiter.middleware, (c) => c.json({ ok: true }));

    const r1 = await app.request('/test', { headers: { 'cf-connecting-ip': '203.0.113.1' } });
    const r2 = await app.request('/test', { headers: { 'cf-connecting-ip': '203.0.113.1' } });
    const r3 = await app.request('/test', { headers: { 'cf-connecting-ip': '203.0.113.1' } });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);

    // Different IPs respect maxEntries cap
    await app.request('/test', { headers: { 'x-forwarded-for': '203.0.113.2, 10.0.0.1' } });
    await app.request('/test', { headers: { 'x-forwarded-for': '203.0.113.3, 10.0.0.1' } });
    assert.equal(limiter.size(), 2);
  });
});

describe('[BFF-10] Content CMS Routes — Bearer-Only Auth & Strict UUID Validation', () => {
  function mountContentApp() {
    const app = new Hono();
    app.use('/api/content/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-content-jwt' as never);
      await next();
    });
    app.route('/api/content', contentRoutes);
    return app;
  }

  it('rejects non-UUID path parameters with 422 before calling content-api', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountContentApp();
    for (const [method, path] of [
      ['GET', '/api/content/articles/not-a-uuid'],
      ['PATCH', '/api/content/articles/not-a-uuid'],
      ['DELETE', '/api/content/articles/not-a-uuid'],
      ['PATCH', '/api/content/categories/bad-id'],
      ['DELETE', '/api/content/tags/bad-id'],
      ['POST', '/api/content/webhooks/bad-id/test'],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ title: 'x' }) : undefined,
      });
      assert.equal(res.status, 422, `Expected 422 on ${method} ${path}`);
    }
    assert.equal(fetchCalled, false);
  });

  it('forwards only Bearer token (never X-Api-Key) to content-api', async () => {
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: 20,
            total_items: 0,
            total_pages: 0,
            has_next_page: false,
            has_prev_page: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = mountContentApp();
    const res = await app.request('/api/content/articles');
    assert.equal(res.status, 200);
    const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['Authorization'], 'Bearer user-content-jwt');
    assert.equal(headerKeysLower.includes('x-api-key'), false);
  });
});

describe('[BFF-11] Media API Routes — Auth Guard, Bearer-Only & UUID Validation', () => {
  it('blocks unauthenticated requests to /api/media with 401 when protected by requireAuth', async () => {
    const app = new Hono();
    app.use('/api/media/*', requireAuth);
    app.route('/api/media', mediaRoutes);

    const res = await app.request('/api/media');
    assert.equal(res.status, 401);
  });

  it('rejects non-UUID path parameters with 422 before calling media-api', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = new Hono();
    app.use('/api/media/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-media-jwt' as never);
      await next();
    });
    app.route('/api/media', mediaRoutes);

    for (const [method, path] of [
      ['GET', '/api/media/bad-id'],
      ['PATCH', '/api/media/bad-id'],
      ['DELETE', '/api/media/bad-id'],
      ['POST', '/api/media/bad-id/restore'],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ alt_text: 'x' }) : undefined,
      });
      assert.equal(res.status, 422, `Expected 422 on ${method} ${path}`);
    }
    assert.equal(fetchCalled, false);
  });

  it('forwards only Bearer token (never X-Api-Key) to media-api', async () => {
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            used_bytes: 0,
            max_bytes: 524288000,
            available_bytes: 524288000,
            max_file_size_bytes: 5242880,
            asset_count: 0,
            usage_percent: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = new Hono();
    app.use('/api/media/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-media-jwt' as never);
      await next();
    });
    app.route('/api/media', mediaRoutes);

    const res = await app.request('/api/media/quota');
    assert.equal(res.status, 200);
    const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['Authorization'], 'Bearer user-media-jwt');
    assert.equal(headerKeysLower.includes('x-api-key'), false);
  });

  it('propagates clear Spanish 413 and 422 errors from POST /api/media/confirm', async () => {
    const app = new Hono();
    app.use('/api/media/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin', 'media:write'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-media-jwt' as never);
      await next();
    });
    app.route('/api/media', mediaRoutes);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: false, message: 'Uploaded file exceeds quota' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const res413 = await app.request('/api/media/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset_id: TENANT_A_ID }),
    });
    assert.equal(res413.status, 413);
    const body413 = (await res413.json()) as { code: string; message: string };
    assert.equal(body413.code, 'PAYLOAD_TOO_LARGE');
    assert.match(body413.message, /tamaño máximo|cuota/i);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: false, message: 'Magic bytes mismatch' }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const res422 = await app.request('/api/media/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset_id: TENANT_A_ID }),
    });
    assert.equal(res422.status, 422);
    const body422 = (await res422.json()) as { code: string; message: string };
    assert.equal(body422.code, 'VALIDATION_ERROR');
    assert.match(body422.message, /imagen válida|almacenamiento/i);
  });
});

describe('[BFF-12] Lightweight Session RBAC Pre-Validation', () => {
  function mountWithRoles(roles: string[]) {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-rbac-jwt' as never);
      await next();
    });
    app.route('/api/identity', identityRoutes);
    app.route('/api/content', contentRoutes);
    app.route('/api/media', mediaRoutes);
    return app;
  }

  it('blocks staff from listing identity users, publishing/deleting articles, managing webhooks, uploading branding media, or deleting media', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountWithRoles([
      'tenant:member',
      'content:read',
      'content:write',
      'media:read',
      'media:write',
    ]);

    const cases: Array<[string, string, unknown?]> = [
      ['GET', '/api/identity/users'],
      ['GET', '/api/content/webhooks'],
      ['PATCH', `/api/content/articles/${TENANT_A_ID}/status`, { status: 'PUBLISHED' }],
      ['DELETE', `/api/content/articles/${TENANT_A_ID}`],
      [
        'POST',
        '/api/media/presign',
        {
          file_name: 'logo.png',
          mime_type: 'image/png',
          size_bytes: 1024,
          context: 'branding',
        },
      ],
      ['DELETE', `/api/media/${TENANT_A_ID}`],
    ];

    for (const [method, path, body] of cases) {
      const res = await app.request(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 403, `Expected 403 on ${method} ${path}`);
    }
    assert.equal(fetchCalled, false);
  });
});

describe('[BFF-13] Catalog Items — Image URL & Gallery Validation', () => {
  function mountItemsApp() {
    const app = new Hono();
    app.use('/api/items/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-catalog-jwt' as never);
      await next();
    });
    app.route('/api/items', itemsRoutes);
    return app;
  }

  it('rejects unsafe image_url and gallery_urls (javascript:, data:image/svg+xml, //...) on POST and PATCH before calling catalog-api', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountItemsApp();
    const unsafeUrls = [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      '//evil.example/img.png',
    ];

    for (const badUrl of unsafeUrls) {
      const postCover = await app.request('/api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Producto Malicioso',
          item_type: 'PRODUCT',
          base_price: 1000,
          image_url: badUrl,
        }),
      });
      assert.equal(postCover.status, 400, `Expected 400 on POST image_url=${badUrl}`);

      const postGallery = await app.request('/api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Producto Galería Maliciosa',
          item_type: 'PRODUCT',
          base_price: 1000,
          gallery_urls: ['https://cdn.kropy.cl/ok.webp', badUrl],
        }),
      });
      assert.equal(postGallery.status, 400, `Expected 400 on POST gallery_urls=${badUrl}`);

      const patchCover = await app.request(`/api/items/${TENANT_A_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_url: badUrl }),
      });
      assert.equal(patchCover.status, 400, `Expected 400 on PATCH image_url=${badUrl}`);

      const patchGallery = await app.request(`/api/items/${TENANT_A_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gallery_urls: [badUrl] }),
      });
      assert.equal(patchGallery.status, 400, `Expected 400 on PATCH gallery_urls=${badUrl}`);
    }

    assert.equal(fetchCalled, false);
  });
});

describe('platformTenantsRoutes — Strict Super Admin RBAC, UUID Validation & Bearer-Only Isolation', () => {
  function mountPlatformApp(roles: string[], tenantId = TENANT_A_ID) {
    const app = new Hono();
    app.use('/api/platform/tenants/*', async (c, next) => {
      c.set('tenantId' as never, tenantId as never);
      c.set('roles' as never, roles as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer platform-user-jwt' as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);
    return app;
  }

  it('rejects tenant:admin and staff with 403 Forbidden across all /api/platform/tenants routes', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    }) as typeof fetch;

    for (const roles of [['tenant:admin'], ['tenant:member', 'crm:write']]) {
      const app = mountPlatformApp(roles);
      for (const [method, path] of [
        ['GET', '/api/platform/tenants'],
        ['POST', '/api/platform/tenants/onboard'],
        ['GET', `/api/platform/tenants/${TENANT_B_ID}`],
        ['PATCH', `/api/platform/tenants/${TENANT_B_ID}`],
        ['DELETE', `/api/platform/tenants/${TENANT_B_ID}`],
        ['GET', `/api/platform/tenants/${TENANT_B_ID}/users`],
        ['GET', `/api/platform/tenants/${TENANT_B_ID}/api-keys`],
      ] as const) {
        const res = await app.request(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'POST' || method === 'PATCH' ? '{}' : undefined,
        });
        assert.equal(res.status, 403, `Expected 403 for ${roles.join(',')} on ${method} ${path}`);
      }
    }
    assert.equal(fetchCalled, false);
  });

  it('returns 422 VALIDATION_ERROR for invalid UUIDs in path params', async () => {
    const app = mountPlatformApp(['platform:admin']);
    const invalidPaths = [
      ['GET', '/api/platform/tenants/not-a-uuid'],
      ['PATCH', '/api/platform/tenants/not-a-uuid'],
      ['DELETE', '/api/platform/tenants/not-a-uuid'],
      ['GET', '/api/platform/tenants/not-a-uuid/users'],
      ['DELETE', `/api/platform/tenants/${TENANT_B_ID}/users/not-a-uuid`],
      ['GET', '/api/platform/tenants/not-a-uuid/api-keys'],
      ['DELETE', `/api/platform/tenants/${TENANT_B_ID}/api-keys/not-a-uuid`],
    ] as const;

    for (const [method, path] of invalidPaths) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ name: 'Test' }) : undefined,
      });
      assert.equal(res.status, 422, `Expected 422 for ${method} ${path}`);
    }
  });

  it('forwards exclusively Authorization Bearer (never X-Api-Key) and computes global KPI summary', async () => {
    const capturedCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedCalls.push({ url, headers });

      const parsed = new URL(url);
      let total = 12;
      if (parsed.searchParams.get('status') === 'ACTIVE') total = 9;
      else if (parsed.searchParams.get('status') === 'SUSPENDED') total = 3;
      else if (parsed.searchParams.get('created_after')) total = 4;
      else if (parsed.searchParams.get('search')) total = 1;

      return new Response(
        JSON.stringify({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: Number(parsed.searchParams.get('limit') ?? 20),
            total_items: total,
            total_pages: 1,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = mountPlatformApp(['platform:admin']);
    const res = await app.request('/api/platform/tenants?search=anami&page=1&limit=10');
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      summary: { total: number; active: number; suspended: number; recent_30d: number };
    };
    assert.deepEqual(body.summary, {
      total: 12,
      active: 9,
      suspended: 3,
      recent_30d: 4,
    });

    assert.ok(capturedCalls.length >= 5);
    for (const call of capturedCalls) {
      const lowerKeys = Object.keys(call.headers).map((k) => k.toLowerCase());
      assert.equal(call.headers['Authorization'], 'Bearer platform-user-jwt');
      assert.equal(lowerKeys.includes('x-api-key'), false);
    }
  });

  it('blocks self-suspension and self-deletion of own active tenant with 400', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountPlatformApp(['platform:admin'], TENANT_A_ID);
    const patchRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(patchRes.status, 400);

    const delRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 400);
    assert.equal(fetchCalled, false);
  });
});


describe('Content Site Sections BFF Security (/api/content/sections/*)', () => {
  function mountContentApp(roles: string[]) {
    const app = new Hono();
    app.use('/api/content/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer section-user-jwt' as never);
      await next();
    });
    app.route('/api/content', contentRoutes);
    return app;
  }

  it('rejects invalid UUIDs on section endpoints with 422 before calling upstream', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountContentApp(['tenant:admin']);
    const checks = [
      ['GET', '/api/content/sections/not-a-uuid'],
      ['PATCH', '/api/content/sections/not-a-uuid'],
      ['PATCH', '/api/content/sections/not-a-uuid/status'],
      ['DELETE', '/api/content/sections/not-a-uuid'],
    ] as const;

    for (const [method, path] of checks) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ status: 'PUBLISHED' }) : undefined,
      });
      assert.equal(res.status, 422, `Expected 422 for ${method} ${path}`);
    }
    assert.equal(fetchCalled, false);
  });

  it('blocks staff from creating, publishing, altering structure, or deleting sections (403)', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountContentApp(['staff', 'content:read', 'content:write']);
    const validId = '44444444-4444-4444-8444-444444444444';

    const createRes = await app.request('/api/content/sections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section_key: 'hero', title: 'Hero', fields_schema: [] }),
    });
    assert.equal(createRes.status, 403);

    const patchMetaRes = await app.request(`/api/content/sections/${validId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Nuevo título' }),
    });
    assert.equal(patchMetaRes.status, 403);

    const publishRes = await app.request(`/api/content/sections/${validId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'PUBLISHED' }),
    });
    assert.equal(publishRes.status, 403);

    const deleteRes = await app.request(`/api/content/sections/${validId}`, {
      method: 'DELETE',
    });
    assert.equal(deleteRes.status, 403);

    assert.equal(fetchCalled, false);
  });

  it('blocks tenant:admin from setting is_structure_locked (403)', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const app = mountContentApp(['tenant:admin']);
    const res = await app.request('/api/content/sections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        section_key: 'hero',
        title: 'Hero',
        fields_schema: [],
        is_structure_locked: true,
      }),
    });
    assert.equal(res.status, 403);
    assert.equal(fetchCalled, false);
  });

  it('forwards exclusively Authorization Bearer and never X-Api-Key on /api/content/sections', async () => {
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = mountContentApp(['tenant:admin']);
    const res = await app.request('/api/content/sections?status=PUBLISHED');
    assert.equal(res.status, 200);
    const lowerKeys = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['Authorization'], 'Bearer section-user-jwt');
    assert.equal(lowerKeys.includes('x-api-key'), false);
  });
});

describe('identityRoutes — Granular API Key Scope Validation & Anti-Escalation', () => {
  function mountIdentityApp(roles: string[]) {
    const app = new Hono();
    app.use('/api/identity/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer identity-admin-jwt' as never);
      await next();
    });
    app.route('/api/identity', identityRoutes);
    return app;
  }

  it('rejects empty scopes (422) and invented scopes (422) without calling identity-api', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 201 });
    }) as typeof fetch;

    const app = mountIdentityApp(['tenant:admin']);

    const emptyRes = await app.request('/api/identity/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Empty Key', scopes: [] }),
    });
    assert.equal(emptyRes.status, 422);

    const unknownRes = await app.request('/api/identity/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unknown Key', scopes: ['content:invented:read'] }),
    });
    assert.equal(unknownRes.status, 422);
    assert.equal(fetchCalled, false);
  });

  it('blocks privileged scopes (platform:admin, tenant:admin, *) with 403', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 201 });
    }) as typeof fetch;

    const app = mountIdentityApp(['tenant:admin']);
    for (const badScope of ['platform:admin', 'tenant:admin', '*']) {
      const res = await app.request('/api/identity/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Evil Key', scopes: [badScope] }),
      });
      assert.equal(res.status, 403, `Expected 403 for ${badScope}`);
    }
    assert.equal(fetchCalled, false);
  });

  it('allows valid granular scopes (201) and exposes GET /api/identity/api-keys/scopes', async () => {
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/v1/api-keys/scopes')) {
        return new Response(
          JSON.stringify({ success: true, data: { groups: [], scopes: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            raw_key: 'ik_live_test_1234',
            key: {
              id: TENANT_A_ID,
              tenant_id: TENANT_A_ID,
              name: 'Astro Web',
              key_prefix: 'ik_live_test',
              scopes: ['content:sections:read'],
              is_active: true,
              expires_at: null,
              last_used_at: null,
              created_at: new Date().toISOString(),
              revoked_at: null,
            },
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = mountIdentityApp(['tenant:admin']);

    const catalogRes = await app.request('/api/identity/api-keys/scopes');
    assert.equal(catalogRes.status, 200);

    const createRes = await app.request('/api/identity/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Astro Web',
        scopes: ['content:sections:read'],
      }),
    });
    assert.equal(createRes.status, 201);
  });
});

describe('authRoutes — Platform Admin Tenant Switching (/auth/switch-tenant)', () => {
  it('blocks tenant:admin from switching tenants with 403 and allows platform:admin to switch, refresh, and exit', async () => {
    clearAllSessionsForTest();
    const originalSwitch = authClient.switchTenant;
    const originalRefresh = authClient.refresh;
    const originalAudit = telemetryClient.emitAuditEventAsync;

    authClient.switchTenant = async (_auth, targetTenantId) => ({
      kind: 'ok',
      data: {
        access_token: `jwt-for-${targetTenantId}`,
        token_type: 'Bearer',
        expires_in: 900,
        tenant_id: targetTenantId,
        tenant_slug: targetTenantId === TENANT_B_ID ? 'anami' : 'kropy-home',
        tenant_name: targetTenantId === TENANT_B_ID ? 'Anami Masoterapia' : 'Kropy',
      },
    });
    authClient.refresh = async () => ({
      ok: true,
      tokens: {
        access_token: `refreshed-home-jwt`,
        refresh_token: 'rt-rotated',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_expires_in: 86_400,
        user: {
          id: 'admin-1',
          tenant_id: TENANT_A_ID,
          email: 'admin@kropy.cl',
          full_name: 'Platform Admin',
          roles: ['platform:admin'],
        },
      },
    });
    telemetryClient.emitAuditEventAsync = () => {};

    try {
      const app = new Hono();
      app.route('/auth', authRoutes);

      // Non-platform admin must be blocked with 403
      const tenantAdminSession = await createSession({
        access_token: 'tenant-admin-jwt',
        refresh_token: 'rt-1',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_expires_in: 86_400,
        user: {
          id: 'user-2',
          tenant_id: TENANT_A_ID,
          email: 'owner@a.cl',
          full_name: 'Owner',
          roles: ['tenant:admin'],
        },
      });
      const forbiddenRes = await app.request('/auth/switch-tenant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${config.SESSION_COOKIE_NAME}=${tenantAdminSession.id}`,
        },
        body: JSON.stringify({ target_tenant_id: TENANT_B_ID }),
      });
      assert.equal(forbiddenRes.status, 403);

      // Platform admin switches into Tenant B
      const platformSession = await createSession({
        access_token: 'home-jwt',
        refresh_token: 'rt-home',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_expires_in: 86_400,
        user: {
          id: 'admin-1',
          tenant_id: TENANT_A_ID,
          email: 'admin@kropy.cl',
          full_name: 'Platform Admin',
          roles: ['platform:admin'],
        },
      });
      const switchRes = await app.request('/auth/switch-tenant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${config.SESSION_COOKIE_NAME}=${platformSession.id}`,
        },
        body: JSON.stringify({ target_tenant_id: TENANT_B_ID }),
      });
      assert.equal(switchRes.status, 200);
      const switchBody = (await switchRes.json()) as {
        user: {
          tenant_id: string;
          home_tenant_id: string;
          impersonating_tenant: { id: string; slug: string; name: string } | null;
        };
      };
      assert.equal(switchBody.user.tenant_id, TENANT_B_ID);
      assert.equal(switchBody.user.home_tenant_id, TENANT_A_ID);
      assert.equal(switchBody.user.impersonating_tenant?.slug, 'anami');

      // Proactive token refresh preserves active switched tenant
      const current = await getValidSession(platformSession.id);
      assert.ok(current);
      const refreshed = await refreshSessionTokens(current);
      assert.ok(refreshed);
      assert.equal(refreshed.user.tenant_id, TENANT_B_ID);
      assert.equal(refreshed.accessToken, `jwt-for-${TENANT_B_ID}`);
      assert.equal(refreshed.user.impersonating_tenant?.id, TENANT_B_ID);

      // Exiting back to home tenant clears impersonation
      const exitRes = await app.request('/auth/switch-tenant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${config.SESSION_COOKIE_NAME}=${platformSession.id}`,
        },
        body: JSON.stringify({ target_tenant_id: null }),
      });
      assert.equal(exitRes.status, 200);
      const exitBody = (await exitRes.json()) as {
        user: { tenant_id: string; impersonating_tenant: null };
      };
      assert.equal(exitBody.user.tenant_id, TENANT_A_ID);
      assert.equal(exitBody.user.impersonating_tenant, null);
    } finally {
      authClient.switchTenant = originalSwitch;
      authClient.refresh = originalRefresh;
      telemetryClient.emitAuditEventAsync = originalAudit;
      clearAllSessionsForTest();
    }
  });
});


describe('CRM Custom Fields RBAC & Client Bookings Summary', () => {
  it('blocks staff from mutating custom fields (403) while allowing GET and tenant/platform admins', async () => {
    const originalList = crmClient.listCustomFields;
    const originalCreate = crmClient.createCustomField;
    const originalUpdate = crmClient.updateCustomField;
    const originalDelete = crmClient.deleteCustomField;

    const sampleField = {
      id: '33333333-3333-4333-8333-333333333333',
      tenant_id: TENANT_A_ID,
      key: 'peso_kg',
      label: 'Peso (kg)',
      field_type: 'number' as const,
      options: [],
      placeholder: 'Ej: 65',
      is_required: false,
      sort_order: 0,
      created_at: '2026-12-03T00:00:00Z',
      updated_at: '2026-12-03T00:00:00Z',
    };

    crmClient.listCustomFields = async () => [sampleField];
    crmClient.createCustomField = async () => sampleField;
    crmClient.updateCustomField = async () => sampleField;
    crmClient.deleteCustomField = async () => undefined;

    try {
      const app = new Hono();
      app.use('/api/clients/*', requireAuth);
      app.route('/api/clients', clientsRoutes);

      const staffSession = await createSession({
        access_token: 'jwt-staff',
        refresh_token: 'rt-staff',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_expires_in: 86_400,
        user: {
          id: 'u-staff',
          email: 'staff@nutri.cl',
          full_name: 'Staff Nutri',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:member', 'crm:write'],
        },
      });
      const adminSession = await createSession({
        access_token: 'jwt-admin',
        refresh_token: 'rt-admin',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_expires_in: 86_400,
        user: {
          id: 'u-admin',
          email: 'admin@nutri.cl',
          full_name: 'Admin Nutri',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:admin'],
        },
      });

      const staffCookie = `${config.SESSION_COOKIE_NAME}=${staffSession.id}`;
      const adminCookie = `${config.SESSION_COOKIE_NAME}=${adminSession.id}`;

      // Staff CAN read custom field definitions
      const getStaff = await app.request('/api/clients/custom-fields', {
        headers: { Cookie: staffCookie },
      });
      assert.equal(getStaff.status, 200);

      // Staff CANNOT create, edit or delete custom field definitions
      const postStaff = await app.request('/api/clients/custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ label: 'Peso', field_type: 'number' }),
      });
      assert.equal(postStaff.status, 403);

      const patchStaff = await app.request(`/api/clients/custom-fields/${sampleField.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ label: 'Peso actual' }),
      });
      assert.equal(patchStaff.status, 403);

      const deleteStaff = await app.request(`/api/clients/custom-fields/${sampleField.id}`, {
        method: 'DELETE',
        headers: { Cookie: staffCookie },
      });
      assert.equal(deleteStaff.status, 403);

      // Admin CAN create, edit, delete; select without options returns 400
      const badSelect = await app.request('/api/clients/custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ label: 'Plan', field_type: 'select', options: [] }),
      });
      assert.equal(badSelect.status, 400);

      const postAdmin = await app.request('/api/clients/custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ label: 'Peso (kg)', field_type: 'number' }),
      });
      assert.equal(postAdmin.status, 201);

      const patchAdmin = await app.request(`/api/clients/custom-fields/${sampleField.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ label: 'Peso actual (kg)' }),
      });
      assert.equal(patchAdmin.status, 200);

      const deleteAdmin = await app.request(`/api/clients/custom-fields/${sampleField.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(deleteAdmin.status, 200);
    } finally {
      crmClient.listCustomFields = originalList;
      crmClient.createCustomField = originalCreate;
      crmClient.updateCustomField = originalUpdate;
      crmClient.deleteCustomField = originalDelete;
      clearAllSessionsForTest();
    }
  });

  it('computes compact client booking summary (completed / no_show / upcoming) via BFF', async () => {
    const originalSearch = bookingsClient.searchBookings;
    const originalCalendars = eventsClient.listCalendars;

    const futureIso = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const pastIso = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const clientId = '44444444-4444-4444-8444-444444444444';
    const calId = '55555555-5555-4555-8555-555555555555';

    bookingsClient.searchBookings = async () => ({
      success: true,
      data: [
        {
          id: 'b-1',
          tenant_id: TENANT_A_ID,
          booking_code: 'BK-1',
          client_id: clientId,
          calendar_id: calId,
          event_id: null,
          starts_at: futureIso,
          ends_at: futureIso,
          timezone: 'America/Santiago',
          status: 'SCHEDULED',
          items: [
            {
              id: 'i-1',
              tenant_id: TENANT_A_ID,
              booking_id: 'b-1',
              catalog_item_id: 'c-1',
              variant_id: null,
              name_snapshot: 'Masaje',
              sku_snapshot: null,
              quantity: 1,
              unit_price_snapshot: 30000,
              tax_rate_bps: 1900,
              tax_included: true,
              duration_minutes_snapshot: 60,
              buffer_minutes_snapshot: 0,
              line_subtotal: 25210,
              line_tax: 4790,
              line_total: 30000,
              metadata: {},
              created_at: pastIso,
            },
          ],
          subtotal: 30000,
          tax_total: 0,
          total_price: 30000,
          total_duration_minutes: 60,
          currency: 'CLP',
          notes: null,
          cancellation_reason: null,
          cancelled_at: null,
          completed_at: null,
          metadata: {},
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: 'b-2',
          tenant_id: TENANT_A_ID,
          booking_code: 'BK-2',
          client_id: clientId,
          calendar_id: calId,
          event_id: null,
          starts_at: pastIso,
          ends_at: pastIso,
          timezone: 'America/Santiago',
          status: 'COMPLETED',
          items: [],
          subtotal: 25000,
          tax_total: 0,
          total_price: 25000,
          total_duration_minutes: 45,
          currency: 'CLP',
          notes: null,
          cancellation_reason: null,
          cancelled_at: null,
          completed_at: pastIso,
          metadata: {},
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: 'b-3',
          tenant_id: TENANT_A_ID,
          booking_code: 'BK-3',
          client_id: clientId,
          calendar_id: calId,
          event_id: null,
          starts_at: pastIso,
          ends_at: pastIso,
          timezone: 'America/Santiago',
          status: 'NO_SHOW',
          items: [],
          subtotal: 25000,
          tax_total: 0,
          total_price: 25000,
          total_duration_minutes: 45,
          currency: 'CLP',
          notes: null,
          cancellation_reason: null,
          cancelled_at: null,
          completed_at: null,
          metadata: {},
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      pagination: {
        page: 1,
        limit: 50,
        total_items: 3,
        total_pages: 1,
        has_next_page: false,
        has_prev_page: false,
      },
      timestamp: pastIso,
    });
    eventsClient.listCalendars = async () => [
      {
        id: calId,
        tenant_id: TENANT_A_ID,
        name: 'Box 1',
        timezone: 'America/Santiago',
        allow_overlaps: false,
        is_public: false,
        owner_user_id: null,
        is_web_default: false,
        public_label: null,
        contact_phone: null,
        display_order: 0,
        working_hours: {},
        created_at: pastIso,
        updated_at: pastIso,
        deleted_at: null,
      },
    ];

    try {
      const app = new Hono();
      app.use('/api/clients/*', requireAuth);
      app.route('/api/clients', clientsRoutes);

      const session = await createSession({
        access_token: 'jwt-staff',
        refresh_token: 'rt-staff',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_expires_in: 86_400,
        user: {
          id: 'u-staff',
          email: 'staff@nutri.cl',
          full_name: 'Staff',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:member', 'crm:read', 'bookings:read', 'events:read'],
        },
      });

      const res = await app.request(`/api/clients/${clientId}/bookings`, {
        headers: { Cookie: `${config.SESSION_COOKIE_NAME}=${session.id}` },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        data: {
          summary: { total: number; completed: number; no_show: number; upcoming: number };
          upcoming: Array<{ id: string; calendar_name: string | null }>;
          recent: Array<{ id: string }>;
        };
      };
      assert.equal(body.data.summary.total, 3);
      assert.equal(body.data.summary.completed, 1);
      assert.equal(body.data.summary.no_show, 1);
      assert.equal(body.data.summary.upcoming, 1);
      assert.equal(body.data.upcoming[0]?.calendar_name, 'Box 1');
      assert.equal(body.data.recent.length, 2);
    } finally {
      bookingsClient.searchBookings = originalSearch;
      eventsClient.listCalendars = originalCalendars;
      clearAllSessionsForTest();
    }
  });
});


describe('CRM Client Tags Catalog RBAC', () => {
  it('blocks staff from mutating tags (403) while allowing GET and tenant/platform admins', async () => {
    const originalList = crmClient.listTags;
    const originalCreate = crmClient.createTag;
    const originalUpdate = crmClient.updateTag;
    const originalDelete = crmClient.deleteTag;

    const sampleTag = {
      id: '66666666-6666-4666-8666-666666666666',
      tenant_id: TENANT_A_ID,
      name: 'VIP',
      tone: 'amber' as const,
      created_at: '2026-12-03T00:00:00Z',
      updated_at: '2026-12-03T00:00:00Z',
    };

    crmClient.listTags = async () => [sampleTag];
    crmClient.createTag = async () => sampleTag;
    crmClient.updateTag = async () => sampleTag;
    crmClient.deleteTag = async () => undefined;

    try {
      const app = new Hono();
      app.use('/api/clients/*', requireAuth);
      app.route('/api/clients', clientsRoutes);

      const staffSession = await createSession({
        access_token: 'jwt-staff',
        refresh_token: 'rt-staff',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_expires_in: 86_400,
        user: {
          id: 'u-staff',
          email: 'staff@nutri.cl',
          full_name: 'Staff Nutri',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:member', 'crm:write'],
        },
      });
      const adminSession = await createSession({
        access_token: 'jwt-admin',
        refresh_token: 'rt-admin',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_expires_in: 86_400,
        user: {
          id: 'u-admin',
          email: 'admin@nutri.cl',
          full_name: 'Admin Nutri',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:admin'],
        },
      });

      const staffCookie = `${config.SESSION_COOKIE_NAME}=${staffSession.id}`;
      const adminCookie = `${config.SESSION_COOKIE_NAME}=${adminSession.id}`;

      const getStaff = await app.request('/api/clients/tags', {
        headers: { Cookie: staffCookie },
      });
      assert.equal(getStaff.status, 200);

      const postStaff = await app.request('/api/clients/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ name: 'VIP', tone: 'amber' }),
      });
      assert.equal(postStaff.status, 403);

      const patchStaff = await app.request(`/api/clients/tags/${sampleTag.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ name: 'Cliente VIP' }),
      });
      assert.equal(patchStaff.status, 403);

      const deleteStaff = await app.request(`/api/clients/tags/${sampleTag.id}`, {
        method: 'DELETE',
        headers: { Cookie: staffCookie },
      });
      assert.equal(deleteStaff.status, 403);

      // Admin succeeds; name > 40 chars rejected with 400
      const tooLong = await app.request('/api/clients/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'a'.repeat(41) }),
      });
      assert.equal(tooLong.status, 400);

      const postAdmin = await app.request('/api/clients/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'VIP', tone: 'amber' }),
      });
      assert.equal(postAdmin.status, 201);

      const patchAdmin = await app.request(`/api/clients/tags/${sampleTag.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'Cliente VIP', tone: 'green' }),
      });
      assert.equal(patchAdmin.status, 200);

      const deleteAdmin = await app.request(`/api/clients/tags/${sampleTag.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(deleteAdmin.status, 200);
    } finally {
      crmClient.listTags = originalList;
      crmClient.createTag = originalCreate;
      crmClient.updateTag = originalUpdate;
      crmClient.deleteTag = originalDelete;
      clearAllSessionsForTest();
    }
  });
});

describe('[BFF-MOD] 1 API : N Commercial Modules (blog vs site_sections), Granular Scopes & Legacy Fallback', () => {
  it('applies legacy features.content fallback and respects explicit blog / site_sections overrides', () => {
    const legacyOff = mergeTenantConfigWithDefaults({ features: { content: false } });
    assert.equal(legacyOff.features.blog, false);
    assert.equal(legacyOff.features.site_sections, false);
    assert.equal(legacyOff.features.crm, true);

    const legacyOn = mergeTenantConfigWithDefaults({ features: { content: true } });
    assert.equal(legacyOn.features.blog, true);
    assert.equal(legacyOn.features.site_sections, true);

    const split = mergeTenantConfigWithDefaults({
      features: { content: false, blog: false, site_sections: true },
    });
    assert.equal(split.features.blog, false);
    assert.equal(split.features.site_sections, true);

    const empty = mergeTenantConfigWithDefaults({});
    assert.equal(empty.features.blog, true);
    assert.equal(empty.features.site_sections, true);
  });

  it('enforces requireFeature (403 MODULE_DISABLED) and granular blog vs sections scopes', async () => {
    const originalSearchArticles = contentClient.searchArticles;
    const originalListSections = contentClient.listSections;
    const originalCreateWebhook = contentClient.createWebhook;

    contentClient.searchArticles = async () => ({
      success: true,
      data: [],
      pagination: {
        page: 1,
        limit: 20,
        total_items: 0,
        total_pages: 0,
        has_next_page: false,
        has_prev_page: false,
      },
      timestamp: new Date().toISOString(),
    });
    contentClient.listSections = async () => [];
    contentClient.createWebhook = async () => ({
      id: TENANT_A_ID,
      tenant_id: TENANT_A_ID,
      name: 'Hook',
      target_url: 'https://api.cloudflare.com/deploy',
      events: ['section.published'],
      is_active: true,
      trigger_mode: 'DEBOUNCED',
      cooldown_seconds: 300,
      has_pending_changes: false,
      pending_changes_count: 0,
      pending_since: null,
      last_triggered_at: null,
      last_status_code: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });

    function mountContentWithContext(roles: string[], features: string[]) {
      const app = new Hono();
      app.use('/api/content/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('actorId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('features' as never, features as never);
        c.set('authorization' as never, 'Bearer jwt' as never);
        await next();
      });
      app.route('/api/content', contentRoutes);
      return app;
    }

    try {
      // 1. tenant:admin with blog=false, site_sections=true -> 403 MODULE_DISABLED on /articles, 200 on /sections
      const sectionsOnlyApp = mountContentWithContext(['tenant:admin'], ['site_sections', 'crm']);
      const articlesRes = await sectionsOnlyApp.request('/api/content/articles');
      assert.equal(articlesRes.status, 403);
      const articlesBody = (await articlesRes.json()) as { code?: string };
      assert.equal(articlesBody.code, 'MODULE_DISABLED');

      const sectionsRes = await sectionsOnlyApp.request('/api/content/sections');
      assert.equal(sectionsRes.status, 200);

      // Webhooks reject article.* when blog is disabled, allow section.*
      const badHookRes = await sectionsOnlyApp.request('/api/content/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'CF',
          target_url: 'https://api.cloudflare.com/deploy',
          events: ['article.published'],
        }),
      });
      assert.equal(badHookRes.status, 403);
      const badHookBody = (await badHookRes.json()) as { code?: string };
      assert.equal(badHookBody.code, 'MODULE_DISABLED');

      const okHookRes = await sectionsOnlyApp.request('/api/content/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'CF',
          target_url: 'https://api.cloudflare.com/deploy',
          events: ['section.published'],
        }),
      });
      assert.equal(okHookRes.status, 201);

      // 2. Collaborator with only content:blog:read -> 200 on /articles, 403 FORBIDDEN on /sections
      const blogOnlyMemberApp = mountContentWithContext(
        ['tenant:member', 'content:blog:read'],
        ['blog', 'site_sections'],
      );
      const memberArticles = await blogOnlyMemberApp.request('/api/content/articles');
      assert.equal(memberArticles.status, 200);
      const memberSections = await blogOnlyMemberApp.request('/api/content/sections');
      assert.equal(memberSections.status, 403);
      const memberSectionsBody = (await memberSections.json()) as { code?: string };
      assert.equal(memberSectionsBody.code, 'FORBIDDEN');

      // 3. tenant:admin blocked from modifying features.blog / features.site_sections in PATCH /api/settings
      const settingsApp = new Hono();
      settingsApp.use('/api/settings*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, ['tenant:admin'] as never);
        c.set('authorization' as never, 'Bearer jwt' as never);
        c.set('authMethod' as never, 'bearer' as never);
        await next();
      });
      settingsApp.route('/api/settings', settingsRoutes);
      const patchFeatRes = await settingsApp.request('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ features: { blog: false, site_sections: true } }),
      });
      assert.equal(patchFeatRes.status, 403);
    } finally {
      contentClient.searchArticles = originalSearchArticles;
      contentClient.listSections = originalListSections;
      contentClient.createWebhook = originalCreateWebhook;
    }
  });
});

describe('Global Commercial Feature Guards & Tenant Lifecycle Webhooks (BFF)', () => {
  it('blocks /api/clients, /api/items, /api/bookings, /api/media, /api/telemetry with 403 MODULE_DISABLED when feature is disabled', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('features' as never, ['blog'] as never);
      c.set('authorization' as never, 'Bearer jwt' as never);
      c.set('authMethod' as never, 'bearer' as never);
      await next();
    });
    app.use('/api/clients', requireFeature('crm'));
    app.use('/api/clients/*', requireFeature('crm'));
    app.use('/api/items', requireFeature('catalog'));
    app.use('/api/items/*', requireFeature('catalog'));
    app.use('/api/bookings', requireFeature('bookings'));
    app.use('/api/bookings/*', requireFeature('bookings'));
    app.use('/api/media', requireFeature('media'));
    app.use('/api/media/*', requireFeature('media'));
    app.use('/api/telemetry', requireFeature('telemetry'));
    app.use('/api/telemetry/*', requireFeature('telemetry'));
    app.route('/api/clients', clientsRoutes);
    app.route('/api/items', itemsRoutes);
    app.route('/api/bookings', bookingsRoutes);
    app.route('/api/media', mediaRoutes);
    app.route('/api/telemetry', telemetryRoutes);

    for (const path of ['/api/clients', '/api/items', '/api/bookings', '/api/media', '/api/telemetry']) {
      const res = await app.request(path);
      assert.equal(res.status, 403, `Expected 403 on ${path}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'MODULE_DISABLED', `Expected MODULE_DISABLED on ${path}`);
    }
  });

  it('preserves upstreamCode MODULE_DISABLED in UpstreamApiError from ServiceHttpClient', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          code: 'MODULE_DISABLED',
          message: 'El módulo "catalog" no está activo para este negocio.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const client = new ServiceHttpClient({
      serviceName: 'catalog-api',
      baseUrl: 'http://localhost:8083',
    });

    await assert.rejects(
      () => client.requestData('GET', '/v1/items'),
      (err: unknown) => {
        assert.ok(err instanceof UpstreamApiError);
        assert.equal(err.status, 403);
        assert.equal(err.upstreamCode, 'MODULE_DISABLED');
        return true;
      },
    );
  });

  it('enforces platform:admin RBAC, UUID and DEBOUNCED/MANUAL (>=70s) validation on /api/platform/tenants/:id/webhooks', async () => {
    const mountPlatform = (roles: string[]) => {
      const app = new Hono();
      app.use('/api/platform/tenants/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('authorization' as never, 'Bearer jwt' as never);
        c.set('authMethod' as never, 'bearer' as never);
        await next();
      });
      app.route('/api/platform/tenants', platformTenantsRoutes);
      return app;
    };

    // 1. tenant:admin gets 403 FORBIDDEN
    const tenantAdminApp = mountPlatform(['tenant:admin']);
    const forbiddenRes = await tenantAdminApp.request(
      `/api/platform/tenants/${TENANT_B_ID}/webhooks`,
    );
    assert.equal(forbiddenRes.status, 403);

    // 2. platform:admin with invalid UUID gets 422
    const platformApp = mountPlatform(['platform:admin']);
    const badUuidRes = await platformApp.request('/api/platform/tenants/not-a-uuid/webhooks');
    assert.equal(badUuidRes.status, 422);

    // 3. platform:admin rejects IMMEDIATE trigger_mode with 422
    const badModeRes = await platformApp.request(
      `/api/platform/tenants/${TENANT_B_ID}/webhooks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Immediate Hook',
          target_url: 'https://api.cloudflare.com/deploy',
          events: ['tenant.features.updated'],
          trigger_mode: 'IMMEDIATE',
          cooldown_seconds: 90,
        }),
      },
    );
    assert.equal(badModeRes.status, 422);

    // 4. platform:admin rejects cooldown_seconds < 70 with 422
    const badCooldownRes = await platformApp.request(
      `/api/platform/tenants/${TENANT_B_ID}/webhooks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Too Fast Hook',
          target_url: 'https://api.cloudflare.com/deploy',
          events: ['tenant.features.updated'],
          trigger_mode: 'DEBOUNCED',
          cooldown_seconds: 60,
        }),
      },
    );
    assert.equal(badCooldownRes.status, 422);
  });
});

describe('Billing Routes, Platform Subscriptions, Suspension Webhooks & Notification Hook', () => {
  afterEach(() => {
    resetSubscriptionNotificationHook();
  });

  const mountBilling = (roles: string[], features?: string[]) => {
    const app = new Hono();
    app.use('/api/billing*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('features' as never, features as never);
      c.set('authorization' as never, 'Bearer jwt-billing' as never);
      c.set('authMethod' as never, 'bearer' as never);
      await next();
    });
    app.use('/api/billing', requireFeature('billing'));
    app.use('/api/billing/*', requireFeature('billing'));
    app.route('/api/billing', billingRoutes);
    return app;
  };

  const mountPlatform = (roles: string[]) => {
    const app = new Hono();
    app.use('/api/platform/tenants/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('authorization' as never, 'Bearer jwt-platform' as never);
      c.set('authMethod' as never, 'bearer' as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);
    return app;
  };

  it('blocks /api/billing/* with 403 MODULE_DISABLED when billing feature is disabled', async () => {
    const app = mountBilling(['tenant:admin'], ['crm', 'catalog']);
    const res = await app.request('/api/billing/plans');
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'MODULE_DISABLED');
  });

  it('rejects non-platform:admin (tenant:admin & staff) with 403 on platform subscription and suspension webhook routes', async () => {
    for (const roles of [['tenant:admin'], ['tenant:member', 'billing:write']]) {
      const app = mountPlatform(roles);

      const getSub = await app.request(`/api/platform/tenants/${TENANT_B_ID}/subscription`);
      assert.equal(getSub.status, 403);

      const listHooks = await app.request(`/api/platform/tenants/${TENANT_B_ID}/billing-webhooks`);
      assert.equal(listHooks.status, 403);

      const testHook = await app.request(
        `/api/platform/tenants/${TENANT_B_ID}/billing-webhooks/${TENANT_A_ID}/test`,
        { method: 'POST' },
      );
      assert.equal(testHook.status, 403);
    }
  });

  it('returns 422 on invalid UUIDs in billing and platform billing routes', async () => {
    const billingApp = mountBilling(['tenant:admin'], ['billing']);
    const badInvoice = await billingApp.request('/api/billing/invoices/not-a-uuid/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'MANUAL' }),
    });
    assert.equal(badInvoice.status, 422);

    const badRefund = await billingApp.request('/api/billing/payments/not-a-uuid/refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badRefund.status, 422);

    const platformApp = mountPlatform(['platform:admin']);
    const badSub = await platformApp.request('/api/platform/tenants/not-a-uuid/subscription');
    assert.equal(badSub.status, 422);

    const badWebhook = await platformApp.request(
      `/api/platform/tenants/${TENANT_B_ID}/billing-webhooks/not-a-uuid/test`,
      { method: 'POST' },
    );
    assert.equal(badWebhook.status, 422);
  });

  it('keeps SubscriptionNotificationHook strictly non-blocking when an adapter throws', async () => {
    let hookInvoked = 0;
    setSubscriptionNotificationHook({
      name: 'failing-email-adapter',
      async notify() {
        hookInvoked += 1;
        throw new Error('SMTP/email-api temporarily unavailable');
      },
    });

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            id: TENANT_A_ID,
            tenant_id: TENANT_B_ID,
            plan_code: 'IKEDA-PRO',
            plan_name: 'Plan Pro',
            status: 'SUSPENDED',
            billing_interval: 'MONTH',
            interval_count: 1,
            amount: 49990,
            currency: 'CLP',
            minor_unit_decimals: 0,
            tax_rate_bps: 0,
            tax_included: true,
            gateway_provider: 'MANUAL',
            external_subscription_id: null,
            current_period_start: new Date().toISOString(),
            current_period_end: new Date().toISOString(),
            grace_period_ends_at: null,
            entitlements_snapshot: {},
            metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const platformApp = mountPlatform(['platform:admin']);
    const res = await platformApp.request(
      `/api/platform/tenants/${TENANT_B_ID}/subscription/${TENANT_A_ID}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      },
    );
    assert.equal(res.status, 200);
    assert.equal(hookInvoked, 1);
  });

  it('enforces platform:admin on /api/platform/billing/overview and tenant:admin + non-MANUAL on /api/my-plan', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const mountWithRoles = (roles: string[]) => {
      const app = new Hono();
      app.use('*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer phase1-test-jwt' as never);
        await next();
      });
      app.route('/api/platform/billing', platformBillingRoutes);
      app.route('/api/my-plan', myPlanRoutes);
      return app;
    };

    const tenantAdminApp = mountWithRoles(['tenant:admin']);
    const staffApp = mountWithRoles(['tenant:member']);

    // tenant:admin and staff cannot access global platform billing overview
    assert.equal((await tenantAdminApp.request('/api/platform/billing/overview')).status, 403);
    assert.equal((await staffApp.request('/api/platform/billing/overview')).status, 403);

    // staff cannot access /api/my-plan or initiate checkout
    assert.equal((await staffApp.request('/api/my-plan')).status, 403);
    assert.equal(
      (
        await staffApp.request('/api/my-plan/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'MERCADOPAGO' }),
        })
      ).status,
      403,
    );

    // tenant:admin cannot use MANUAL in self-service /api/my-plan/checkout (422)
    assert.equal(
      (
        await tenantAdminApp.request('/api/my-plan/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'MANUAL' }),
        })
      ).status,
      422,
    );

    assert.equal(fetchCalled, false);
  });

  it('enforces RBAC and online-only validation on Phase 2 auto-recurring endpoints', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    const mountAll = (roles: string[]) => {
      const app = new Hono();
      app.use('*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer phase2-test-jwt' as never);
        await next();
      });
      app.route('/api/my-plan', myPlanRoutes);
      app.route('/api/platform/tenants', platformTenantsRoutes);
      return app;
    };

    const staffApp = mountAll(['tenant:member']);
    const tenantAdminApp = mountAll(['tenant:admin']);
    const platformAdminApp = mountAll(['platform:admin']);

    // staff cannot setup or cancel self-service auto-recurring (403)
    assert.equal(
      (
        await staffApp.request('/api/my-plan/recurring', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'MERCADOPAGO' }),
        })
      ).status,
      403,
    );
    assert.equal(
      (await staffApp.request('/api/my-plan/recurring', { method: 'DELETE' })).status,
      403,
    );

    // tenant:admin cannot pass MANUAL to /api/my-plan/recurring (422)
    assert.equal(
      (
        await tenantAdminApp.request('/api/my-plan/recurring', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'MANUAL' }),
        })
      ).status,
      422,
    );

    // tenant:admin and staff cannot manage platform tenant auto-recurring (403)
    assert.equal(
      (
        await tenantAdminApp.request(
          `/api/platform/tenants/${TENANT_B_ID}/subscription/${TENANT_A_ID}/recurring`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: 'MERCADOPAGO' }),
          },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await tenantAdminApp.request(
          `/api/platform/tenants/${TENANT_B_ID}/subscription/${TENANT_A_ID}/recurring`,
          { method: 'DELETE' },
        )
      ).status,
      403,
    );

    // platform:admin cannot pass MANUAL to platform recurring setup (422)
    assert.equal(
      (
        await platformAdminApp.request(
          `/api/platform/tenants/${TENANT_B_ID}/subscription/${TENANT_A_ID}/recurring`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: 'MANUAL' }),
          },
        )
      ).status,
      422,
    );

    assert.equal(fetchCalled, false);
  });

  it('auto-injects server-trusted back_url and checkout return URLs when omitted by client', async () => {
    const capturedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const origEmit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = (() => {}) as typeof telemetryClient.emitAuditEventAsync;

    try {
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        capturedBodies.push({ url, body });

        if (url.includes('/recurring')) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                subscription: {
                  id: TENANT_A_ID,
                  gateway_provider: 'MERCADOPAGO',
                  billing_mode: 'INVOICE',
                },
                external_subscription_id: 'pre_123',
                checkout_url:
                  'https://www.mercadopago.cl/subscriptions/checkout?preapproval_id=pre_123',
                status: 'pending',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response(
          JSON.stringify({
            success: true,
            data: {
              subscription: { id: TENANT_A_ID },
              invoice: {
                id: TENANT_B_ID,
                invoice_number: 'INV-1',
                total_amount: 15000,
                currency: 'CLP',
              },
              transaction: {
                gateway_provider: 'MERCADOPAGO',
                checkout_url: 'https://mp.test/pay',
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const app = new Hono();
      app.use('/api/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, ['tenant:admin'] as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer admin-jwt' as never);
        await next();
      });
      app.route('/api/my-plan', myPlanRoutes);

      const recRes = await app.request('/api/my-plan/recurring', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'MERCADOPAGO', payer_email: 'cliente@example.com' }),
      });
      assert.equal(recRes.status, 201);

      const chkRes = await app.request('/api/my-plan/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'MERCADOPAGO' }),
      });
      assert.equal(chkRes.status, 201);

      assert.equal(capturedBodies.length, 2);
      assert.ok(
        typeof capturedBodies[0]?.body.back_url === 'string' &&
          capturedBodies[0].body.back_url.endsWith('/?billing=recurring_return'),
      );
      assert.ok(
        typeof capturedBodies[1]?.body.success_url === 'string' &&
          capturedBodies[1].body.success_url.endsWith('/?billing=success'),
      );
      assert.ok(
        typeof capturedBodies[1]?.body.failure_url === 'string' &&
          capturedBodies[1].body.failure_url.endsWith('/?billing=failure'),
      );
      assert.ok(
        typeof capturedBodies[1]?.body.pending_url === 'string' &&
          capturedBodies[1].body.pending_url.endsWith('/?billing=pending'),
      );
    } finally {
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });
});


describe('[BFF-25] Audit Hardening — Billing Scopes, Branding Media Delete & SaaS Invoice Strip', () => {
  it('allows tenant:admin to delegate billing:* scopes to API keys and staff users', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer admin-jwt' as never);
      await next();
    });
    app.route('/api/identity', identityRoutes);

    const captured: { body: Record<string, unknown> | null } = { body: null };
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      captured.body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            id: '55555555-5555-4555-8555-555555555555',
            name: 'Billing Key',
            key_prefix: 'ik_live_1234',
            scopes: ['billing:read', 'billing:write'],
            is_active: true,
            created_at: new Date().toISOString(),
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await app.request('/api/identity/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Billing Key',
        scopes: ['billing:read', 'billing:write', 'billing:refund', 'billing:gateways:write'],
      }),
    });

    assert.equal(res.status, 201);
    assert.deepEqual(captured.body?.scopes, [
      'billing:read',
      'billing:write',
      'billing:refund',
      'billing:gateways:write',
    ]);
  });

  it('blocks non-admin with media:delete from deleting branding assets', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:member', 'media:delete'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer staff-jwt' as never);
      await next();
    });
    app.route('/api/media', mediaRoutes);

    const ASSET_ID = '66666666-6666-4666-8666-666666666666';
    let deleteCalled = false;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deleteCalled = true;
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: { id: ASSET_ID, context: 'branding', file_name: 'logo.png' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await app.request(`/api/media/${ASSET_ID}`, { method: 'DELETE' });
    assert.equal(res.status, 403);
    assert.equal(deleteCalled, false);
  });

  it('strips platform_subscription_id and platform_subscription_tenant_id on POST /api/billing/invoices', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['tenant:admin', 'billing:write'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer admin-jwt' as never);
      await next();
    });
    app.route('/api/billing', billingRoutes);

    const captured: { body: Record<string, unknown> | null } = { body: null };
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      captured.body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      return new Response(
        JSON.stringify({
          success: true,
          data: { id: '77777777-7777-4777-8777-777777777777', status: 'OPEN' },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await app.request('/api/billing/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform_subscription_id: '88888888-8888-4888-8888-888888888888',
        metadata: { platform_subscription_tenant_id: TENANT_B_ID, safe_key: 'ok' },
        items: [{ description_snapshot: 'Test', quantity: 1, unit_price_snapshot: 0 }],
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(captured.body?.platform_subscription_id, undefined);
    assert.equal(
      (captured.body?.metadata as Record<string, unknown>)?.platform_subscription_tenant_id,
      undefined,
    );
    assert.equal((captured.body?.metadata as Record<string, unknown>)?.safe_key, 'ok');
  });
});


describe('[BFF-26] Automated SaaS Billing — Signed Webhook Sync & Onboarding Initial Subscription', () => {
  const WEBHOOK_SECRET = 'test-ikeda-outbound-webhook-secret-32-chars';

  function signPayload(secret: string, timestamp: number, body: string): string {
    const sig = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    return `t=${timestamp},v1=${sig}`;
  }

  it('rejects unsigned, tampered, or stale (>5m) requests on POST /internal/webhooks/billing', async () => {
    let patched = false;
    const app = new Hono();
    app.route(
      '/internal/webhooks',
      createInternalBillingWebhookRoutes({
        getSecret: () => WEBHOOK_SECRET,
        getPlatformAdminApiKey: () => 'ik_live_platform_admin_test',
        getProtectedTenantId: () => TENANT_A_ID,
        patchTenantSuspension: async () => {
          patched = true;
        },
      }),
    );

    const body = JSON.stringify({
      event: 'platform.subscription.suspended',
      tenant_id: TENANT_B_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'SUSPENDED',
    });

    // Missing signature -> 401
    const rMissing = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(rMissing.status, 401);

    // Wrong secret -> 401
    const nowSec = Math.floor(Date.now() / 1000);
    const rTampered = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload('wrong-secret-00000000000000', nowSec, body),
      },
      body,
    });
    assert.equal(rTampered.status, 401);

    // Stale timestamp (> 5 min) -> 401
    const oldSec = nowSec - 600;
    const rStale = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(oldSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, oldSec, body),
      },
      body,
    });
    assert.equal(rStale.status, 401);
    assert.equal(patched, false);
  });

  it('synchronizes BILLING suspension reason (add/remove) on valid HMAC and protects collector tenant', async () => {
    const calls: Array<{
      tenantId: string;
      cmd: { add_suspension_reason: 'BILLING' } | { remove_suspension_reason: 'BILLING' };
    }> = [];
    const app = new Hono();
    app.route(
      '/internal/webhooks',
      createInternalBillingWebhookRoutes({
        getSecret: () => WEBHOOK_SECRET,
        getPlatformAdminApiKey: () => 'ik_live_platform_admin_test',
        getProtectedTenantId: () => TENANT_A_ID,
        patchTenantSuspension: async (tenantId, cmd) => {
          calls.push({ tenantId, cmd });
        },
      }),
    );

    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Protected platform tenant is NEVER auto-suspended
    const protectedBody = JSON.stringify({
      event: 'platform.subscription.suspended',
      tenant_id: TENANT_A_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'SUSPENDED',
    });
    const rProt = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, nowSec, protectedBody),
      },
      body: protectedBody,
    });
    assert.equal(rProt.status, 200);
    const protJson = (await rProt.json()) as { handled: boolean; reason: string };
    assert.equal(protJson.handled, false);
    assert.equal(protJson.reason, 'protected_platform_tenant');
    assert.equal(calls.length, 0);

    // 2. Customer tenant suspended -> identity-api PATCH status=SUSPENDED
    const suspendBody = JSON.stringify({
      event: 'platform.subscription.suspended',
      tenant_id: TENANT_B_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'SUSPENDED',
    });
    const rSusp = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, nowSec, suspendBody),
      },
      body: suspendBody,
    });
    assert.equal(rSusp.status, 200);

    // 3. Customer tenant reactivated -> identity-api PATCH status=ACTIVE
    const reactivateBody = JSON.stringify({
      event: 'platform.subscription.reactivated',
      tenant_id: TENANT_B_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'ACTIVE',
    });
    const rReact = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, nowSec, reactivateBody),
      },
      body: reactivateBody,
    });
    assert.equal(rReact.status, 200);

    // 4. Customer tenant canceled -> identity-api PATCH status=SUSPENDED (and protected tenant still guarded)
    const protectedCancelBody = JSON.stringify({
      event: 'platform.subscription.canceled',
      tenant_id: TENANT_A_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'CANCELED',
    });
    const rProtCancel = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, nowSec, protectedCancelBody),
      },
      body: protectedCancelBody,
    });
    assert.equal(rProtCancel.status, 200);
    const protCancelJson = (await rProtCancel.json()) as { handled: boolean; reason: string };
    assert.equal(protCancelJson.handled, false);
    assert.equal(protCancelJson.reason, 'protected_platform_tenant');

    const cancelBody = JSON.stringify({
      event: 'platform.subscription.canceled',
      tenant_id: TENANT_B_ID,
      subscription_id: '99999999-9999-4999-8999-999999999999',
      status: 'CANCELED',
    });
    const rCancel = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(nowSec),
        'X-Ikeda-Signature': signPayload(WEBHOOK_SECRET, nowSec, cancelBody),
      },
      body: cancelBody,
    });
    assert.equal(rCancel.status, 200);

    assert.deepEqual(calls, [
      { tenantId: TENANT_B_ID, cmd: { add_suspension_reason: 'BILLING' } },
      { tenantId: TENANT_B_ID, cmd: { remove_suspension_reason: 'BILLING' } },
      { tenantId: TENANT_B_ID, cmd: { add_suspension_reason: 'BILLING' } },
    ]);
  });

  it('PATCH /api/platform/tenants/:id/subscription/:subId syncs BILLING reason directly and respects protected collector tenant', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['platform:admin', 'tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer platform-jwt' as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);

    const identityPatches: Array<{ url: string; body: Record<string, unknown> }> = [];
    const originalFetch = globalThis.fetch;
    const originalProtected = config.PLATFORM_COLLECTOR_TENANT_ID;
    config.PLATFORM_COLLECTOR_TENANT_ID = TENANT_A_ID;

    const subId = '88888888-8888-4888-8888-888888888888';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const bodyJson = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes(`/v1/platform-subscriptions/${subId}`)) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: subId,
              tenant_id: bodyJson.target_tenant_id,
              plan_code: 'PRO',
              plan_name: 'Pro',
              status: bodyJson.status ?? 'SUSPENDED',
              current_period_end: new Date().toISOString(),
              grace_period_ends_at: null,
              amount: 29990,
              currency: 'CLP',
              minor_unit_decimals: 0,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/tenants/') && init?.method === 'PATCH') {
        identityPatches.push({ url, body: bodyJson });
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: TENANT_B_ID, slug: 'tenant-b', name: 'Tenant B', status: 'SUSPENDED', config: {} },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      // 1. Suspending customer tenant B directly adds BILLING reason in identity-api
      const rSuspend = await app.request(`/api/platform/tenants/${TENANT_B_ID}/subscription/${subId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      });
      assert.equal(rSuspend.status, 200);

      // 2. Reactivating customer tenant B directly removes BILLING reason in identity-api
      const rActivate = await app.request(`/api/platform/tenants/${TENANT_B_ID}/subscription/${subId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'ACTIVE' }),
      });
      assert.equal(rActivate.status, 200);

      // 3. Protected collector tenant A is NOT suspended in identity-api
      const rProtected = await app.request(`/api/platform/tenants/${TENANT_A_ID}/subscription/${subId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      });
      assert.equal(rProtected.status, 200);

      assert.equal(identityPatches.length, 2);
      assert.ok(identityPatches[0].url.endsWith(`/v1/tenants/${TENANT_B_ID}`));
      assert.deepEqual(identityPatches[0].body, { add_suspension_reason: 'BILLING' });
      assert.ok(identityPatches[1].url.endsWith(`/v1/tenants/${TENANT_B_ID}`));
      assert.deepEqual(identityPatches[1].body, { remove_suspension_reason: 'BILLING' });
    } finally {
      globalThis.fetch = originalFetch;
      config.PLATFORM_COLLECTOR_TENANT_ID = originalProtected;
    }
  });

  it('POST /api/platform/tenants/:id/subscription/:subId/checkout removes BILLING reason in identity-api when MANUAL payment settles as APPROVED+ACTIVE', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['platform:admin', 'tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer platform-jwt' as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);

    const subId = '44444444-4444-4444-8444-444444444444';
    const identityPatches: Array<{ url: string; body: Record<string, unknown> }> = [];
    let txStatus: 'APPROVED' | 'PENDING' = 'APPROVED';

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes(`/v1/platform-subscriptions/${subId}/checkout`) && method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              subscription: {
                id: subId,
                tenant_id: TENANT_B_ID,
                plan_code: 'PRO',
                plan_name: 'Plan Pro',
                status: txStatus === 'APPROVED' ? 'ACTIVE' : 'SUSPENDED',
                current_period_end: '2026-12-31T00:00:00Z',
                grace_period_ends_at: null,
                amount: 10000,
                currency: 'CLP',
                minor_unit_decimals: 0,
              },
              invoice: {
                id: '55555555-5555-4555-8555-555555555555',
                total_amount: 10000,
                currency: 'CLP',
                minor_unit_decimals: 0,
              },
              transaction: {
                id: '66666666-6666-4666-8666-666666666666',
                status: txStatus,
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/v1/tenants/${TENANT_B_ID}`) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        identityPatches.push({ url, body });
        return new Response(JSON.stringify({ success: true, data: { id: TENANT_B_ID } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      // 1. MANUAL payment approved immediately -> removes BILLING reason in identity-api
      txStatus = 'APPROVED';
      const rManual = await app.request(`/api/platform/tenants/${TENANT_B_ID}/subscription/${subId}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gateway_provider: 'MANUAL' }),
      });
      assert.equal(rManual.status, 201);
      assert.equal(identityPatches.length, 1);
      assert.deepEqual(identityPatches[0].body, { remove_suspension_reason: 'BILLING' });

      // 2. Gateway checkout still PENDING -> does NOT reactivate identity-api prematurely
      txStatus = 'PENDING';
      const rPending = await app.request(`/api/platform/tenants/${TENANT_B_ID}/subscription/${subId}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gateway_provider: 'MERCADOPAGO' }),
      });
      assert.equal(rPending.status, 201);
      assert.equal(identityPatches.length, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('creates optional initialSubscription strictly scoped to new tenant.id during POST /api/platform/tenants/onboard', async () => {
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, ['platform:admin', 'tenant:admin'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer platform-jwt' as never);
      await next();
    });
    app.route('/api/platform/tenants', platformTenantsRoutes);

    const NEW_TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const capturedSub: { body: Record<string, unknown> | null } = { body: null };

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/v1/tenants')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: NEW_TENANT_ID,
              slug: 'clinica-nueva',
              name: 'Clínica Nueva',
              status: 'ACTIVE',
              config: {},
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/platform-subscriptions')) {
        capturedSub.body = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : null;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              tenant_id: NEW_TENANT_ID,
              plan_code: 'IKEDA-PRO',
              plan_name: 'Plan Pro',
              status: 'TRIALING',
              amount: 29990,
              currency: 'CLP',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await app.request('/api/platform/tenants/onboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Clínica Nueva',
        slug: 'clinica-nueva',
        initialSubscription: {
          plan_code: 'IKEDA-PRO',
          plan_name: 'Plan Pro',
          status: 'TRIALING',
          amount: 29990,
          currency: 'CLP',
          trial_days: 14,
        },
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(capturedSub.body?.target_tenant_id, NEW_TENANT_ID);
    assert.equal(capturedSub.body?.plan_code, 'IKEDA-PRO');
    assert.equal(capturedSub.body?.amount, 29990);
  });
});

describe('[BFF-GALLERY] Gallery Commercial Module Security, RBAC & AppSec', () => {
  function mountGalleryApp(roles: string[], features: string[]) {
    const app = new Hono();
    app.use('/api/content/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('features' as never, features as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-gallery-jwt' as never);
      await next();
    });
    app.route('/api/content', contentRoutes);
    return app;
  }

  it('blocks /api/content/galleries with 403 MODULE_DISABLED when gallery feature is inactive', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    }) as typeof fetch;

    const app = mountGalleryApp(['tenant:admin'], ['blog', 'site_sections']);
    const res = await app.request('/api/content/galleries');
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, 'MODULE_DISABLED');
    assert.equal(fetchCalled, false);
  });

  it('enforces granular content:gallery:* RBAC and rejects unsafe URLs & invalid UUIDs with 422', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    // Reader cannot create or publish
    const readerApp = mountGalleryApp(['content:gallery:read'], ['gallery']);
    const createDenied = await readerApp.request('/api/content/galleries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test' }),
    });
    assert.equal(createDenied.status, 403);

    // Writer cannot publish or delete
    const writerApp = mountGalleryApp(['content:gallery:write'], ['gallery']);
    const validId = '550e8400-e29b-41d4-a716-446655440099';
    const pubDenied = await writerApp.request(`/api/content/galleries/${validId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'PUBLISHED' }),
    });
    assert.equal(pubDenied.status, 403);

    const delDenied = await writerApp.request(`/api/content/galleries/${validId}`, {
      method: 'DELETE',
    });
    assert.equal(delDenied.status, 403);

    // Unsafe URLs (javascript:, data:image/svg+xml) rejected with 422
    for (const badUrl of ['javascript:alert(1)', 'data:image/svg+xml,<svg/>']) {
      const badCover = await writerApp.request('/api/content/galleries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Bad', cover_image_url: badUrl }),
      });
      assert.equal(badCover.status, 422);

      const badItem = await writerApp.request(`/api/content/galleries/${validId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_url: badUrl }),
      });
      assert.equal(badItem.status, 422);
    }

    // Invalid UUID and duplicate reorder IDs rejected with 422
    const badUuid = await writerApp.request('/api/content/galleries/not-a-uuid');
    assert.equal(badUuid.status, 422);

    const dupReorder = await writerApp.request(`/api/content/galleries/${validId}/items/reorder`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_ids: [validId, validId] }),
    });
    assert.equal(dupReorder.status, 422);
    assert.equal(fetchCalled, false);
  });

  it('forwards only Bearer token (never X-Api-Key) to content-api for gallery requests', async () => {
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = mountGalleryApp(['content:gallery:read'], ['gallery']);
    const res = await app.request('/api/content/galleries');
    assert.equal(res.status, 200);
    const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
    assert.equal(capturedHeaders['Authorization'], 'Bearer user-gallery-jwt');
    assert.equal(headerKeysLower.includes('x-api-key'), false);
  });

  it('validates items/batch limits (1..50), unsafe URLs in batch & SEO, and propagates gallery filters', async () => {
    let capturedUrl = '';
    globalThis.fetch = (async (url: unknown) => {
      capturedUrl = String(url);
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const writerApp = mountGalleryApp(['content:gallery:write'], ['gallery']);
    const validId = '550e8400-e29b-41d4-a716-446655440099';

    // 1. Rejects empty batch and >50 items with 422
    const emptyBatch = await writerApp.request(`/api/content/galleries/${validId}/items/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(emptyBatch.status, 422);

    const tooManyBatch = await writerApp.request(`/api/content/galleries/${validId}/items/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: Array.from({ length: 51 }, (_, i) => ({
          image_url: `https://cdn.example.com/p${i}.webp`,
        })),
      }),
    });
    assert.equal(tooManyBatch.status, 422);

    // 2. Rejects javascript: / data: URLs in batch and in seo.og_image_url / seo.canonical_url
    const badBatchUrl = await writerApp.request(`/api/content/galleries/${validId}/items/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ image_url: 'javascript:alert(1)' }],
      }),
    });
    assert.equal(badBatchUrl.status, 422);

    const badSeoOg = await writerApp.request('/api/content/galleries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Álbum SEO',
        seo: { og_image_url: 'data:image/svg+xml,<svg/>' },
      }),
    });
    assert.equal(badSeoOg.status, 422);

    const badSeoCanonical = await writerApp.request('/api/content/galleries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Álbum SEO',
        seo: { canonical_url: 'javascript:void(0)' },
      }),
    });
    assert.equal(badSeoCanonical.status, 422);

    // 3. Propagates category, tag, featured, year filters to content-api
    const filteredRes = await writerApp.request(
      '/api/content/galleries?status=PUBLISHED&category=Actos&tag=2026&featured=true&year=2026',
    );
    assert.equal(filteredRes.status, 200);
    assert.ok(capturedUrl.includes('category=Actos'));
    assert.ok(capturedUrl.includes('tag=2026'));
    assert.ok(capturedUrl.includes('featured=true'));
    assert.ok(capturedUrl.includes('year=2026'));
  });
});


describe('itemsRoutes — Structured Variants RBAC, Feature Guard, URL Validation & Zero X-Api-Key', () => {
  function mountItemsWithSession(session: {
    tenantId: string;
    roles: string[];
    features?: string[];
    authorization: string;
  }) {
    const app = new Hono();
    app.use('/api/items/*', async (c, next) => {
      c.set('tenantId' as never, session.tenantId as never);
      c.set('roles' as never, session.roles as never);
      c.set('features' as never, (session.features ?? ['catalog']) as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, session.authorization as never);
      await next();
    });
    app.use('/api/items/*', requireFeature('catalog'));
    app.route('/api/items', itemsRoutes);
    return app;
  }

  it('blocks /api/items/:id/variants with 403 MODULE_DISABLED when catalog feature is off', async () => {
    const app = mountItemsWithSession({
      tenantId: TENANT_A_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
      authorization: 'Bearer user-jwt',
    });

    const res = await app.request(`/api/items/${TENANT_A_ID}/variants`, {
      method: 'GET',
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, 'MODULE_DISABLED');
  });

  it('blocks POST/PATCH/DELETE /api/items/:id/variants with 403 for staff without catalog:write', async () => {
    const app = mountItemsWithSession({
      tenantId: TENANT_A_ID,
      roles: ['tenant:member', 'catalog:read'],
      features: ['catalog'],
      authorization: 'Bearer staff-jwt',
    });

    const resPost = await app.request(`/api/items/${TENANT_A_ID}/variants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Negro / M' }),
    });
    assert.equal(resPost.status, 403);

    const resPatch = await app.request(`/api/items/${TENANT_A_ID}/variants/${TENANT_B_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Negro / L' }),
    });
    assert.equal(resPatch.status, 403);

    const resDel = await app.request(`/api/items/${TENANT_A_ID}/variants/${TENANT_B_ID}`, {
      method: 'DELETE',
    });
    assert.equal(resDel.status, 403);
  });

  it('rejects invalid UUIDs and unsafe image_url schemes (javascript:, data:image/svg+xml) with 422', async () => {
    const app = mountItemsWithSession({
      tenantId: TENANT_A_ID,
      roles: ['tenant:admin'],
      features: ['catalog'],
      authorization: 'Bearer admin-jwt',
    });

    const badUuid = await app.request('/api/items/not-a-uuid/variants', { method: 'GET' });
    assert.equal(badUuid.status, 422);

    const badVarUuid = await app.request(`/api/items/${TENANT_A_ID}/variants/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'X' }),
    });
    assert.equal(badVarUuid.status, 422);

    for (const unsafeUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
    ]) {
      const res = await app.request(`/api/items/${TENANT_A_ID}/variants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Negro / M',
          image_url: unsafeUrl,
        }),
      });
      assert.equal(res.status, 422, `Expected 422 for unsafe image_url: ${unsafeUrl}`);
    }
  });

  it('forwards Bearer JWT without X-Api-Key and preserves explicit null fields on PATCH', async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};
    const originalAudit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = () => {};

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            id: TENANT_B_ID,
            tenant_id: TENANT_A_ID,
            item_id: TENANT_A_ID,
            name: 'Negro / M',
            sku: null,
            price_override: null,
            duration_override: null,
            attributes: { color: 'Negro', talla: 'M' },
            image_url: null,
            display_order: 1,
            is_active: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            deleted_at: null,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const app = mountItemsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        features: ['catalog'],
        authorization: 'Bearer user-session-jwt-variants',
      });

      const res = await app.request(`/api/items/${TENANT_A_ID}/variants/${TENANT_B_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: null,
          price_override: null,
          image_url: null,
          display_order: 1,
        }),
      });

      assert.equal(res.status, 200);
      const headerKeysLower = Object.keys(capturedHeaders).map((k) => k.toLowerCase());
      assert.equal(capturedHeaders['Authorization'], 'Bearer user-session-jwt-variants');
      assert.equal(headerKeysLower.includes('x-api-key'), false);
      assert.equal(capturedBody['sku'], null);
      assert.equal(capturedBody['price_override'], null);
      assert.equal(capturedBody['image_url'], null);
      assert.equal(capturedBody['display_order'], 1);
      assert.equal('name' in capturedBody, false);
    } finally {
      telemetryClient.emitAuditEventAsync = originalAudit;
    }
  });
});

describe('contentRoutes — Blog Tags RBAC (publish/admin required for create & delete)', () => {
  it('blocks staff with content:blog:write from POST/DELETE /api/content/tags with 403 while allowing GET', async () => {
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = new Hono();
    app.use('/api/content/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set(
        'roles' as never,
        ['tenant:member', 'content:blog:read', 'content:blog:write'] as never,
      );
      c.set('features' as never, ['blog'] as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer staff-blog-jwt' as never);
      await next();
    });
    app.route('/api/content', contentRoutes);

    const resPost = await app.request('/api/content/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Guías' }),
    });
    assert.equal(resPost.status, 403);

    const resDel = await app.request(`/api/content/tags/${TENANT_A_ID}`, {
      method: 'DELETE',
    });
    assert.equal(resDel.status, 403);
    assert.equal(fetchCount, 0);

    const resGet = await app.request('/api/content/tags');
    assert.equal(resGet.status, 200);
    assert.equal(fetchCount, 1);
  });

  it('allows tenant:admin, content:blog:publish, and legacy content:publish to POST /api/content/tags', async () => {
    for (const roles of [['tenant:admin'], ['content:blog:publish'], ['content:publish']]) {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              id: TENANT_B_ID,
              tenant_id: TENANT_A_ID,
              name: 'Guías',
              slug: 'guias',
              created_at: new Date().toISOString(),
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const app = new Hono();
      app.use('/api/content/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('features' as never, ['blog'] as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer publisher-blog-jwt' as never);
        await next();
      });
      app.route('/api/content', contentRoutes);

      const res = await app.request('/api/content/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Guías' }),
      });
      assert.equal(res.status, 201, `Expected 201 for roles ${roles.join(',')}`);
    }
  });
});

describe('Read-Only View-As Mode (P0 AppSec)', () => {
  const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const PLATFORM_ADMIN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const OTHER_PLATFORM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const OTHER_TENANT_ADMIN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const MEMBER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const INACTIVE_MEMBER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const MISSING_USER_ID = '12121212-1212-4212-8212-121212121212';

  function makeUnsignedJwt(payload: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.sig`;
  }

  function makeViewAsTestApp() {
    const app = new Hono();
    app.route('/auth', authRoutes);
    app.use('/api/*', requireAuth);
    app.use('/api/*', enforceReadOnlyViewAs);
    app.route('/api/clients', clientsRoutes);
    app.route('/api/items', itemsRoutes);
    app.route('/api/identity', identityRoutes);
    app.route('/api/telemetry', telemetryRoutes);
    app.route('/api/notifications', notificationsRoutes);
    return app;
  }

  const TENANT_USERS_FIXTURE = [
    {
      id: ADMIN_ID,
      tenant_id: TENANT_A_ID,
      email: 'admin@acme.test',
      full_name: 'Admin Principal',
      roles: ['tenant:admin'],
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: OTHER_TENANT_ADMIN_ID,
      tenant_id: TENANT_A_ID,
      email: 'admin2@acme.test',
      full_name: 'Segundo Admin',
      roles: ['tenant:admin'],
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: OTHER_PLATFORM_ID,
      tenant_id: TENANT_A_ID,
      email: 'super@ikeda.test',
      full_name: 'Super Admin',
      roles: ['platform:admin', 'tenant:admin'],
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: MEMBER_ID,
      tenant_id: TENANT_A_ID,
      email: 'staff@acme.test',
      full_name: 'Ana Colaboradora',
      roles: ['tenant:member', 'crm:write'],
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: INACTIVE_MEMBER_ID,
      tenant_id: TENANT_A_ID,
      email: 'inactive@acme.test',
      full_name: 'Usuario Inactivo',
      roles: ['tenant:member'],
      is_active: false,
      created_at: '2026-01-01T00:00:00.000Z',
    },
  ];

  afterEach(() => {
    clearAllSessionsForTest();
  });

  it('allows tenant:admin -> tenant:member, updates /auth/me, emits AUDIT with real actorId, and exits cleanly', async () => {
    const auditCalls: Array<{ payload: unknown; actorId?: string }> = [];
    const origEmit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = ((payload, ctx) => {
      auditCalls.push({ payload, actorId: ctx?.actorId });
    }) as typeof telemetryClient.emitAuditEventAsync;

    try {
      const token = makeUnsignedJwt({
        sub: ADMIN_ID,
        tenant_id: TENANT_A_ID,
        roles: ['tenant:admin'],
        features: ['crm', 'catalog', 'telemetry', 'notifications'],
        tenant_status: 'ACTIVE',
      });
      const session = await createSession({
        access_token: token,
        refresh_token: 'ref-admin',
        expires_in: 900,
        refresh_expires_in: 3600,
        token_type: 'Bearer',
        user: {
          id: ADMIN_ID,
          email: 'admin@acme.test',
          full_name: 'Admin Principal',
          tenant_id: TENANT_A_ID,
          roles: ['tenant:admin'],
          features: ['crm', 'catalog', 'telemetry', 'notifications'],
          tenant_status: 'ACTIVE',
        },
      });

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/v1/users')) {
          return new Response(JSON.stringify({ success: true, data: TENANT_USERS_FIXTURE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true, data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const app = makeViewAsTestApp();
      const cookieHeader = `${config.SESSION_COOKIE_NAME}=${session.id}`;

      // Activate viewAs
      const startRes = await app.request('/auth/view-as', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ user_id: MEMBER_ID }),
      });
      assert.equal(startRes.status, 200);
      const startBody = (await startRes.json()) as {
        user: { id: string; roles: string[] };
        viewAs: { active: boolean; targetUser: { id: string; fullName: string } } | null;
        realUser: { id: string; roles: string[] } | null;
      };
      assert.equal(startBody.user.id, MEMBER_ID);
      assert.deepEqual(startBody.user.roles, ['tenant:member', 'crm:write']);
      assert.equal(startBody.viewAs?.active, true);
      assert.equal(startBody.viewAs?.targetUser.fullName, 'Ana Colaboradora');
      assert.equal(startBody.realUser?.id, ADMIN_ID);

      // Chained viewAs rejected with 409
      const chainedRes = await app.request('/auth/view-as', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ user_id: MEMBER_ID }),
      });
      assert.equal(chainedRes.status, 409);

      // GET /auth/me reflects active viewAs
      const meRes = await app.request('/auth/me', { headers: { Cookie: cookieHeader } });
      assert.equal(meRes.status, 200);
      const meBody = (await meRes.json()) as { user: { id: string }; viewAs: { active: boolean } | null };
      assert.equal(meBody.user.id, MEMBER_ID);
      assert.equal(meBody.viewAs?.active, true);

      // Exit viewAs restores real admin
      const stopRes = await app.request('/auth/view-as', {
        method: 'DELETE',
        headers: { Cookie: cookieHeader },
      });
      assert.equal(stopRes.status, 200);
      const stopBody = (await stopRes.json()) as {
        user: { id: string; roles: string[] };
        viewAs: null;
        realUser: null;
      };
      assert.equal(stopBody.user.id, ADMIN_ID);
      assert.deepEqual(stopBody.user.roles, ['tenant:admin']);
      assert.equal(stopBody.viewAs, null);
      assert.equal(stopBody.realUser, null);

      assert.equal(auditCalls.length, 2);
      assert.equal(auditCalls[0]?.actorId, ADMIN_ID);
      assert.equal((auditCalls[0]?.payload as { event_name: string }).event_name, 'auth.view_as.started');
      assert.equal(auditCalls[1]?.actorId, ADMIN_ID);
      assert.equal((auditCalls[1]?.payload as { event_name: string }).event_name, 'auth.view_as.stopped');
    } finally {
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });

  it('allows platform:admin -> tenant:admin and platform:admin -> tenant:member', async () => {
    const token = makeUnsignedJwt({
      sub: PLATFORM_ADMIN_ID,
      tenant_id: TENANT_A_ID,
      roles: ['platform:admin', 'tenant:admin'],
      features: ['crm'],
    });
    const session = await createSession({
      access_token: token,
      refresh_token: 'ref-plat',
      expires_in: 900,
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: PLATFORM_ADMIN_ID,
        email: 'plat@ikeda.test',
        full_name: 'Platform Admin',
        tenant_id: TENANT_A_ID,
        roles: ['platform:admin', 'tenant:admin'],
      },
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, data: TENANT_USERS_FIXTURE }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const app = makeViewAsTestApp();
    const cookieHeader = `${config.SESSION_COOKIE_NAME}=${session.id}`;

    // platform:admin -> tenant:admin (200)
    const res1 = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ user_id: OTHER_TENANT_ADMIN_ID }),
    });
    assert.equal(res1.status, 200);

    // Exit, then platform:admin -> tenant:member (200)
    await app.request('/auth/view-as', { method: 'DELETE', headers: { Cookie: cookieHeader } });
    const res2 = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ user_id: MEMBER_ID }),
    });
    assert.equal(res2.status, 200);
  });

  it('enforces all P0 viewAs rejections: tenant:admin->tenant:admin (403), any->platform:admin (403), self (422), staff (403), inactive (422), missing (404)', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, data: TENANT_USERS_FIXTURE }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const app = makeViewAsTestApp();

    // 1. tenant:admin session checks
    const adminSession = await createSession({
      access_token: makeUnsignedJwt({
        sub: ADMIN_ID,
        tenant_id: TENANT_A_ID,
        roles: ['tenant:admin'],
      }),
      refresh_token: 'ref-1',
      expires_in: 900,
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: ADMIN_ID,
        email: 'admin@acme.test',
        full_name: 'Admin Principal',
        tenant_id: TENANT_A_ID,
        roles: ['tenant:admin'],
      },
    });
    const adminCookie = `${config.SESSION_COOKIE_NAME}=${adminSession.id}`;

    // tenant:admin -> another tenant:admin (403)
    const rAdminToAdmin = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ user_id: OTHER_TENANT_ADMIN_ID }),
    });
    assert.equal(rAdminToAdmin.status, 403);

    // tenant:admin -> platform:admin (403)
    const rAdminToPlatform = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ user_id: OTHER_PLATFORM_ID }),
    });
    assert.equal(rAdminToPlatform.status, 403);

    // self-preview (422)
    const rSelf = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ user_id: ADMIN_ID }),
    });
    assert.equal(rSelf.status, 422);

    // inactive user (422)
    const rInactive = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ user_id: INACTIVE_MEMBER_ID }),
    });
    assert.equal(rInactive.status, 422);

    // missing user (404)
    const rMissing = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ user_id: MISSING_USER_ID }),
    });
    assert.equal(rMissing.status, 404);

    // 2. platform:admin -> platform:admin (403)
    const platSession = await createSession({
      access_token: makeUnsignedJwt({
        sub: PLATFORM_ADMIN_ID,
        tenant_id: TENANT_A_ID,
        roles: ['platform:admin'],
      }),
      refresh_token: 'ref-2',
      expires_in: 900,
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: PLATFORM_ADMIN_ID,
        email: 'plat@ikeda.test',
        full_name: 'Platform Admin',
        tenant_id: TENANT_A_ID,
        roles: ['platform:admin'],
      },
    });
    const rPlatToPlat = await app.request('/auth/view-as', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${config.SESSION_COOKIE_NAME}=${platSession.id}`,
      },
      body: JSON.stringify({ user_id: OTHER_PLATFORM_ID }),
    });
    assert.equal(rPlatToPlat.status, 403);

    // 3. staff -> anyone (403)
    const staffSession = await createSession({
      access_token: makeUnsignedJwt({
        sub: MEMBER_ID,
        tenant_id: TENANT_A_ID,
        roles: ['tenant:member', 'crm:write'],
      }),
      refresh_token: 'ref-3',
      expires_in: 900,
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: MEMBER_ID,
        email: 'staff@acme.test',
        full_name: 'Ana Colaboradora',
        tenant_id: TENANT_A_ID,
        roles: ['tenant:member', 'crm:write'],
      },
    });
    const rStaff = await app.request('/auth/view-as', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${config.SESSION_COOKIE_NAME}=${staffSession.id}`,
      },
      body: JSON.stringify({ user_id: ADMIN_ID }),
    });
    assert.equal(rStaff.status, 403);
  });

  it('blocks POST/PATCH/PUT/DELETE writes with 403 READ_ONLY_VIEW_AS without calling upstream, while allowing read-only POST allowlist with RBAC', async () => {
    let upstreamCalls = 0;
    const session = await createSession({
      access_token: makeUnsignedJwt({
        sub: ADMIN_ID,
        tenant_id: TENANT_A_ID,
        roles: ['tenant:admin'],
        features: ['crm', 'catalog', 'telemetry', 'notifications'],
      }),
      refresh_token: 'ref-ro',
      expires_in: 900,
      refresh_expires_in: 3600,
      token_type: 'Bearer',
      user: {
        id: ADMIN_ID,
        email: 'admin@acme.test',
        full_name: 'Admin Principal',
        tenant_id: TENANT_A_ID,
        roles: ['tenant:admin'],
        features: ['crm', 'catalog', 'telemetry', 'notifications'],
      },
    });

    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/v1/users')) {
        return new Response(JSON.stringify({ success: true, data: TENANT_USERS_FIXTURE }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      upstreamCalls += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: [],
          pagination: { page: 1, limit: 20, total_items: 0, total_pages: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = makeViewAsTestApp();
    const cookieHeader = `${config.SESSION_COOKIE_NAME}=${session.id}`;

    // Start viewAs as Ana Colaboradora (roles: ['tenant:member', 'crm:write'] — NO notifications:read, NO telemetry:read, NO identity:read)
    const startRes = await app.request('/auth/view-as', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ user_id: MEMBER_ID }),
    });
    assert.equal(startRes.status, 200);
    upstreamCalls = 0;

    // 1. Blocked mutating verbs (POST create, PATCH, PUT, DELETE, POST telemetry/track, POST change-password)
    const writeRequests: Array<[string, string, unknown?]> = [
      ['POST', '/api/clients', { full_name: 'Bloqueado' }],
      ['PATCH', `/api/clients/${TENANT_A_ID}`, { full_name: 'Bloqueado' }],
      ['PUT', '/api/notifications/config', {}],
      ['DELETE', `/api/clients/${TENANT_A_ID}`],
      ['POST', '/api/telemetry/track', { events: [] }],
      ['POST', '/auth/change-password', { current_password: 'x', new_password: 'newpassword1' }],
    ];

    for (const [method, path, body] of writeRequests) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(res.status, 403, `Expected 403 for ${method} ${path}`);
      const json = (await res.json()) as { code: string };
      assert.equal(json.code, 'READ_ONLY_VIEW_AS', `Expected READ_ONLY_VIEW_AS for ${method} ${path}`);
    }
    assert.equal(upstreamCalls, 0, 'No upstream call should occur for blocked writes');

    // 2. Allowlisted POST /api/clients/search (with and without trailing slash) succeeds for tenant:member
    const searchRes = await app.request('/api/clients/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({}),
    });
    assert.equal(searchRes.status, 200);
    assert.equal(upstreamCalls, 1);

    const searchTrailingRes = await app.request('/api/clients/search/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({}),
    });
    // enforceReadOnlyViewAs normalizes trailing slashes so it does NOT reject with 403 READ_ONLY_VIEW_AS
    assert.notEqual(searchTrailingRes.status, 403);

    // 3. Allowlisted POST /api/notifications/deliveries/search is still rejected by RBAC (403 FORBIDDEN) because target lacks notifications:read
    const notifSearchRes = await app.request('/api/notifications/deliveries/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({}),
    });
    assert.equal(notifSearchRes.status, 403);
    const notifSearchJson = (await notifSearchRes.json()) as { code: string };
    assert.equal(notifSearchJson.code, 'FORBIDDEN');
    assert.equal(upstreamCalls, 1);

    // 4. GET endpoints restricted by RBAC fail with 403 FORBIDDEN for the simulated collaborator
    const identityRes = await app.request('/api/identity/users', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(identityRes.status, 403);

    const telemetryRes = await app.request('/api/telemetry/events', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(telemetryRes.status, 403);
    assert.equal(upstreamCalls, 1);
  });

  it('clears viewAs atomically when platform:admin calls POST /auth/switch-tenant', async () => {
    const origSwitch = authClient.switchTenant;
    const origEmit = telemetryClient.emitAuditEventAsync;
    const emittedEvents: string[] = [];

    telemetryClient.emitAuditEventAsync = ((payload) => {
      emittedEvents.push(payload.event_name);
    }) as typeof telemetryClient.emitAuditEventAsync;

    authClient.switchTenant = (async () => ({
      kind: 'ok' as const,
      data: {
        access_token: makeUnsignedJwt({
          sub: PLATFORM_ADMIN_ID,
          tenant_id: TENANT_B_ID,
          roles: ['platform:admin', 'tenant:admin'],
          features: ['crm'],
        }),
        expires_in: 900,
        token_type: 'Bearer',
        tenant_id: TENANT_B_ID,
        tenant_slug: 'tenant-b',
        tenant_name: 'Tenant B',
      },
    })) as typeof authClient.switchTenant;

    try {
      const session = await createSession({
        access_token: makeUnsignedJwt({
          sub: PLATFORM_ADMIN_ID,
          tenant_id: TENANT_A_ID,
          roles: ['platform:admin', 'tenant:admin'],
          features: ['crm'],
        }),
        refresh_token: 'ref-switch',
        expires_in: 900,
        refresh_expires_in: 3600,
        token_type: 'Bearer',
        user: {
          id: PLATFORM_ADMIN_ID,
          email: 'plat@ikeda.test',
          full_name: 'Platform Admin',
          tenant_id: TENANT_A_ID,
          roles: ['platform:admin', 'tenant:admin'],
        },
      });

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ success: true, data: TENANT_USERS_FIXTURE }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      const app = makeViewAsTestApp();
      const cookieHeader = `${config.SESSION_COOKIE_NAME}=${session.id}`;

      const startRes = await app.request('/auth/view-as', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ user_id: MEMBER_ID }),
      });
      assert.equal(startRes.status, 200);

      const switchRes = await app.request('/auth/switch-tenant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ target_tenant_id: TENANT_B_ID }),
      });
      assert.equal(switchRes.status, 200);
      const switchBody = (await switchRes.json()) as {
        user: { id: string; tenant_id: string };
        viewAs: null;
      };
      assert.equal(switchBody.user.id, PLATFORM_ADMIN_ID);
      assert.equal(switchBody.user.tenant_id, TENANT_B_ID);
      assert.equal(switchBody.viewAs, null);
      assert.ok(emittedEvents.includes('auth.view_as.started'));
      assert.ok(emittedEvents.includes('auth.view_as.stopped'));
    } finally {
      authClient.switchTenant = origSwitch;
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });
});

describe('Site Sections Blueprint Export/Import (platform:admin only, Zod, AUDIT)', () => {
  it('blocks tenant:admin and staff with 403 on GET /api/content/sections/export and POST /api/content/sections/import', async () => {
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as typeof fetch;

    for (const roles of [['tenant:admin'], ['tenant:member', 'content:sections:publish']]) {
      const app = new Hono();
      app.use('/api/content/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, roles as never);
        c.set('features' as never, ['site_sections'] as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer non-platform-jwt' as never);
        await next();
      });
      app.route('/api/content', contentRoutes);

      const resExport = await app.request('/api/content/sections/export');
      assert.equal(resExport.status, 403);

      const resImport = await app.request('/api/content/sections/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: 1,
          sections: [{ section_key: 'hero', title: 'Hero', fields_schema: [] }],
        }),
      });
      assert.equal(resImport.status, 403);
    }
    assert.equal(fetchCount, 0);
  });

  it('validates blueprint Zod constraints (schema_version=1, max 50 sections), forwards Bearer only, and emits 1 AUDIT event', async () => {
    const auditEvents: Array<{ event_name: string; properties?: Record<string, unknown> }> = [];
    const origEmit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = ((payload) => {
      auditEvents.push({ event_name: payload.event_name, properties: payload.properties });
    }) as typeof telemetryClient.emitAuditEventAsync;

    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          success: true,
          data: { created: 1, updated: 0, skipped: 0, section_keys: ['hero'] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const app = new Hono();
      app.use('/api/content/*', async (c, next) => {
        c.set('tenantId' as never, TENANT_A_ID as never);
        c.set('roles' as never, ['platform:admin', 'tenant:admin'] as never);
        c.set('features' as never, ['site_sections'] as never);
        c.set('authMethod' as never, 'session' as never);
        c.set('authorization' as never, 'Bearer platform-jwt' as never);
        await next();
      });
      app.route('/api/content', contentRoutes);

      // Invalid schema_version -> 422
      const badVer = await app.request('/api/content/sections/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: 2,
          sections: [{ section_key: 'hero', title: 'Hero', fields_schema: [] }],
        }),
      });
      assert.equal(badVer.status, 422);

      // >50 sections -> 422
      const tooMany = await app.request('/api/content/sections/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: 1,
          sections: Array.from({ length: 51 }, (_, i) => ({
            section_key: `sec-${i}`,
            title: `Sec ${i}`,
            fields_schema: [],
          })),
        }),
      });
      assert.equal(tooMany.status, 422);

      // Valid import -> 200, Bearer only, 1 AUDIT event
      const okRes = await app.request('/api/content/sections/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: 1,
          template: 'barbershop-v1',
          mode: 'SYNC_SCHEMA',
          include_content: true,
          overwrite_existing_content: false,
          sections: [{ section_key: 'hero', title: 'Hero', fields_schema: [] }],
        }),
      });
      assert.equal(okRes.status, 200);
      assert.equal(capturedHeaders['Authorization'], 'Bearer platform-jwt');
      assert.equal(
        Object.keys(capturedHeaders).some((k) => k.toLowerCase() === 'x-api-key'),
        false,
      );
      assert.equal(auditEvents.length, 1);
      assert.equal(auditEvents[0]?.event_name, 'content.sections.blueprint_imported');
      assert.equal(auditEvents[0]?.properties?.mode, 'SYNC_SCHEMA');
      assert.equal(auditEvents[0]?.properties?.created, 1);
    } finally {
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });
});

describe('Site Settings BFF Security (/api/content/site-settings*)', () => {
  function mountSiteSettingsApp(roles: string[], features: string[] = ['site_sections']) {
    const app = new Hono();
    app.use('/api/content/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, roles as never);
      c.set('features' as never, features as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer site-settings-jwt' as never);
      await next();
    });
    app.route('/api/content', contentRoutes);
    return app;
  }

  it('returns 403 MODULE_DISABLED when site_sections feature is disabled', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const app = mountSiteSettingsApp(['platform:admin'], ['blog']);
    const getRes = await app.request('/api/content/site-settings');
    assert.equal(getRes.status, 403);
    const body = (await getRes.json()) as { code?: string };
    assert.equal(body.code, 'MODULE_DISABLED');

    const patchRes = await app.request('/api/content/site-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: { primary_color: '#112233' } }),
    });
    assert.equal(patchRes.status, 403);

    const putRes = await app.request('/api/content/site-settings/schema', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'tpl', settings_schema: [] }),
    });
    assert.equal(putRes.status, 403);
    assert.equal(fetchCalled, false);
  });

  it('enforces RBAC: staff without publish blocked on PATCH; tenant:admin blocked on PUT schema', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const staffApp = mountSiteSettingsApp(['tenant:member', 'content:sections:write']);
    const staffPatch = await staffApp.request('/api/content/site-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: { primary_color: '#112233' } }),
    });
    assert.equal(staffPatch.status, 403);

    const tenantAdminApp = mountSiteSettingsApp(['tenant:admin']);
    const adminPutSchema = await tenantAdminApp.request('/api/content/site-settings/schema', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'tpl', settings_schema: [] }),
    });
    assert.equal(adminPutSchema.status, 403);
    assert.equal(fetchCalled, false);
  });

  it('forwards exclusively Authorization Bearer (zero X-Api-Key) and emits AUDIT on PATCH & PUT schema', async () => {
    const capturedCalls: Array<{ url: string; method: string; headers: Record<string, string> }> =
      [];
    const auditEvents: Array<{ event_name: string; properties?: Record<string, unknown> }> = [];
    const origEmit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = ((payload) => {
      auditEvents.push(payload);
    }) as typeof telemetryClient.emitAuditEventAsync;

    try {
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        capturedCalls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              tenant_id: TENANT_A_ID,
              template_id: 'barber-v1',
              schema_version: 1,
              settings_schema: [],
              values: { primary_color: '#112233' },
              updated_by: null,
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const platformApp = mountSiteSettingsApp(['platform:admin']);

      const putRes = await platformApp.request('/api/content/site-settings/schema', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: 'barber-v1',
          schema_version: 1,
          settings_schema: [
            {
              key: 'primary_color',
              label: 'Color primario',
              type: 'color',
              group: 'Colores',
              default: '#112233',
            },
          ],
        }),
      });
      assert.equal(putRes.status, 200);

      const patchRes = await platformApp.request('/api/content/site-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: { primary_color: '#0f172a' } }),
      });
      assert.equal(patchRes.status, 200);

      assert.equal(capturedCalls.length, 2);
      for (const call of capturedCalls) {
        assert.equal(call.headers['Authorization'], 'Bearer site-settings-jwt');
        assert.equal(
          Object.keys(call.headers).some((k) => k.toLowerCase() === 'x-api-key'),
          false,
        );
      }
      assert.equal(auditEvents.length, 2);
      assert.equal(auditEvents[0]?.event_name, 'content.site_settings.schema_updated');
      assert.equal(auditEvents[1]?.event_name, 'content.site_settings.updated');
    } finally {
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });

  it('validates textarea and optional UX metadata (placeholder, help_text, max_length, media_context) via Zod', async () => {
    let fetchCalls = 0;
    let lastBody = '';
    const origEmit = telemetryClient.emitAuditEventAsync;
    telemetryClient.emitAuditEventAsync = (() => {}) as typeof telemetryClient.emitAuditEventAsync;
    try {
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        fetchCalls += 1;
        lastBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              tenant_id: TENANT_A_ID,
              template_id: 'seo-v1',
              schema_version: 2,
              settings_schema: [],
              values: {},
              updated_by: null,
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const platformApp = mountSiteSettingsApp(['platform:admin']);

      // Invalid media_context rejected by Zod with 422 before hitting upstream
      const badMediaCtxRes = await platformApp.request('/api/content/site-settings/schema', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: 'seo-v1',
          settings_schema: [
            {
              key: 'seo_og_image',
              label: 'Imagen OG',
              type: 'image',
              media_context: 'avatars',
            },
          ],
        }),
      });
      assert.equal(badMediaCtxRes.status, 422);
      assert.equal(fetchCalls, 0);

      // Invalid max_length (> 5000) rejected with 422
      const badMaxLenRes = await platformApp.request('/api/content/site-settings/schema', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: 'seo-v1',
          settings_schema: [
            {
              key: 'seo_default_description',
              label: 'Descripción SEO',
              type: 'textarea',
              max_length: 9999,
            },
          ],
        }),
      });
      assert.equal(badMaxLenRes.status, 422);
      assert.equal(fetchCalls, 0);

      // Valid textarea + image with media_context passes Zod and forwards metadata
      const validRes = await platformApp.request('/api/content/site-settings/schema', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: 'seo-v1',
          schema_version: 2,
          settings_schema: [
            {
              key: 'seo_default_description',
              label: 'Descripción SEO',
              type: 'textarea',
              group: 'SEO',
              placeholder: 'Describe tu negocio',
              help_text: 'Recomendado: 120–155 caracteres para Google',
              max_length: 160,
            },
            {
              key: 'seo_og_image',
              label: 'Imagen OG',
              type: 'image',
              group: 'SEO',
              media_context: 'content',
            },
          ],
        }),
      });
      assert.equal(validRes.status, 200);
      assert.equal(fetchCalls, 1);
      const forwarded = JSON.parse(lastBody) as {
        settings_schema: Array<{ type: string; media_context?: string; max_length?: number }>;
      };
      assert.equal(forwarded.settings_schema[0]?.type, 'textarea');
      assert.equal(forwarded.settings_schema[0]?.max_length, 160);
      assert.equal(forwarded.settings_schema[1]?.media_context, 'content');
    } finally {
      telemetryClient.emitAuditEventAsync = origEmit;
    }
  });
});

describe('[BFF-OFFERS] Offers API Routes — RBAC, Zod Validation, ViewAs & Authoritative Pricing', () => {
  const ITEM_ID = '11111111-1111-4111-8111-111111111111';
  const VARIANT_ID = '22222222-2222-4222-8222-222222222222';
  const CATEGORY_ID = '33333333-3333-4333-8333-333333333333';
  const OFFER_ID = '44444444-4444-4444-8444-444444444444';

  function buildOffersTestApp(opts: {
    roles: string[];
    features?: string[];
    viewAs?: boolean;
    onEvaluate?: (cmd: unknown) => void;
    onCreate?: (cmd: unknown) => void;
    onRedeem?: (cmd: unknown, key: string) => void;
  }) {
    const mockOffersClient = {
      health: async () => ({ ok: true, status: 200 }),
      searchOffers: async () => ({
        success: true,
        data: [],
        pagination: {
          page: 1,
          limit: 20,
          total_items: 0,
          total_pages: 0,
          has_next_page: false,
          has_prev_page: false,
        },
        timestamp: new Date().toISOString(),
      }),
      getOffer: async () => {
        throw new Error('unused');
      },
      createOffer: async (cmd: unknown) => {
        opts.onCreate?.(cmd);
        return {
          id: OFFER_ID,
          offer_type: 'PROMOTION',
          code: null,
          discount_type: 'PERCENTAGE_BPS',
          discount_value: 1500,
        } as never;
      },
      updateOffer: async () => {
        throw new Error('unused');
      },
      deleteOffer: async () => {},
      listPublicActive: async () => [],
      evaluate: async (cmd: unknown) => {
        opts.onEvaluate?.(cmd);
        return {
          currency: 'CLP',
          subtotal: 25000,
          discount_total: 2500,
          final_total: 22500,
          evaluated_at: new Date().toISOString(),
          schedule_at: new Date().toISOString(),
          coupon_status: null,
          applied_offers: [],
          lines: [],
        };
      },
      redeem: async (cmd: unknown, key: string) => {
        opts.onRedeem?.(cmd, key);
        return { replayed: false, redemptions: [] };
      },
      reverseRedemption: async () =>
        ({ id: OFFER_ID, offer_id: OFFER_ID, status: 'REVERSED' }) as never,
      listRedemptions: async () => ({
        success: true,
        data: [],
        pagination: {
          page: 1,
          limit: 20,
          total_items: 0,
          total_pages: 0,
          has_next_page: false,
          has_prev_page: false,
        },
        timestamp: new Date().toISOString(),
      }),
      listWebhooks: async () => [],
      createWebhook: async (payload: Record<string, unknown>) => ({
        id: OFFER_ID,
        tenant_id: TENANT_A_ID,
        name: String(payload.name ?? 'Hook'),
        target_url: String(payload.target_url ?? 'https://example.com/hook'),
        events: (payload.events as string[]) ?? ['offer.created'],
        is_active: true,
        trigger_mode: (payload.trigger_mode as 'DEBOUNCED') ?? 'DEBOUNCED',
        cooldown_seconds: Number(payload.cooldown_seconds ?? 300),
        pending_since: null,
        pending_changes_count: 0,
        last_triggered_at: null,
        last_status_code: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      }),
      updateWebhook: async (id: string, payload: Record<string, unknown>) => ({
        id,
        tenant_id: TENANT_A_ID,
        name: String(payload.name ?? 'Hook'),
        target_url: String(payload.target_url ?? 'https://example.com/hook'),
        events: (payload.events as string[]) ?? ['offer.created'],
        is_active: true,
        trigger_mode: 'DEBOUNCED' as const,
        cooldown_seconds: 300,
        pending_since: null,
        pending_changes_count: 0,
        last_triggered_at: null,
        last_status_code: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      }),
      deleteWebhook: async () => {},
      testWebhook: async (id: string) => ({ webhook_id: id, status_code: 200, ok: true }),
      flushAllWebhooks: async () => ({ flushed_count: 1, results: [] }),
      flushWebhook: async () => ({ flushed_count: 1, results: [] }),
    };

    const mockCatalogClient = {
      batchGetItems: async () => [
        {
          id: ITEM_ID,
          tenant_id: TENANT_A_ID,
          category_id: CATEGORY_ID,
          item_type: 'SERVICE' as const,
          sku: 'SVC-1',
          name: 'Masaje Descontracturante',
          description: null,
          base_price: 20000,
          currency: 'CLP',
          tax_rate_bps: 1900,
          tax_included: true,
          duration_minutes: 60,
          buffer_minutes: 0,
          unit_of_measure: null,
          track_inventory: false,
          is_active: true,
          metadata: {},
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      listVariants: async () => [
        {
          id: VARIANT_ID,
          tenant_id: TENANT_A_ID,
          item_id: ITEM_ID,
          name: '90 minutos',
          sku: 'SVC-1-90',
          price_override: 25000,
          duration_override: 90,
          is_active: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    };

    const routes = createOffersRoutes({
      offersClient: mockOffersClient as never,
      catalogClient: mockCatalogClient as never,
      telemetryClient: { emitAuditEventAsync: () => {} },
    });

    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, opts.roles as never);
      c.set('features' as never, (opts.features ?? ['offers', 'catalog']) as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer test-offers-jwt' as never);
      if (opts.viewAs) {
        c.set('viewAs' as never, {
          userId: '55555555-5555-4555-8555-555555555555',
          email: 'staff@test.cl',
          fullName: 'Staff Preview',
          roles: opts.roles,
          startedAt: new Date().toISOString(),
        } as never);
      }
      await next();
    });
    app.use('/api/*', enforceReadOnlyViewAs);
    app.use('/api/offers', requireFeature('offers'));
    app.use('/api/offers/*', requireFeature('offers'));
    app.route('/api/offers', routes);
    return app;
  }

  it('enforces RBAC hierarchy (offers:read vs offers:redeem vs offers:write) and MODULE_DISABLED', async () => {
    const noScopeApp = buildOffersTestApp({ roles: ['tenant:member'] });
    const noScopeRes = await noScopeApp.request('/api/offers/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(noScopeRes.status, 403);

    const disabledApp = buildOffersTestApp({ roles: ['offers:write'], features: ['catalog'] });
    const disabledRes = await disabledApp.request('/api/offers/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(disabledRes.status, 403);
    const disabledJson = (await disabledRes.json()) as { code: string };
    assert.equal(disabledJson.code, 'MODULE_DISABLED');

    const readerApp = buildOffersTestApp({ roles: ['offers:read'] });
    assert.equal(
      (await readerApp.request('/api/offers/search', { method: 'POST', body: '{}' })).status,
      200,
    );
    assert.equal(
      (await readerApp.request('/api/offers', { method: 'POST', body: '{}' })).status,
      403,
    );
    assert.equal(
      (
        await readerApp.request('/api/offers/redeem', {
          method: 'POST',
          headers: { 'Idempotency-Key': 'k-1' },
          body: '{}',
        })
      ).status,
      403,
    );

    const redeemerApp = buildOffersTestApp({ roles: ['offers:redeem'] });
    assert.equal(
      (
        await redeemerApp.request(`/api/offers/redemptions/${OFFER_ID}/reverse`, {
          method: 'POST',
        })
      ).status,
      200,
    );
    assert.equal(
      (await redeemerApp.request('/api/offers', { method: 'POST', body: '{}' })).status,
      403,
    );
  });

  it('rejects public COUPON, overlapping schedule windows, and missing Idempotency-Key via Zod', async () => {
    const app = buildOffersTestApp({ roles: ['offers:write', 'catalog:read'] });
    const baseOffer = {
      offer_type: 'COUPON',
      code: 'PROMO15',
      name: 'Cupón público inválido',
      discount_type: 'PERCENTAGE_BPS',
      discount_value: 1500,
      currency: 'CLP',
      starts_at: '2026-12-01T00:00:00Z',
      is_public: true,
      targets: [{ scope_type: 'ALL', target_id: null }],
    };
    const publicCouponRes = await app.request('/api/offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseOffer),
    });
    assert.equal(publicCouponRes.status, 422);

    const overlapRes = await app.request('/api/offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...baseOffer,
        offer_type: 'PROMOTION',
        code: null,
        conditions: {
          schedule: {
            timezone: 'America/Santiago',
            windows: [
              { days: [2, 3], start: '10:00', end: '14:00' },
              { days: [3], start: '13:00', end: '16:00' },
            ],
          },
        },
      }),
    });
    assert.equal(overlapRes.status, 422);

    const missingIdemRes = await app.request('/api/offers/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, quantity: 1 }],
        reference_type: 'INVOICE',
      }),
    });
    assert.equal(missingIdemRes.status, 422);
  });

  it('enforces read-only viewAs (allows search/evaluate, blocks create/redeem)', async () => {
    const app = buildOffersTestApp({ roles: ['offers:write', 'catalog:read'], viewAs: true });
    const searchRes = await app.request('/api/offers/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(searchRes.status, 200);

    const evalRes = await app.request('/api/offers/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ item_id: ITEM_ID, quantity: 1 }] }),
    });
    assert.equal(evalRes.status, 200);

    const createRes = await app.request('/api/offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(createRes.status, 403);
    assert.equal(((await createRes.json()) as { code: string }).code, 'READ_ONLY_VIEW_AS');

    const redeemRes = await app.request('/api/offers/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-viewas' },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, quantity: 1 }],
        reference_type: 'ORDER',
      }),
    });
    assert.equal(redeemRes.status, 403);
    assert.equal(((await redeemRes.json()) as { code: string }).code, 'READ_ONLY_VIEW_AS');
  });

  it('resolves authoritative variant prices from catalogClient and supports manual mode when catalog is unavailable', async () => {
    const capturedEvals: Array<{
      lines: Array<{ unit_price: number; category_id?: string | null; currency: string }>;
    }> = [];
    const appWithCatalog = buildOffersTestApp({
      roles: ['offers:read', 'catalog:read'],
      features: ['offers', 'catalog'],
      onEvaluate: (cmd) => {
        capturedEvals.push(cmd as (typeof capturedEvals)[number]);
      },
    });

    const evalRes = await appWithCatalog.request('/api/offers/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, variant_id: VARIANT_ID, quantity: 2 }],
      }),
    });
    assert.equal(evalRes.status, 200);
    assert.equal(capturedEvals[0]?.lines[0]?.unit_price, 25000);
    assert.equal(capturedEvals[0]?.lines[0]?.category_id, CATEGORY_ID);
    assert.equal(capturedEvals[0]?.lines[0]?.currency, 'CLP');

    const manualBlockedRes = await appWithCatalog.request('/api/offers/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        manual_lines: [{ unit_price: 10000, quantity: 1, currency: 'CLP' }],
      }),
    });
    assert.equal(manualBlockedRes.status, 422);

    const capturedManuals: Array<{ lines: Array<{ unit_price: number; currency: string }> }> = [];
    const appNoCatalogRole = buildOffersTestApp({
      roles: ['offers:read'],
      features: ['offers', 'catalog'],
      onEvaluate: (cmd) => {
        capturedManuals.push(cmd as (typeof capturedManuals)[number]);
      },
    });
    const manualOkRes = await appNoCatalogRole.request('/api/offers/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        manual_lines: [{ unit_price: 15000, quantity: 1, currency: 'CLP' }],
      }),
    });
    assert.equal(manualOkRes.status, 200);
    assert.equal(capturedManuals[0]?.lines[0]?.unit_price, 15000);
  });

  it('enforces RBAC, Zod validation, and viewAs on /api/offers/webhooks/* and expected totals on /redeem', async () => {
    // Plain offers:write cannot read or manage webhooks
    const writerApp = buildOffersTestApp({ roles: ['offers:write'] });
    assert.equal((await writerApp.request('/api/offers/webhooks')).status, 403);
    assert.equal(
      (
        await writerApp.request('/api/offers/webhooks/flush', {
          method: 'POST',
        })
      ).status,
      403,
    );

    // offers:webhooks:read can list but cannot create/flush
    const hookReaderApp = buildOffersTestApp({ roles: ['offers:webhooks:read'] });
    assert.equal((await hookReaderApp.request('/api/offers/webhooks')).status, 200);
    assert.equal(
      (
        await hookReaderApp.request('/api/offers/webhooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Astro Pages',
            target_url: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc',
          }),
        })
      ).status,
      403,
    );

    // offers:webhooks:write validates payload via Zod and allows create + flush
    const hookWriterApp = buildOffersTestApp({ roles: ['offers:webhooks:write'] });
    const badEventRes = await hookWriterApp.request('/api/offers/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Hook',
        target_url: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc',
        events: ['catalog.item.changed'],
      }),
    });
    assert.equal(badEventRes.status, 422);

    const okCreateRes = await hookWriterApp.request('/api/offers/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Astro Pages',
        target_url: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc',
        events: ['offer.created', 'offer.updated'],
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 120,
      }),
    });
    assert.equal(okCreateRes.status, 201);

    const okFlushRes = await hookWriterApp.request('/api/offers/webhooks/flush', {
      method: 'POST',
    });
    assert.equal(okFlushRes.status, 200);

    // viewAs blocks webhook mutations/flush while allowing GET /webhooks
    const viewAsApp = buildOffersTestApp({ roles: ['tenant:admin'], viewAs: true });
    assert.equal((await viewAsApp.request('/api/offers/webhooks')).status, 200);
    const viewAsFlush = await viewAsApp.request('/api/offers/webhooks/flush', {
      method: 'POST',
    });
    assert.equal(viewAsFlush.status, 403);
    assert.equal(((await viewAsFlush.json()) as { code: string }).code, 'READ_ONLY_VIEW_AS');

    // /api/offers/redeem forwards optional expected_discount_total and expected_final_total and rejects negative values
    const capturedRedeems: Array<{ expected_discount_total?: number; expected_final_total?: number }> =
      [];
    const redeemApp = buildOffersTestApp({
      roles: ['offers:redeem', 'catalog:read'],
      onRedeem: (cmd) => {
        capturedRedeems.push(cmd as (typeof capturedRedeems)[number]);
      },
    });
    const negExpected = await redeemApp.request('/api/offers/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-neg' },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, quantity: 1 }],
        reference_type: 'ORDER',
        expected_final_total: -10,
      }),
    });
    assert.equal(negExpected.status, 422);

    const okExpected = await redeemApp.request('/api/offers/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-ok-expected' },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, quantity: 1 }],
        reference_type: 'ORDER',
        expected_discount_total: 2500,
        expected_final_total: 17500,
      }),
    });
    assert.equal(okExpected.status, 200);
    assert.equal(capturedRedeems[0]?.expected_discount_total, 2500);
    assert.equal(capturedRedeems[0]?.expected_final_total, 17500);
  });
});

describe('Security: Multi-collaborator calendars anti-IDOR & calendar settings RBAC', () => {
  const OWNER_IN_TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const OWNER_FOREIGN_TENANT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const CALENDAR_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  function mountCalendarsWithSession(session: {
    tenantId: string;
    roles: string[];
    authorization?: string;
  }) {
    const app = new Hono();
    app.use('/api/calendars/*', async (c, next) => {
      c.set('tenantId' as never, session.tenantId as never);
      c.set('roles' as never, session.roles as never);
      c.set('authMethod' as never, 'session' as never);
      if (session.authorization) {
        c.set('authorization' as never, session.authorization as never);
      }
      await next();
    });
    app.route('/api/calendars', calendarsRoutes);
    return app;
  }

  it('rejects owner_user_id not belonging to active tenant with 422 without calling events-api', async () => {
    const originalListUsers = identityClient.listUsers;
    const originalCreateCalendar = eventsClient.createCalendar;
    const originalUpdateCalendar = eventsClient.updateCalendar;
    let eventsCreateCalled = false;
    let eventsUpdateCalled = false;

    identityClient.listUsers = async () => [
      {
        id: OWNER_IN_TENANT,
        tenant_id: TENANT_A_ID,
        email: 'camila@tenant-a.cl',
        full_name: 'Camila',
        roles: ['tenant:member'],
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      },
    ];
    eventsClient.createCalendar = async () => {
      eventsCreateCalled = true;
      throw new Error('should not be called');
    };
    eventsClient.updateCalendar = async () => {
      eventsUpdateCalled = true;
      throw new Error('should not be called');
    };

    try {
      const app = mountCalendarsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        authorization: 'Bearer admin-a-jwt',
      });

      const postRes = await app.request('/api/calendars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Box Foreign',
          owner_user_id: OWNER_FOREIGN_TENANT,
          is_web_default: true,
        }),
      });
      assert.equal(postRes.status, 422);
      assert.equal(((await postRes.json()) as { code: string }).code, 'INVALID_OWNER_USER');
      assert.equal(eventsCreateCalled, false);

      const patchRes = await app.request(`/api/calendars/${CALENDAR_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner_user_id: OWNER_FOREIGN_TENANT,
        }),
      });
      assert.equal(patchRes.status, 422);
      assert.equal(((await patchRes.json()) as { code: string }).code, 'INVALID_OWNER_USER');
      assert.equal(eventsUpdateCalled, false);
    } finally {
      identityClient.listUsers = originalListUsers;
      eventsClient.createCalendar = originalCreateCalendar;
      eventsClient.updateCalendar = originalUpdateCalendar;
    }
  });

  it('blocks staff (even with events:write) from modifying calendars or PATCH /api/calendars/settings with 403', async () => {
    const originalUpdateSettings = eventsClient.updateCalendarSettings;
    let upstreamSettingsCalled = false;
    eventsClient.updateCalendarSettings = async () => {
      upstreamSettingsCalled = true;
      return { whatsapp_mode: 'PER_CALENDAR' };
    };

    try {
      const calApp = mountCalendarsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:member', 'events:write'],
        authorization: 'Bearer staff-jwt',
      });

      const postCal = await calApp.request('/api/calendars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Staff Attempt' }),
      });
      assert.equal(postCal.status, 403);

      const patchCal = await calApp.request(`/api/calendars/${CALENDAR_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_web_default: true, owner_user_id: OWNER_IN_TENANT }),
      });
      assert.equal(patchCal.status, 403);

      const patchSettings = await calApp.request('/api/calendars/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsapp_mode: 'PER_CALENDAR' }),
      });
      assert.equal(patchSettings.status, 403);
      assert.equal(upstreamSettingsCalled, false);
    } finally {
      eventsClient.updateCalendarSettings = originalUpdateSettings;
    }
  });

  it('allows tenant:admin to update PATCH /api/calendars/settings and validates enum via Zod', async () => {
    const originalUpdateSettings = eventsClient.updateCalendarSettings;
    const originalAudit = telemetryClient.emitAuditEventAsync;
    let capturedMode: string | undefined;
    let auditEventName: string | undefined;

    eventsClient.updateCalendarSettings = async (cmd) => {
      capturedMode = cmd.whatsapp_mode;
      return { whatsapp_mode: cmd.whatsapp_mode };
    };
    telemetryClient.emitAuditEventAsync = (payload) => {
      auditEventName = payload.event_name;
    };

    try {
      const calApp = mountCalendarsWithSession({
        tenantId: TENANT_A_ID,
        roles: ['tenant:admin'],
        authorization: 'Bearer admin-jwt',
      });

      const badRes = await calApp.request('/api/calendars/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsapp_mode: 'INVALID' }),
      });
      assert.equal(badRes.status, 422);

      const okRes = await calApp.request('/api/calendars/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsapp_mode: 'PER_CALENDAR' }),
      });
      assert.equal(okRes.status, 200);
      assert.equal(capturedMode, 'PER_CALENDAR');
      assert.equal(auditEventName, 'calendar_settings.updated');
    } finally {
      eventsClient.updateCalendarSettings = originalUpdateSettings;
      telemetryClient.emitAuditEventAsync = originalAudit;
    }
  });
});

describe('[BFF-PUBLISH-HUB] Unified Publish Hooks Aggregator (/api/publish-hooks/*)', () => {
  function mountPublishHooks(
    opts: {
      roles: string[];
      features?: string[];
      authorization?: string;
    },
    routesInstance?: Hono,
  ) {
    const testApp = new Hono();
    testApp.use('/api/publish-hooks/*', async (c, next) => {
      c.set('authorization' as never, (opts.authorization ?? 'Bearer tenant-admin-jwt') as never);
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, opts.roles as never);
      c.set('features' as never, opts.features as never);
      c.set('authMethod' as never, 'session' as never);
      c.set('userId' as never, 'user-admin-1' as never);
      await next();
    });
    testApp.route('/api/publish-hooks', routesInstance ?? publishHooksRoutes);
    return testApp;
  }

  function makeFakeHook(overrides: Partial<{
    id: string;
    name: string;
    target_url: string;
    events: string[];
    is_active: boolean;
    pending_changes_count: number;
  }> = {}) {
    return {
      id: overrides.id ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: TENANT_A_ID,
      name: overrides.name ?? 'Cloudflare Pages',
      target_url: overrides.target_url ?? 'https://api.cloudflare.com/hooks/prod',
      events: overrides.events ?? ['article.published'],
      is_active: overrides.is_active ?? true,
      trigger_mode: 'DEBOUNCED' as const,
      cooldown_seconds: 300,
      pending_changes_count: overrides.pending_changes_count ?? 0,
      pending_since: overrides.pending_changes_count ? '2026-12-23T12:00:00Z' : null,
      last_triggered_at: null,
      last_status_code: 200,
      created_at: '2026-12-23T10:00:00Z',
      updated_at: '2026-12-23T10:00:00Z',
      deleted_at: null,
    };
  }

  it('never sends X-Api-Key and forwards Authorization: Bearer to all upstream services', async () => {
    const capturedCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      capturedCalls.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = mountPublishHooks({
      roles: ['tenant:admin'],
      features: ['blog', 'catalog', 'offers'],
      authorization: 'Bearer strict-user-jwt-123',
    });

    const res = await app.request('/api/publish-hooks/summary');
    assert.equal(res.status, 200);
    assert.equal(capturedCalls.length, 3);

    for (const call of capturedCalls) {
      const lowerKeys = Object.keys(call.headers).map((k) => k.toLowerCase());
      assert.equal(call.headers['Authorization'], 'Bearer strict-user-jwt-123');
      assert.equal(lowerKeys.includes('x-api-key'), false);
    }
  });

  it('rejects staff without webhook scopes with 403 on sync and flush, and preserves content:publish parity', async () => {
    let flushedContent = false;
    const deps: PublishHooksDeps = {
      contentClient: {
        listWebhooks: async () => [makeFakeHook({ pending_changes_count: 2 })],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => {
          flushedContent = true;
          return { flushed_count: 1, results: [] };
        },
      },
      catalogClient: {
        listWebhooks: async () => [],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => ({ flushed_count: 0, results: [] }),
      },
      offersClient: {
        listWebhooks: async () => [],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => ({ flushed_count: 0, results: [] }),
      },
      telemetryClient: { emitAuditEventAsync: () => {} },
    };

    const routes = createPublishHooksRoutes(deps);

    const staffNoScopesApp = mountPublishHooks(
      { roles: ['tenant:member', 'crm:write'], features: ['blog', 'catalog', 'offers'] },
      routes,
    );

    const syncRes = await staffNoScopesApp.request('/api/publish-hooks/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Site',
        target_url: 'https://api.cloudflare.com/hooks/site',
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 300,
        modules: [{ module: 'content', events: ['article.published'] }],
      }),
    });
    assert.equal(syncRes.status, 403);

    const flushRes = await staffNoScopesApp.request('/api/publish-hooks/flush', {
      method: 'POST',
    });
    assert.equal(flushRes.status, 403);

    // Staff with content:publish CAN flush content (parity with routes/content.ts)
    const staffPublisherApp = mountPublishHooks(
      { roles: ['tenant:member', 'content:publish'], features: ['blog', 'catalog'] },
      routes,
    );
    const pubFlushRes = await staffPublisherApp.request('/api/publish-hooks/flush', {
      method: 'POST',
    });
    assert.equal(pubFlushRes.status, 200);
    assert.equal(flushedContent, true);
  });

  it('omits disabled features in summary, rejects disabled/duplicate modules in sync, and blocks private IPv6/IPv4 URLs', async () => {
    let offersListCalled = false;
    const deps: PublishHooksDeps = {
      contentClient: {
        listWebhooks: async () => [],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => ({ flushed_count: 0, results: [] }),
      },
      catalogClient: {
        listWebhooks: async () => [],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => ({ flushed_count: 0, results: [] }),
      },
      offersClient: {
        listWebhooks: async () => {
          offersListCalled = true;
          return [];
        },
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => ({ flushed_count: 0, results: [] }),
      },
      telemetryClient: { emitAuditEventAsync: () => {} },
    };

    const app = mountPublishHooks(
      { roles: ['tenant:admin'], features: ['blog', 'catalog'] },
      createPublishHooksRoutes(deps),
    );

    const summaryRes = await app.request('/api/publish-hooks/summary');
    assert.equal(summaryRes.status, 200);
    assert.equal(offersListCalled, false);
    const summaryBody = (await summaryRes.json()) as {
      data: { modules: { offers: { enabled: boolean } } };
    };
    assert.equal(summaryBody.data.modules.offers.enabled, false);

    // Sync targeting disabled module -> 403 MODULE_DISABLED
    const disabledSync = await app.request('/api/publish-hooks/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Site',
        target_url: 'https://api.cloudflare.com/hooks/site',
        modules: [{ module: 'offers', events: ['offer.created'] }],
      }),
    });
    assert.equal(disabledSync.status, 403);

    // Duplicate modules in sync -> 422
    const dupSync = await app.request('/api/publish-hooks/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Site',
        target_url: 'https://api.cloudflare.com/hooks/site',
        modules: [
          { module: 'catalog', events: ['catalog.item.changed'] },
          { module: 'catalog', events: ['catalog.category.changed'] },
        ],
      }),
    });
    assert.equal(dupSync.status, 422);

    // Anti-SSRF IPv6 & IPv4 validation
    assert.throws(() => normalizeWebhookTargetUrl('https://[fc00::1]/hook'));
    assert.throws(() => normalizeWebhookTargetUrl('https://[fd12:3456::1]/hook'));
    assert.throws(() => normalizeWebhookTargetUrl('https://[fe80::1]/hook'));
    assert.throws(() => normalizeWebhookTargetUrl('https://[::ffff:127.0.0.1]/hook'));
    assert.throws(() => normalizeWebhookTargetUrl('http://api.cloudflare.com/hook'));
    assert.equal(
      normalizeWebhookTargetUrl('  https://API.Cloudflare.com:443/hooks/prod/// '),
      'https://api.cloudflare.com/hooks/prod',
    );
  });

  it('performs anti-duplicate upsert in sync and skips zero-pending modules on global flush', async () => {
    const actions: string[] = [];
    const deps: PublishHooksDeps = {
      contentClient: {
        listWebhooks: async () => [
          makeFakeHook({
            id: '11111111-1111-4111-8111-111111111111',
            target_url: 'https://API.Cloudflare.com/hooks/site/',
            pending_changes_count: 3,
          }),
        ],
        createWebhook: async () => {
          actions.push('content:create');
          return makeFakeHook();
        },
        updateWebhook: async (id) => {
          actions.push(`content:update:${id}`);
          return makeFakeHook({ id });
        },
        flushAllWebhooks: async () => {
          actions.push('content:flush');
          return { flushed_count: 1, results: [] };
        },
      },
      catalogClient: {
        listWebhooks: async () => [],
        createWebhook: async () => {
          actions.push('catalog:create');
          return makeFakeHook();
        },
        updateWebhook: async () => {
          actions.push('catalog:update');
          return makeFakeHook();
        },
        flushAllWebhooks: async () => {
          actions.push('catalog:flush');
          return { flushed_count: 0, results: [] };
        },
      },
      offersClient: {
        listWebhooks: async () => [makeFakeHook({ pending_changes_count: 0 })],
        createWebhook: async () => makeFakeHook(),
        updateWebhook: async () => makeFakeHook(),
        flushAllWebhooks: async () => {
          actions.push('offers:flush');
          return { flushed_count: 0, results: [] };
        },
      },
      telemetryClient: { emitAuditEventAsync: () => {} },
    };

    const app = mountPublishHooks(
      { roles: ['tenant:admin'], features: ['blog', 'catalog', 'offers'] },
      createPublishHooksRoutes(deps),
    );

    const syncRes = await app.request('/api/publish-hooks/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sitio Principal',
        target_url: 'https://api.cloudflare.com/hooks/site',
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 180,
        modules: [
          { module: 'content', events: ['article.published'] },
          { module: 'catalog', events: ['catalog.item.changed'] },
        ],
      }),
    });
    assert.equal(syncRes.status, 200);
    assert.deepEqual(actions, [
      'content:update:11111111-1111-4111-8111-111111111111',
      'catalog:create',
    ]);

    actions.length = 0;
    const flushRes = await app.request('/api/publish-hooks/flush', { method: 'POST' });
    assert.equal(flushRes.status, 200);
    // Only content had pending_changes_count > 0; catalog & offers must NOT trigger empty builds
    assert.deepEqual(actions, ['content:flush']);
  });
});

describe('[PASADA-2] BFF RBAC Alignment, UUID Validation, and Disabled Bookings Contract', () => {
  it('denies crm:read, catalog:read, and content:webhooks:read to a user with only content:blog:read', async () => {
    const perms = await import('./auth/permissions.js');
    const blogOnly = ['content:blog:read'];
    assert.equal(perms.canReadCrm(blogOnly), false);
    assert.equal(perms.canReadCatalog(blogOnly), false);
    assert.equal(perms.canReadContentWebhooks(blogOnly), false);
    assert.equal(perms.canReadContentWebhooks(['content:read']), false);
    assert.equal(perms.canReadContentWebhooks(['content:webhooks:read']), true);
    assert.equal(perms.canReadCrm(['crm:read']), true);
    assert.equal(perms.canReadCatalog(['catalog:read']), true);
  });

  it('rejects invalid or reserved :templateKey with 422 and enforces RBAC on /api/notifications/templates/*', async () => {
    const { notificationsRoutes } = await import('./routes/notifications.js');
    const app = new Hono();
    let activeRoles: string[] = ['tenant:admin'];
    app.use('/api/notifications/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('actorId' as never, TENANT_A_ID as never);
      c.set('requestId' as never, 'req-notif-tpl' as never);
      c.set('roles' as never, activeRoles as never);
      c.set('features' as never, ['notifications'] as never);
      c.set('authorization' as never, 'Bearer jwt' as never);
      await next();
    });
    app.route('/api/notifications', notificationsRoutes);

    // Reject reserved key "preview" and invalid characters with 422
    for (const badKey of ['preview', 'PREVIEW', 'bad key!', 'a$b']) {
      const putRes = await app.request(`/api/notifications/templates/${encodeURIComponent(badKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Test',
          subject: 'Asunto',
          html_body: '<p>Hola</p>',
        }),
      });
      assert.equal(putRes.status, 422, `Expected 422 on PUT for templateKey=${badKey}`);

      const delRes = await app.request(`/api/notifications/templates/${encodeURIComponent(badKey)}`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 422, `Expected 422 on DELETE for templateKey=${badKey}`);
    }

    // Reject empty preview payload with 422
    const emptyPreview = await app.request('/api/notifications/templates/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPreview.status, 422);

    // Enforce RBAC: notifications:read cannot PUT or DELETE templates
    activeRoles = ['notifications:read'];
    const readOnlyPut = await app.request('/api/notifications/templates/auth.customer.welcome', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: 'Hola {{tenant_name}}',
        html_body: '<p>Bienvenido {{customer_name}}</p>',
      }),
    });
    assert.equal(readOnlyPut.status, 403);

    const readOnlyDel = await app.request('/api/notifications/templates/auth.customer.welcome', {
      method: 'DELETE',
    });
    assert.equal(readOnlyDel.status, 403);
  });

  it('returns { summary, upcoming: [], recent: [] } object shape on GET /api/clients/:id/bookings when bookings feature is disabled', async () => {
    const app = new Hono();
    app.use('/api/clients/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('actorId' as never, TENANT_A_ID as never);
      c.set('requestId' as never, 'req-client-bookings' as never);
      c.set('roles' as never, ['tenant:admin'] as never);
      c.set('features' as never, ['crm'] as never);
      c.set('authorization' as never, 'Bearer jwt' as never);
      await next();
    });
    app.route('/api/clients', clientsRoutes);

    const res = await app.request(`/api/clients/${TENANT_A_ID}/bookings`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      success: boolean;
      data: { summary: { total: number }; upcoming: unknown[]; recent: unknown[] };
    };
    assert.equal(body.success, true);
    assert.equal(body.data.summary.total, 0);
    assert.deepEqual(body.data.upcoming, []);
    assert.deepEqual(body.data.recent, []);
  });

  it('validates image URLs safely via shared isSafeImageUrl helper', async () => {
    const { isSafeImageUrl } = await import('./utils/validation.js');
    assert.equal(isSafeImageUrl('https://cdn.kropy.cl/img.webp'), true);
    assert.equal(isSafeImageUrl('javascript:alert(1)'), false);
    assert.equal(isSafeImageUrl('//evil.com/img.png'), false);
    assert.equal(isSafeImageUrl('https://cdn.kropy.cl/a\nb.png'), false);
  });
});

describe('sessionStore — forceRefreshSession & forceRefreshSessionById deduplication', () => {
  const originalRefresh = authClient.refresh;

  afterEach(() => {
    authClient.refresh = originalRefresh;
    clearAllSessionsForTest();
  });

  function makeJwt(payload: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.sig`;
  }

  it('deduplicates concurrent forceRefreshSession and forceRefreshSessionById into a single upstream refresh', async () => {
    const initialToken = makeJwt({
      sub: 'user-dedup-1',
      tenant_id: TENANT_A_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
      tenant_status: 'ACTIVE',
      suspension_reasons: [],
    });
    const refreshedToken = makeJwt({
      sub: 'user-dedup-1',
      tenant_id: TENANT_A_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'offers'],
      tenant_status: 'SUSPENDED',
      suspension_reasons: ['BILLING'],
    });

    const session = await createSession({
      access_token: initialToken,
      refresh_token: 'refresh-old-1',
      token_type: 'Bearer',
      expires_in: 300,
      refresh_expires_in: 3600,
      user: {
        id: 'user-dedup-1',
        tenant_id: TENANT_A_ID,
        tenant_status: 'ACTIVE',
        suspension_reasons: [],
        email: 'admin1@demo.cl',
        full_name: 'Admin 1',
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });

    let calls = 0;
    let releaseRefresh!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    authClient.refresh = async () => {
      calls += 1;
      await gate;
      return {
        ok: true,
        tokens: {
          access_token: refreshedToken,
          refresh_token: 'refresh-new-1',
          token_type: 'Bearer',
          expires_in: 300,
          refresh_expires_in: 3600,
          user: {
            id: 'user-dedup-1',
            tenant_id: TENANT_A_ID,
            tenant_status: 'SUSPENDED',
            suspension_reasons: ['BILLING'],
            email: 'admin1@demo.cl',
            full_name: 'Admin 1',
            roles: ['tenant:admin'],
            features: ['crm', 'offers'],
          },
        },
      };
    };

    const pBestEffort = forceRefreshSessionById(session.id);
    const pStrict = forceRefreshSession(session.id);
    releaseRefresh();

    const [rBestEffort, rStrict] = await Promise.all([pBestEffort, pStrict]);
    assert.equal(calls, 1);
    assert.ok(rBestEffort);
    assert.ok(rStrict);
    assert.equal(rBestEffort.accessToken, refreshedToken);
    assert.equal(rStrict.accessToken, refreshedToken);
    assert.deepEqual(rStrict.user.features, ['crm', 'offers']);
    assert.equal(rStrict.user.tenant_status, 'SUSPENDED');
    assert.deepEqual(rStrict.user.suspension_reasons, ['BILLING']);
  });

  it('isolates swallowErrors outside inflightRefreshes so forceRefreshSession still rejects while forceRefreshSessionById returns null', async () => {
    const initialToken = makeJwt({
      sub: 'user-dedup-2',
      tenant_id: TENANT_A_ID,
      roles: ['tenant:admin'],
      features: ['crm'],
    });
    const session = await createSession({
      access_token: initialToken,
      refresh_token: 'refresh-old-2',
      token_type: 'Bearer',
      expires_in: 300,
      refresh_expires_in: 3600,
      user: {
        id: 'user-dedup-2',
        tenant_id: TENANT_A_ID,
        email: 'admin2@demo.cl',
        full_name: 'Admin 2',
        roles: ['tenant:admin'],
        features: ['crm'],
      },
    });

    let calls = 0;
    let releaseRefresh!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    authClient.refresh = async () => {
      calls += 1;
      await gate;
      throw new Error('upstream identity-api unreachable');
    };

    // Start best-effort FIRST, then strict concurrently on the exact same sessionId
    const pBestEffort = forceRefreshSessionById(session.id);
    const pStrict = forceRefreshSession(session.id);
    releaseRefresh();

    const [bestEffortResult, strictOutcome] = await Promise.all([
      pBestEffort,
      pStrict.then(
        (val) => ({ ok: true as const, val }),
        (err: unknown) => ({ ok: false as const, err }),
      ),
    ]);

    assert.equal(calls, 1);
    assert.equal(bestEffortResult, null);
    assert.equal(strictOutcome.ok, false);
    assert.match(String(strictOutcome.err), /upstream identity-api unreachable/);
  });

  it('deletes expired session and skips upstream refresh for both forceRefreshSession and forceRefreshSessionById', async () => {
    const token = makeJwt({
      sub: 'user-dedup-3',
      tenant_id: TENANT_A_ID,
      roles: ['tenant:admin'],
    });
    const session = await createSession({
      access_token: token,
      refresh_token: 'refresh-old-3',
      token_type: 'Bearer',
      expires_in: 300,
      refresh_expires_in: 3600,
      user: {
        id: 'user-dedup-3',
        tenant_id: TENANT_A_ID,
        email: 'admin3@demo.cl',
        full_name: 'Admin 3',
        roles: ['tenant:admin'],
      },
    });
    // Force session expiration in memory
    session.sessionExpiresAt = Date.now() - 1000;

    let calls = 0;
    authClient.refresh = async () => {
      calls += 1;
      return { ok: false, reason: 'invalid_token', status: 401 };
    };

    const res = await forceRefreshSessionById(session.id);
    assert.equal(res, null);
    assert.equal(calls, 0);
    assert.equal(getSessionCount(), 0);
  });
});

describe('[BUG-16] GET /auth/me — 200 OK unauthenticated response', () => {
  afterEach(() => {
    clearAllSessionsForTest();
  });

  it('returns 200 OK with { authenticated: false, user: null } when there is no active session', async () => {
    const app = new Hono();
    app.route('/auth', authRoutes);

    const noCookieRes = await app.request('/auth/me');
    assert.equal(noCookieRes.status, 200);
    assert.deepEqual(await noCookieRes.json(), { authenticated: false, user: null });

    const invalidCookieRes = await app.request('/auth/me', {
      headers: { Cookie: `${config.SESSION_COOKIE_NAME}=expired-or-unknown-session` },
    });
    assert.equal(invalidCookieRes.status, 200);
    assert.deepEqual(await invalidCookieRes.json(), { authenticated: false, user: null });
    const setCookie = invalidCookieRes.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes(`${config.SESSION_COOKIE_NAME}=`));
  });
});

describe('[BFF-INV] Inventory Routes — Opt-in Feature Guard, RBAC, UUID Validation, Bearer-Only & Enrichment', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mountInventoryApp(opts: {
    roles: string[];
    features?: string[];
    viewAs?: { userId: string; email: string; fullName: string; roles: string[]; startedAt: string } | null;
  }) {
    const app = new Hono();
    app.use('/api/inventory/*', async (c, next) => {
      c.set('tenantId' as never, TENANT_A_ID as never);
      c.set('roles' as never, opts.roles as never);
      if (opts.features !== undefined) {
        c.set('features' as never, opts.features as never);
      }
      if (opts.viewAs) {
        c.set('viewAs' as never, opts.viewAs as never);
      }
      c.set('authMethod' as never, 'session' as never);
      c.set('authorization' as never, 'Bearer user-inventory-jwt' as never);
      await next();
    });
    app.use('/api/inventory/*', enforceReadOnlyViewAs);
    app.use('/api/inventory', requireFeature('inventory'));
    app.use('/api/inventory/*', requireFeature('inventory'));
    app.route('/api/inventory', inventoryRoutes);
    return app;
  }

  it('blocks with 403 MODULE_DISABLED when features.inventory is absent OR features claim is omitted (strict opt-in)', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const appDisabled = mountInventoryApp({
      roles: ['tenant:admin'],
      features: ['crm', 'catalog'],
    });
    const res1 = await appDisabled.request('/api/inventory/stock');
    assert.equal(res1.status, 403);
    assert.equal(((await res1.json()) as { code: string }).code, 'MODULE_DISABLED');

    const appLegacyNoFeatures = mountInventoryApp({
      roles: ['tenant:admin'],
      features: undefined,
    });
    const res2 = await appLegacyNoFeatures.request('/api/inventory/stock');
    assert.equal(res2.status, 403);
    assert.equal(((await res2.json()) as { code: string }).code, 'MODULE_DISABLED');
    assert.equal(fetchCalled, false);
  });

  it('enforces granular RBAC (inventory:read vs inventory:write vs inventory:manage)', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const appNoScope = mountInventoryApp({
      roles: ['tenant:member'],
      features: ['inventory'],
    });
    assert.equal((await appNoScope.request('/api/inventory/stock')).status, 403);

    const appReadOnly = mountInventoryApp({
      roles: ['tenant:member', 'inventory:read'],
      features: ['inventory'],
    });
    const writeAttempt = await appReadOnly.request('/api/inventory/movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        warehouse_id: TENANT_A_ID,
        catalog_item_id: TENANT_B_ID,
        movement_type: 'IN',
        quantity: 5,
      }),
    });
    assert.equal(writeAttempt.status, 403);

    const appStaffWrite = mountInventoryApp({
      roles: ['tenant:member', 'inventory:write'],
      features: ['inventory'],
    });

    // Staff with inventory:write is blocked on ADJUSTMENT, transfer, settings, and warehouse CRUD
    const adjAttempt = await appStaffWrite.request('/api/inventory/movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        warehouse_id: TENANT_A_ID,
        catalog_item_id: TENANT_B_ID,
        movement_type: 'ADJUSTMENT',
        quantity: -2,
      }),
    });
    assert.equal(adjAttempt.status, 403);

    const transferAttempt = await appStaffWrite.request('/api/inventory/movements/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from_warehouse_id: TENANT_A_ID,
        to_warehouse_id: TENANT_B_ID,
        catalog_item_id: TENANT_A_ID,
        quantity: 2,
      }),
    });
    assert.equal(transferAttempt.status, 403);

    const whAttempt = await appStaffWrite.request('/api/inventory/warehouses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bodega', code: 'BOD' }),
    });
    assert.equal(whAttempt.status, 403);

    const settingsAttempt = await appStaffWrite.request(`/api/inventory/stock/${TENANT_A_ID}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reorder_point: 5 }),
    });
    assert.equal(settingsAttempt.status, 403);
    assert.equal(fetchCalled, false);
  });

  it('rejects non-UUID path and query parameters with 422 before calling inventory-api', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const app = mountInventoryApp({
      roles: ['tenant:admin'],
      features: ['inventory'],
    });

    for (const [method, path] of [
      ['GET', '/api/inventory/stock?warehouse_id=not-a-uuid'],
      ['PATCH', '/api/inventory/stock/bad-id/settings'],
      ['PATCH', '/api/inventory/warehouses/bad-id'],
      ['DELETE', '/api/inventory/warehouses/bad-id'],
      ['POST', '/api/inventory/reservations/bad-id/commit'],
      ['POST', '/api/inventory/reservations/bad-id/release'],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ reorder_point: 1 }) : undefined,
      });
      assert.equal(res.status, 422, `Expected 422 on ${method} ${path}`);
    }
    assert.equal(fetchCalled, false);
  });

  it('forwards only Bearer token (never X-Api-Key), enriches stock via single catalog batch call, and degrades cleanly when catalog is disabled', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const itemId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const urlStr = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: urlStr, headers });

      if (urlStr.includes('/v1/stock')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: TENANT_A_ID,
                tenant_id: TENANT_A_ID,
                warehouse_id: TENANT_B_ID,
                catalog_item_id: itemId,
                variant_id: null,
                on_hand: 10,
                reserved: 2,
                available: 8,
                reorder_point: 3,
                allow_backorder: false,
                in_stock: true,
                updated_at: '2026-12-28T00:00:00Z',
              },
            ],
            pagination: {
              page: 1,
              limit: 20,
              total_items: 1,
              total_pages: 1,
              has_next_page: false,
              has_prev_page: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (urlStr.includes('/v1/items/batch')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: itemId,
                name: 'Aceite Esencial Lavanda',
                sku: 'ACE-001',
                image_url: 'https://cdn.kropy.cl/lavanda.webp',
                variants: [],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    // 1. With catalog enabled: 1 inventory call + 1 catalog batch call, zero X-Api-Key
    const appWithCatalog = mountInventoryApp({
      roles: ['tenant:admin'],
      features: ['inventory', 'catalog'],
    });
    const resEnriched = await appWithCatalog.request('/api/inventory/stock');
    assert.equal(resEnriched.status, 200);
    const bodyEnriched = (await resEnriched.json()) as {
      data: Array<{ catalog_item: { name: string; sku: string } | null }>;
    };
    assert.equal(bodyEnriched.data[0]?.catalog_item?.name, 'Aceite Esencial Lavanda');
    assert.equal(calls.length, 2);
    for (const call of calls) {
      const lowerKeys = Object.keys(call.headers).map((k) => k.toLowerCase());
      assert.equal(call.headers['Authorization'], 'Bearer user-inventory-jwt');
      assert.equal(lowerKeys.includes('x-api-key'), false);
    }

    // 2. With catalog disabled: skips catalog call and degrades cleanly
    calls.length = 0;
    const appWithoutCatalog = mountInventoryApp({
      roles: ['tenant:admin'],
      features: ['inventory'],
    });
    const resDegraded = await appWithoutCatalog.request('/api/inventory/stock');
    assert.equal(resDegraded.status, 200);
    const bodyDegraded = (await resDegraded.json()) as {
      data: Array<{ catalog_item: null }>;
    };
    assert.equal(bodyDegraded.data[0]?.catalog_item, null);
    assert.equal(calls.length, 1);
  });

  it('respects READ_ONLY_VIEW_AS allowlist for stock search while blocking mutations', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: 20,
            total_items: 0,
            total_pages: 0,
            has_next_page: false,
            has_prev_page: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const appViewAs = mountInventoryApp({
      roles: ['tenant:member', 'inventory:write'],
      features: ['inventory'],
      viewAs: {
        userId: 'user-staff',
        email: 'staff@demo.cl',
        fullName: 'Staff Demo',
        roles: ['tenant:member', 'inventory:write'],
        startedAt: new Date().toISOString(),
      },
    });

    const searchRes = await appViewAs.request('/api/inventory/stock/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pagination: { page: 1, limit: 20 } }),
    });
    assert.equal(searchRes.status, 200);

    const mutRes = await appViewAs.request('/api/inventory/movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        warehouse_id: TENANT_A_ID,
        catalog_item_id: TENANT_B_ID,
        movement_type: 'IN',
        quantity: 2,
      }),
    });
    assert.equal(mutRes.status, 403);
    assert.equal(((await mutRes.json()) as { code: string }).code, 'READ_ONLY_VIEW_AS');
  });
});
