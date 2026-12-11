import { describe, expect, it, vi } from 'vitest';
import {
  IkedaValidationError,
  createIkedaClient,
  type Tenant,
} from '../src/index.js';
import { clearAstroSiteStatusCache, getAstroSiteStatus } from '../src/astro/index.js';

const TENANT_A_ID = '550e8400-e29b-41d4-a716-446655440001';
const TENANT_B_ID = '550e8400-e29b-41d4-a716-446655440002';

function makeTenant(id: string, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE'): Tenant {
  return {
    id,
    slug: `tenant-${id.slice(-4)}`,
    name: `Tenant ${id.slice(-4)}`,
    status,
    config: {},
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    deleted_at: null,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('IkedaClient.getSiteStatus()', () => {
  it('returns ACTIVE in a single call to GET /v1/tenants/me/status without extra GET /v1/tenants/{id}', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { status: 'ACTIVE', reasons: [], primary_reason: null },
        timestamp: '2026-12-11T12:00:00Z',
      }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_A_ID });
    expect(result.suspended).toBe(false);
    expect(result.status).toBe('ACTIVE');
    expect(result.httpStatus).toBe(200);
    expect(result.reasons).toEqual([]);
    expect(result.reason).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(String(mockFetch.mock.calls[0]?.[0])).toBe(
      'https://api.example.com/identity/v1/tenants/me/status',
    );
  });

  it('returns SUSPENDED with reason and reasons from GET /v1/tenants/me/status', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          status: 'SUSPENDED',
          reasons: ['BILLING', 'ADMIN'],
          primary_reason: 'ADMIN',
        },
        timestamp: '2026-12-11T12:00:00Z',
      }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_suspended' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus();
    expect(result.suspended).toBe(true);
    expect(result.status).toBe('SUSPENDED');
    expect(result.httpStatus).toBe(200);
    expect(result.reason).toBe('ADMIN');
    expect(result.reasons).toEqual(['BILLING', 'ADMIN']);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to legacy GET /v1/tenants/{id} when /v1/tenants/me/status returns 404', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, message: 'Not Found', data: { code: 'NOT_FOUND' } },
          404,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: makeTenant(TENANT_A_ID, 'ACTIVE'),
          timestamp: '2026-12-11T12:00:00Z',
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_A_ID });
    expect(result.suspended).toBe(false);
    expect(result.status).toBe('ACTIVE');
    expect(result.tenant?.id).toBe(TENANT_A_ID);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(String(mockFetch.mock.calls[1]?.[0])).toBe(
      `https://api.example.com/identity/v1/tenants/${TENANT_A_ID}`,
    );
  });

  it('returns SUSPENDED with reason=UNKNOWN without throwing on 401 Unauthorized', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          message: 'Invalid or revoked API key',
          data: { code: 'UNAUTHORIZED' },
          timestamp: '2026-12-09T12:00:00Z',
        },
        401,
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_suspended_key' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_A_ID });
    expect(result.suspended).toBe(true);
    expect(result.status).toBe('SUSPENDED');
    expect(result.httpStatus).toBe(401);
    expect(result.reason).toBe('UNKNOWN');
    expect(result.reasons).toEqual([]);
  });

  it('returns ERROR (never SUSPENDED) on 500 Internal Server Error', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          message: 'Internal server error',
          data: { code: 'INTERNAL_SERVER_ERROR' },
          timestamp: '2026-12-09T12:00:00Z',
        },
        500,
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_A_ID });
    expect(result.suspended).toBe(false);
    expect(result.status).toBe('ERROR');
    expect(result.httpStatus).toBe(500);
  });

  it('returns ERROR (never SUSPENDED) on transient network failure', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'));

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_A_ID });
    expect(result.suspended).toBe(false);
    expect(result.status).toBe('ERROR');
    expect(result.httpStatus).toBeUndefined();
    expect(result.code).toBe('NETWORK_ERROR');
  });

  it('classifies 403 on GET /v1/tenants/{tenantId} strictly as ERROR (never ACTIVE)', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          message: 'Insufficient scope: platform:admin required to access other tenants',
          data: { code: 'FORBIDDEN' },
          timestamp: '2026-12-09T12:00:00Z',
        },
        403,
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const result = await client.getSiteStatus({ tenantId: TENANT_B_ID });
    expect(result.suspended).toBe(false);
    expect(result.status).toBe('ERROR');
    expect(result.httpStatus).toBe(403);
  });

  it('classifies 403 MODULE_DISABLED on domain probe as ACTIVE, but other 403 codes as ERROR', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            message: 'Module site_sections is disabled for this tenant',
            data: { code: 'MODULE_DISABLED' },
            timestamp: '2026-12-09T12:00:00Z',
          },
          403,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            message: 'Forbidden scope',
            data: { code: 'FORBIDDEN' },
            timestamp: '2026-12-09T12:00:00Z',
          },
          403,
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const disabledModuleRes = await client.getSiteStatus({
      probe: { service: 'content', path: '/v1/sections' },
    });
    expect(disabledModuleRes.suspended).toBe(false);
    expect(disabledModuleRes.status).toBe('ACTIVE');
    expect(disabledModuleRes.httpStatus).toBe(403);
    expect(disabledModuleRes.code).toBe('MODULE_DISABLED');

    const forbiddenRes = await client.getSiteStatus({
      probe: { service: 'content', path: '/v1/sections' },
    });
    expect(forbiddenRes.suspended).toBe(false);
    expect(forbiddenRes.status).toBe('ERROR');
    expect(forbiddenRes.httpStatus).toBe(403);
    expect(forbiddenRes.code).toBe('FORBIDDEN');
  });

  it('still throws IkedaValidationError when an invalid tenantId UUID is passed', async () => {
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: vi.fn<typeof fetch>(),
    });

    await expect(client.getSiteStatus({ tenantId: 'not-a-uuid' })).rejects.toThrow(
      IkedaValidationError,
    );
  });
});

describe('getAstroSiteStatus() memoization & multi-tenant isolation', () => {
  it('memoizes per client instance during SSG builds and never crosses status between two tenants', async () => {
    const fetchA = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        success: true,
        data: makeTenant(TENANT_A_ID, 'ACTIVE'),
        timestamp: '2026-12-09T12:00:00Z',
      }),
    );
    const fetchB = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          success: false,
          message: 'Unauthorized',
          data: { code: 'UNAUTHORIZED' },
          timestamp: '2026-12-09T12:00:00Z',
        },
        401,
      ),
    );

    const clientA = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: fetchA,
    });
    const clientB = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_b' },
      retry: false,
      fetch: fetchB,
    });

    // Repeated calls on clientA hit network only once
    const a1 = await getAstroSiteStatus(clientA, { tenantId: TENANT_A_ID });
    const a2 = await getAstroSiteStatus(clientA, { tenantId: TENANT_A_ID });
    expect(a1.status).toBe('ACTIVE');
    expect(a2.status).toBe('ACTIVE');
    expect(fetchA).toHaveBeenCalledTimes(1);

    // clientB gets its own isolated SUSPENDED status without reading clientA's memo
    const b1 = await getAstroSiteStatus(clientB, { tenantId: TENANT_B_ID });
    const b2 = await getAstroSiteStatus(clientB, { tenantId: TENANT_B_ID });
    expect(b1.suspended).toBe(true);
    expect(b1.status).toBe('SUSPENDED');
    expect(b2.status).toBe('SUSPENDED');
    expect(fetchB).toHaveBeenCalledTimes(1);

    // Clearing cache for clientA forces a fresh fetch without affecting clientB
    clearAstroSiteStatusCache(clientA);
    await getAstroSiteStatus(clientA, { tenantId: TENANT_A_ID });
    await getAstroSiteStatus(clientB, { tenantId: TENANT_B_ID });
    expect(fetchA).toHaveBeenCalledTimes(2);
    expect(fetchB).toHaveBeenCalledTimes(1);
  });

  it('automatically disables memoization when client uses dynamic bearer auth (SSR multi-tenant safety)', async () => {
    let activeToken = 'jwt_tenant_a';
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const headers = init?.headers as Headers;
      const auth = headers.get('Authorization');
      if (auth === 'Bearer jwt_tenant_a') {
        return jsonResponse({
          success: true,
          data: makeTenant(TENANT_A_ID, 'ACTIVE'),
          timestamp: '2026-12-09T12:00:00Z',
        });
      }
      return jsonResponse(
        {
          success: false,
          message: 'Unauthorized',
          data: { code: 'UNAUTHORIZED' },
          timestamp: '2026-12-09T12:00:00Z',
        },
        401,
      );
    });

    const dynamicClient = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'bearer', token: () => activeToken },
      retry: false,
      fetch: mockFetch,
    });

    const resA = await getAstroSiteStatus(dynamicClient, { tenantId: TENANT_A_ID });
    expect(resA.status).toBe('ACTIVE');
    expect(resA.suspended).toBe(false);

    // Next SSR request on same client instance resolves a different tenant's token
    activeToken = 'jwt_tenant_b_suspended';
    const resB = await getAstroSiteStatus(dynamicClient, { tenantId: TENANT_A_ID });
    expect(resB.status).toBe('SUSPENDED');
    expect(resB.suspended).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not cache transient ERROR results so subsequent calls recover', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('temporary network glitch'))
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: makeTenant(TENANT_A_ID, 'ACTIVE'),
          timestamp: '2026-12-09T12:00:00Z',
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_live_tenant_a' },
      retry: false,
      fetch: mockFetch,
    });

    const first = await getAstroSiteStatus(client, { tenantId: TENANT_A_ID });
    expect(first.status).toBe('ERROR');
    expect(first.suspended).toBe(false);

    const second = await getAstroSiteStatus(client, { tenantId: TENANT_A_ID });
    expect(second.status).toBe('ACTIVE');
    expect(second.suspended).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
