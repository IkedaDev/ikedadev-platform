import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { requireAuth } from './middleware/auth.js';
import { createQStashWebhooksRoutes } from './routes/qstashWebhooks.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('Public Upstash QStash Callback Proxy (/webhooks/qstash/:service/v1/internal/qstash/:action)', () => {
  function buildApp(urls?: { identity: string; content: string; catalog: string; offers: string }) {
    const app = new Hono();
    app.route(
      '/webhooks/qstash',
      createQStashWebhooksRoutes({
        getServiceBaseUrls: () =>
          urls ?? {
            identity: 'http://ikeda-monolith-svc:8080/identity',
            content: 'http://ikeda-monolith-svc:8080/content',
            catalog: 'http://ikeda-monolith-svc:8080/catalog',
            offers: 'http://ikeda-monolith-svc:8080/offers',
          },
      }),
    );
    app.use('/api/*', requireAuth);
    return app;
  }

  it('forwards all 4 allowlisted routes preserving exact raw body bytes and Upstash-Signature without requiring session or JWT', async () => {
    const allowedCases = [
      {
        path: '/webhooks/qstash/identity/v1/internal/qstash/flush-webhooks',
        expectedTarget: 'http://ikeda-monolith-svc:8080/identity/v1/internal/qstash/flush-webhooks',
      },
      {
        path: '/webhooks/qstash/content/v1/internal/qstash/publish',
        expectedTarget: 'http://ikeda-monolith-svc:8080/content/v1/internal/qstash/publish',
      },
      {
        path: '/webhooks/qstash/content/v1/internal/qstash/flush-webhooks',
        expectedTarget: 'http://ikeda-monolith-svc:8080/content/v1/internal/qstash/flush-webhooks',
      },
      {
        path: '/webhooks/qstash/catalog/v1/internal/qstash/flush-webhooks',
        expectedTarget: 'http://ikeda-monolith-svc:8080/catalog/v1/internal/qstash/flush-webhooks',
      },
      {
        path: '/webhooks/qstash/offers/v1/internal/qstash/flush-webhooks',
        expectedTarget: 'http://ikeda-monolith-svc:8080/offers/v1/internal/qstash/flush-webhooks',
      },
    ];

    const app = buildApp();
    // Deliberately non-canonical whitespace to verify raw bytes are never re-serialized
    const exactRawBody = '{ "tenant_id":  "11111111-1111-4111-8111-111111111111" , "webhook_id" : "22222222-2222-4222-8222-222222222222" }';

    for (const tc of allowedCases) {
      let capturedUrl = '';
      let capturedMethod = '';
      let capturedBody = '';
      let capturedHeaders: Record<string, string> = {};

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = String(init?.method ?? '');
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        if (init?.body instanceof ArrayBuffer) {
          capturedBody = Buffer.from(init.body).toString('utf8');
        } else {
          capturedBody = String(init?.body ?? '');
        }
        return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const res = await app.request(tc.path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Upstash-Signature': 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
          'Upstash-Message-Id': 'msg_12345',
          'Upstash-Retried': '1',
          'User-Agent': 'Upstash-QStash',
        },
        body: exactRawBody,
      });

      assert.equal(res.status, 200);
      assert.equal(capturedMethod, 'POST');
      assert.equal(capturedUrl, tc.expectedTarget);
      assert.equal(capturedBody, exactRawBody);
      assert.equal(capturedHeaders['Upstash-Signature'], 'eyJhbGciOiJIUzI1NiJ9.payload.sig');
      assert.equal(capturedHeaders['Content-Type'], 'application/json');
      assert.equal(capturedHeaders['Upstash-Message-Id'], 'msg_12345');
      assert.equal(capturedHeaders['Upstash-Retried'], '1');
      assert.equal(capturedHeaders['User-Agent'], 'Upstash-QStash');
    }
  });

  it('works transparently in standalone microservices / hybrid mode without prefix duplication', async () => {
    let capturedUrl = '';
    globalThis.fetch = (async (input: unknown) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = buildApp({
      identity: 'http://ikeda-monolith-svc:8080/identity/',
      content: 'http://content-api-svc:8086/',
      catalog: 'http://catalog-api-svc:8083',
      offers: 'http://offers-api-svc:8090',
    });

    const res = await app.request('/webhooks/qstash/content/v1/internal/qstash/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Upstash-Signature': 'jwt-sig',
      },
      body: '{"article_id":"abc"}',
    });

    assert.equal(res.status, 200);
    assert.equal(capturedUrl, 'http://content-api-svc:8086/v1/internal/qstash/publish');
  });

  it('rejects disallowed services and actions with 404 QSTASH_ROUTE_NOT_ALLOWED without calling upstream', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('should not be called', { status: 200 });
    }) as typeof fetch;

    const app = buildApp();
    const disallowedPaths = [
      '/webhooks/qstash/billing/v1/internal/qstash/flush-webhooks',
      '/webhooks/qstash/events/v1/internal/qstash/publish',
      '/webhooks/qstash/identity/v1/internal/qstash/publish',
      '/webhooks/qstash/catalog/v1/internal/qstash/publish',
      '/webhooks/qstash/offers/v1/internal/qstash/publish',
      '/webhooks/qstash/content/v1/internal/qstash/delete-all',
    ];

    for (const path of disallowedPaths) {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Upstash-Signature': 'sig' },
        body: '{}',
      });
      assert.equal(res.status, 404, `Expected 404 for ${path}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'QSTASH_ROUTE_NOT_ALLOWED');
    }

    assert.equal(fetchCalled, false);
  });

  it('propagates upstream 401 status when Rust rejects invalid Upstash-Signature', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid signature' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const app = buildApp();
    const res = await app.request('/webhooks/qstash/content/v1/internal/qstash/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });

    assert.equal(res.status, 401);
  });
});
