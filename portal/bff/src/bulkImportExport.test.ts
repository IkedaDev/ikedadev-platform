import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { itemsRoutes } from './routes/catalog/index.js';
import { clientsRoutes } from './routes/clients.js';
import { telemetryClient } from './clients/telemetryClient.js';

const originalFetch = globalThis.fetch;
const originalEmitAudit = telemetryClient.emitAuditEventAsync;

afterEach(() => {
  globalThis.fetch = originalFetch;
  telemetryClient.emitAuditEventAsync = originalEmitAudit;
});

function buildTestApp(roles: string[], authorization = 'Bearer jwt-tenant-a') {
  const app = new Hono<{
    Variables: {
      authorization?: string;
      actorId?: string;
      tenantId?: string;
      roles?: string[];
      features?: string[];
      requestId?: string;
      authMethod?: 'session' | 'bearer';
    };
  }>();
  app.use('*', async (c, next) => {
    c.set('authorization', authorization);
    c.set('tenantId', '11111111-1111-4111-8111-111111111111');
    c.set('actorId', 'user-1');
    c.set('roles', roles);
    c.set('features', ['crm', 'catalog', 'telemetry']);
    c.set('authMethod', 'session');
    c.set('requestId', 'req-bulk-test');
    await next();
  });
  app.route('/api/clients', clientsRoutes);
  app.route('/api/items', itemsRoutes);
  return app;
}

describe('Portal BFF — Bulk Import & Export Security, Limits, RBAC, and Audit', () => {
  it('POST /api/clients/bulk enforces 422 when > 200 items and 403 without crm:write', async () => {
    const readOnlyApp = buildTestApp(['crm:read']);
    const forbiddenRes = await readOnlyApp.request('/api/clients/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        duplicate_mode: 'SKIP',
        items: [{ full_name: 'Ana' }],
      }),
    });
    assert.equal(forbiddenRes.status, 403);

    const writeApp = buildTestApp(['crm:write']);
    const tooMany = Array.from({ length: 201 }, (_, i) => ({ full_name: `Client ${i}` }));
    const limitRes = await writeApp.request('/api/clients/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duplicate_mode: 'SKIP', items: tooMany }),
    });
    assert.equal(limitRes.status, 422);
  });

  it('POST /api/clients/bulk strips tenant_id, forwards Bearer without X-Api-Key, and emits 1 PII-free AUDIT event', async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: { items?: Array<Record<string, unknown>> } = {};
    const auditEvents: Array<{ event_name: string; [key: string]: unknown }> = [];

    telemetryClient.emitAuditEventAsync = ((event) => {
      auditEvents.push(event as unknown as { event_name: string; [key: string]: unknown });
    }) as typeof telemetryClient.emitAuditEventAsync;

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as {
        items?: Array<Record<string, unknown>>;
      };
      return new Response(
        JSON.stringify({
          success: true,
          data: { created: 1, updated: 0, skipped: 0, failed: 0, errors: [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = buildTestApp(['crm:write'], 'Bearer jwt-tenant-a-secret');
    const res = await app.request('/api/clients/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        duplicate_mode: 'UPSERT',
        items: [
          {
            tenant_id: '22222222-2222-4222-8222-222222222222',
            full_name: 'Sofía Privada',
            email: 'sofia.pii@example.com',
            tax_id: '12.345.678-9',
          },
        ],
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(capturedHeaders.Authorization ?? capturedHeaders.authorization, 'Bearer jwt-tenant-a-secret');
    assert.equal(capturedHeaders['X-Api-Key'] ?? capturedHeaders['x-api-key'], undefined);

    const forwardedItems = capturedBody.items ?? [];
    assert.equal(forwardedItems.length, 1);
    assert.equal('tenant_id' in forwardedItems[0], false, 'tenant_id must be stripped by Zod');

    assert.equal(auditEvents.length, 1, 'Exactly one AUDIT event must be emitted');
    const auditJson = JSON.stringify(auditEvents[0]);
    assert.equal(auditEvents[0].event_name, 'clients.bulk_imported');
    assert.equal(auditJson.includes('sofia.pii@example.com'), false, 'No email PII in AUDIT');
    assert.equal(auditJson.includes('12.345.678-9'), false, 'No tax_id PII in AUDIT');
    assert.equal(auditJson.includes('Sofía Privada'), false, 'No name PII in AUDIT');
  });

  it('POST /api/items/bulk enforces 422 > 200 items, 403 without catalog:write, and emits 1 AUDIT event', async () => {
    const readOnlyApp = buildTestApp(['catalog:read']);
    const forbiddenRes = await readOnlyApp.request('/api/items/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        duplicate_mode: 'SKIP',
        items: [{ item_type: 'PRODUCT', name: 'Shampoo', base_price: 5000 }],
      }),
    });
    assert.equal(forbiddenRes.status, 403);

    const writeApp = buildTestApp(['catalog:write']);
    const tooMany = Array.from({ length: 201 }, (_, i) => ({
      item_type: 'PRODUCT',
      name: `Item ${i}`,
      base_price: 1000,
    }));
    const limitRes = await writeApp.request('/api/items/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duplicate_mode: 'SKIP', items: tooMany }),
    });
    assert.equal(limitRes.status, 422);

    const auditEvents: Array<{ event_name: string; [key: string]: unknown }> = [];
    telemetryClient.emitAuditEventAsync = ((event) => {
      auditEvents.push(event as unknown as { event_name: string; [key: string]: unknown });
    }) as typeof telemetryClient.emitAuditEventAsync;

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { created: 1, updated: 0, skipped: 0, failed: 0, errors: [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const okRes = await writeApp.request('/api/items/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        duplicate_mode: 'UPSERT',
        items: [{ item_type: 'PRODUCT', name: 'Shampoo', base_price: 5000 }],
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].event_name, 'catalog.bulk_imported');
  });

  it('GET /api/clients/export forwards Bearer JWT, signals truncated=true when > 2000, and emits 1 AUDIT event', async () => {
    const capturedAuthHeaders: string[] = [];
    const auditEvents: Array<{ event_name: string; [key: string]: unknown }> = [];

    telemetryClient.emitAuditEventAsync = ((event) => {
      auditEvents.push(event as unknown as { event_name: string; [key: string]: unknown });
    }) as typeof telemetryClient.emitAuditEventAsync;

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuthHeaders.push(headers.Authorization ?? headers.authorization ?? '');
      assert.equal(headers['X-Api-Key'] ?? headers['x-api-key'], undefined);
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        pagination?: { page?: number; limit?: number };
      };
      const page = body.pagination?.page ?? 1;
      const limit = body.pagination?.limit ?? 100;
      const data = Array.from({ length: limit }, (_, idx) => ({
        id: `id-${page}-${idx}`,
        full_name: `Client ${page}-${idx}`,
        email: `c${page}_${idx}@example.com`,
      }));
      return new Response(
        JSON.stringify({
          success: true,
          data,
          pagination: {
            page,
            limit,
            total_items: 2500,
            total_pages: 25,
            has_next_page: page < 25,
            has_prev_page: page > 1,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const app = buildTestApp(['crm:read'], 'Bearer jwt-export-user');
    const res = await app.request('/api/clients/export?search=ana');
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      data: unknown[];
      truncated: boolean;
      total_available: number;
      max_rows: number;
    };

    assert.equal(json.data.length, 2000);
    assert.equal(json.truncated, true);
    assert.equal(json.total_available, 2500);
    assert.equal(json.max_rows, 2000);
    assert.ok(capturedAuthHeaders.every((h) => h === 'Bearer jwt-export-user'));
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].event_name, 'clients.exported');
  });
});
