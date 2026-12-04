import { describe, expect, it, vi } from 'vitest';
import { IkedaValidationError, createIkedaClient, type SiteSection } from '../src/index.js';
import { LruEtagCache, deriveTenantScope, sectionsLoader } from '../src/astro/index.js';

function makeSection(tenantId: string, headline: string): SiteSection {
  return {
    id: '550e8400-e29b-41d4-a716-446655440010',
    tenant_id: tenantId,
    section_key: 'hero',
    title: 'Hero',
    description: null,
    display_order: 0,
    fields_schema: [],
    content: { headline },
    status: 'PUBLISHED',
    is_structure_locked: false,
    published_at: '2026-12-04T10:00:00Z',
    updated_by: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-04T10:00:00Z',
    deleted_at: null,
  };
}

describe('LruEtagCache multi-tenant isolation, LRU eviction & 304 behavior', () => {
  it('isolates Tenant A and Tenant B API keys on the same cache instance without storing raw keys', async () => {
    const cache = new LruEtagCache({ maxEntries: 10, defaultTtlMs: 60_000 });
    const keyA = 'ik_live_TENANT_A_SECRET';
    const keyB = 'ik_live_TENANT_B_SECRET';

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const headers = init?.headers as Headers;
      const apiKey = headers.get('X-Api-Key');
      const section =
        apiKey === keyA
          ? makeSection('tenant-a', 'Hello Tenant A')
          : makeSection('tenant-b', 'Hello Tenant B');
      return new Response(
        JSON.stringify({ success: true, data: section, timestamp: '2026-12-04T12:00:00Z' }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            etag: apiKey === keyA ? '"etag-a"' : '"etag-b"',
            'cache-control': 'private, max-age=60',
          },
        },
      );
    });

    const clientA = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: keyA },
      fetch: mockFetch,
    });
    const clientB = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: keyB },
      fetch: mockFetch,
    });

    const resA1 = await cache.getSectionByKey(clientA, 'hero');
    const resB1 = await cache.getSectionByKey(clientB, 'hero');
    const resA2 = await cache.getSectionByKey(clientA, 'hero');

    expect(resA1.data.content.headline).toBe('Hello Tenant A');
    expect(resB1.data.content.headline).toBe('Hello Tenant B');
    // Private responses ARE cached server-side and isolated per tenantScope
    expect(resA2.fromCache).toBe(true);
    expect(resA2.data.content.headline).toBe('Hello Tenant A');
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Ensure raw secrets never appear in derived scopes
    const scopeA = await deriveTenantScope(`apiKey:${keyA}`);
    expect(scopeA).not.toContain(keyA);
    expect(scopeA).toMatch(/^t_[0-9a-f]{32}$/);
  });

  it('prevents collisions when a dynamic bearer token function returns two different tokens on the same cache', async () => {
    const cache = new LruEtagCache({ maxEntries: 10, defaultTtlMs: 60_000 });
    let activeToken = 'jwt-tenant-alpha';

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const headers = init?.headers as Headers;
      const auth = headers.get('Authorization');
      const section =
        auth === 'Bearer jwt-tenant-alpha'
          ? makeSection('tenant-alpha', 'Alpha Brand')
          : makeSection('tenant-beta', 'Beta Brand');
      return new Response(
        JSON.stringify({ success: true, data: section, timestamp: '2026-12-04T12:00:00Z' }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            etag: auth === 'Bearer jwt-tenant-alpha' ? '"etag-alpha"' : '"etag-beta"',
            'cache-control': 'private, max-age=60',
          },
        },
      );
    });

    const dynamicClient = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'bearer', token: () => activeToken },
      fetch: mockFetch,
    });

    const alpha1 = await cache.getSectionByKey(dynamicClient, 'hero');
    expect(alpha1.fromCache).toBe(false);
    expect(alpha1.data.content.headline).toBe('Alpha Brand');

    // Switch dynamic token to Tenant Beta on the SAME client and cache
    activeToken = 'jwt-tenant-beta';
    const beta1 = await cache.getSectionByKey(dynamicClient, 'hero');
    expect(beta1.fromCache).toBe(false);
    expect(beta1.data.content.headline).toBe('Beta Brand');

    // Switch back to Tenant Alpha -> hits Tenant Alpha's isolated cache entry
    activeToken = 'jwt-tenant-alpha';
    const alpha2 = await cache.getSectionByKey(dynamicClient, 'hero');
    expect(alpha2.fromCache).toBe(true);
    expect(alpha2.data.content.headline).toBe('Alpha Brand');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects caching when auth.type is "none" and no explicit tenantScope is provided', async () => {
    const cache = new LruEtagCache();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'none' },
      fetch: vi.fn<typeof fetch>(),
    });

    await expect(cache.getSectionByKey(client, 'hero')).rejects.toThrow(IkedaValidationError);
  });

  it('respects Cache-Control: no-store and never stores entries in cache', async () => {
    const cache = new LruEtagCache({ maxEntries: 10, defaultTtlMs: 60_000 });
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: makeSection('t1', 'No Store'),
          timestamp: '2026-12-04T12:00:00Z',
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            etag: '"etag-nostore"',
            'cache-control': 'no-store, max-age=0',
          },
        },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_t1' },
      fetch: mockFetch,
    });

    await cache.getSectionByKey(client, 'hero');
    await cache.getSectionByKey(client, 'hero');

    expect(cache.size).toBe(0);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('revalidates via If-None-Match and returns cached data on 304 Not Modified', async () => {
    const cache = new LruEtagCache({ maxEntries: 10 });
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: makeSection('t1', 'Cached Hero'),
            timestamp: '2026-12-04T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"v1-etag"',
              'cache-control': 'public, max-age=60',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: {
            etag: '"v1-etag"',
            'cache-control': 'public, max-age=60',
          },
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_t1' },
      fetch: mockFetch,
    });

    const first = await cache.getSectionByKey(client, 'hero');
    expect(first.fromCache).toBe(false);
    expect(first.revalidated).toBe(false);

    const second = await cache.getSectionByKey(client, 'hero');
    expect(second.fromCache).toBe(true);
    expect(second.revalidated).toBe(true);
    expect(second.data.content.headline).toBe('Cached Hero');

    const sentHeaders = mockFetch.mock.calls[1]?.[1]?.headers as Headers;
    expect(sentHeaders.get('If-None-Match')).toBe('"v1-etag"');
  });

  it('evicts least-recently-used entries when exceeding maxEntries', () => {
    const cache = new LruEtagCache({ maxEntries: 2 });
    const scope = 't_scope_1';

    cache.set(scope, 'GET', 'https://api.ikeda.dev/1', { data: 1, storedAt: 1 });
    cache.set(scope, 'GET', 'https://api.ikeda.dev/2', { data: 2, storedAt: 2 });

    // Access /1 so /2 becomes least recently used
    expect(cache.get(scope, 'GET', 'https://api.ikeda.dev/1')?.data).toBe(1);

    // Inserting /3 must evict /2
    cache.set(scope, 'GET', 'https://api.ikeda.dev/3', { data: 3, storedAt: 3 });

    expect(cache.size).toBe(2);
    expect(cache.get(scope, 'GET', 'https://api.ikeda.dev/1')?.data).toBe(1);
    expect(cache.get(scope, 'GET', 'https://api.ikeda.dev/2')).toBeUndefined();
    expect(cache.get(scope, 'GET', 'https://api.ikeda.dev/3')?.data).toBe(3);
  });

  it('loads sections cleanly through sectionsLoader without requiring Astro runtime', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: [makeSection('t1', 'Loader Hero')],
          timestamp: '2026-12-04T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_t1' },
      fetch: mockFetch,
    });

    const entries = new Map<string, Record<string, unknown>>();
    const loader = sectionsLoader({ client });
    await loader.load({
      store: {
        clear: () => entries.clear(),
        set: ({ id, data }) => {
          entries.set(id, data);
          return true;
        },
      },
    });

    expect(entries.get('hero')).toMatchObject({ section_key: 'hero' });
  });
});
