import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { requireAuth } from './middleware/auth.js';
import { createGatewayWebhooksRoutes } from './routes/gatewayWebhooks.js';
import { createInternalCronRoutes } from './routes/internalCron.js';
import {
  resetSubscriptionNotificationHook,
  setSubscriptionNotificationHook,
  type SubscriptionNotificationEvent,
} from './notifications/subscriptionNotifications.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetSubscriptionNotificationHook();
});

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

describe('Option B — SUSPENDED Tenant Billing-Only Guard (TENANT_SUSPENDED_BILLING_ONLY)', () => {
  function buildGuardedApp() {
    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.get('/api/settings', (c) => c.json({ success: true, route: 'settings:get' }));
    app.patch('/api/settings', (c) => c.json({ success: true, route: 'settings:patch' }));
    app.get('/api/my-plan', (c) => c.json({ success: true, route: 'my-plan:get' }));
    app.post('/api/my-plan/checkout', (c) => c.json({ success: true, route: 'my-plan:checkout' }));
    app.post('/api/clients/search', (c) => c.json({ success: true, route: 'clients:search' }));
    app.get('/api/bookings', (c) => c.json({ success: true, route: 'bookings:list' }));
    app.get('/api/content/galleries', (c) => c.json({ success: true, route: 'galleries:list' }));
    return app;
  }

  it('blocks operational routes and PATCH /api/settings with 403 TENANT_SUSPENDED_BILLING_ONLY while allowing /api/my-plan/* and GET /api/settings', async () => {
    const app = buildGuardedApp();
    const suspendedToken = makeUnsignedJwt({
      sub: 'user-admin-1',
      tenant_id: '11111111-1111-4111-8111-111111111111',
      tenant_status: 'SUSPENDED',
      roles: ['tenant:admin'],
      features: ['crm', 'bookings'],
    });
    const authHeaders = { Authorization: `Bearer ${suspendedToken}` };

    // Allowed routes for SUSPENDED tenant:admin
    const myPlanRes = await app.request('/api/my-plan', { headers: authHeaders });
    assert.equal(myPlanRes.status, 200);

    const checkoutRes = await app.request('/api/my-plan/checkout', {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(checkoutRes.status, 200);

    const getSettingsRes = await app.request('/api/settings', { headers: authHeaders });
    assert.equal(getSettingsRes.status, 200);

    // Blocked routes -> 403 TENANT_SUSPENDED_BILLING_ONLY
    for (const req of [
      app.request('/api/clients/search', { method: 'POST', headers: authHeaders }),
      app.request('/api/bookings', { method: 'GET', headers: authHeaders }),
      app.request('/api/content/galleries', { method: 'GET', headers: authHeaders }),
      app.request('/api/settings', { method: 'PATCH', headers: authHeaders }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'TENANT_SUSPENDED_BILLING_ONLY');
    }
  });

  it('never blocks platform:admin even if tenant_status claim is SUSPENDED', async () => {
    const app = buildGuardedApp();
    const platformToken = makeUnsignedJwt({
      sub: 'super-admin-1',
      tenant_id: '11111111-1111-4111-8111-111111111111',
      tenant_status: 'SUSPENDED',
      roles: ['platform:admin'],
      features: ['crm'],
    });
    const res = await app.request('/api/clients/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    assert.equal(res.status, 200);
  });
});

describe('Public Gateway Webhook Proxy (/webhooks/gateways/:provider)', () => {
  it('forwards raw body byte-for-byte, query params, and HMAC headers to billing-api without requiring auth', async () => {
    let capturedUrl = '';
    let capturedBody = '';
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      if (init?.body instanceof ArrayBuffer) {
        capturedBody = Buffer.from(init.body).toString('utf8');
      } else {
        capturedBody = String(init?.body ?? '');
      }
      return new Response(JSON.stringify({ success: true, data: { accepted: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = new Hono();
    app.route(
      '/webhooks/gateways',
      createGatewayWebhooksRoutes({ getBillingApiBaseUrl: () => 'http://ikeda-monolith-svc:8080/billing' }),
    );

    // Deliberately non-canonical JSON spacing to prove raw bytes are NOT re-serialized
    const exactRawBody = '{"id":  "evt_999" , "type":"payment", "data": { "id" : "12345" } }';
    const res = await app.request(
      '/webhooks/gateways/mercadopago?tenant_id=11111111-1111-4111-8111-111111111111&data.id=12345',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': 'ts=1700000000,v1=deadbeef',
          'x-request-id': 'mp-req-42',
        },
        body: exactRawBody,
      },
    );

    assert.equal(res.status, 200);
    assert.equal(
      capturedUrl,
      'http://ikeda-monolith-svc:8080/billing/v1/webhooks/gateways/mercadopago?tenant_id=11111111-1111-4111-8111-111111111111&data.id=12345',
    );
    assert.equal(capturedBody, exactRawBody);
    assert.equal(capturedHeaders['x-signature'], 'ts=1700000000,v1=deadbeef');
    assert.equal(capturedHeaders['x-request-id'], 'mp-req-42');
    assert.equal(capturedHeaders['content-type'], 'application/json');
  });
});

describe('Internal Cron Endpoint (/internal/cron/notify-expiring)', () => {
  it('fails closed (503) when PLATFORM_ADMIN_API_KEY is unset and rejects invalid X-Api-Key (401)', async () => {
    const unconfiguredApp = new Hono();
    unconfiguredApp.route(
      '/internal/cron',
      createInternalCronRoutes({ getPlatformAdminApiKey: () => undefined }),
    );
    const res503 = await unconfiguredApp.request('/internal/cron/notify-expiring', {
      method: 'POST',
      headers: { 'X-Api-Key': 'any-key' },
    });
    assert.equal(res503.status, 503);

    const configuredApp = new Hono();
    const dispatched: SubscriptionNotificationEvent[] = [];
    setSubscriptionNotificationHook({
      name: 'test-hook',
      async notify(ev) {
        dispatched.push(ev);
      },
    });
    configuredApp.route(
      '/internal/cron',
      createInternalCronRoutes({
        getPlatformAdminApiKey: () => 'super-secret-platform-key-123456',
        listAllPlatformSubscriptions: async () => [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            tenant_id: '11111111-1111-4111-8111-111111111111',
            plan_code: 'pro',
            plan_name: 'Plan Pro',
            status: 'ACTIVE',
            billing_interval: 'MONTH',
            interval_count: 1,
            amount: 29900,
            minor_unit_decimals: 0,
            currency: 'CLP',
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: 'MERCADOPAGO',
            billing_mode: 'INVOICE',
            external_subscription_id: null,
            external_subscription_status: null,
            current_period_start: new Date(Date.now() - 25 * 86400_000).toISOString(),
            current_period_end: new Date(Date.now() + 3 * 86400_000).toISOString(),
            grace_period_ends_at: null,
            entitlements_snapshot: {},
            metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      }),
    );

    const res401 = await configuredApp.request('/internal/cron/notify-expiring', {
      method: 'POST',
      headers: { 'X-Api-Key': 'wrong-key' },
    });
    assert.equal(res401.status, 401);

    const res200 = await configuredApp.request('/internal/cron/notify-expiring', {
      method: 'POST',
      headers: {
        'X-Api-Key': 'super-secret-platform-key-123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ days_ahead: 7 }),
    });
    assert.equal(res200.status, 200);
    const json = (await res200.json()) as { data: { matched: number; notified: number } };
    assert.equal(json.data.matched, 1);
    assert.equal(json.data.notified, 1);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].event_type, 'platform.subscription.expiring_soon');
  });
});
