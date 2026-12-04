import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IkedaApiError,
  IkedaSecurityError,
  IkedaValidationError,
  createIkedaClient,
} from '../src/index.js';

describe('Security & Validation invariants', () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalDocument = (globalThis as Record<string, unknown>).document;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = originalDocument;
    }
  });

  it('blocks apiKey instantiation when window is defined (browser guard)', () => {
    (globalThis as Record<string, unknown>).window = {};

    expect(() =>
      createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
        auth: { type: 'apiKey', apiKey: 'ik_live_secret_123' },
      }),
    ).toThrow(IkedaSecurityError);
  });

  it('blocks apiKey instantiation when document is defined (browser guard)', () => {
    (globalThis as Record<string, unknown>).document = {};

    expect(() =>
      createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
        auth: { type: 'apiKey', apiKey: 'ik_live_secret_123' },
      }),
    ).toThrow(IkedaSecurityError);
  });

  it('allows bearer and none auth modes in browser environments', () => {
    (globalThis as Record<string, unknown>).window = {};

    expect(() =>
      createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
        auth: { type: 'none' },
      }),
    ).not.toThrow();

    expect(() =>
      createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
        auth: { type: 'bearer', token: 'eyJhbGciOiJSUzI1NiJ9.payload.sig' },
      }),
    ).not.toThrow();
  });

  it('rejects mixing apiKey and bearer token properties in runtime config', () => {
    expect(() =>
      createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
        auth: {
          type: 'apiKey',
          apiKey: 'ik_secret',
          token: 'jwt_token',
        } as unknown as { type: 'apiKey'; apiKey: string },
      }),
    ).toThrow(IkedaSecurityError);
  });

  it('rejects auth headers injected via defaultHeaders', () => {
    for (const forbidden of ['X-Api-Key', 'Authorization', 'Cookie', 'X-Serverless-Authorization']) {
      expect(() =>
        createIkedaClient({
          routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
          auth: { type: 'none' },
          defaultHeaders: { [forbidden]: 'leaked-value' },
        }),
      ).toThrow(IkedaSecurityError);
    }
  });

  it('never leaks X-Api-Key or Authorization secrets inside thrown errors or JSON', async () => {
    const secretApiKey = 'ik_live_SUPER_SECRET_KEY_999';
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          message: 'Unauthorized',
          data: null,
          timestamp: '2026-12-04T12:00:00Z',
        }),
        {
          status: 401,
          headers: { 'content-type': 'application/json', 'x-request-id': 'req-sec-1' },
        },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: secretApiKey },
      fetch: mockFetch,
      retry: false,
    });

    let caught: unknown;
    try {
      await client.content.listCategories();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(IkedaApiError);
    const serialized = JSON.stringify(caught);
    expect(serialized).not.toContain(secretApiKey);
    expect(serialized).not.toContain('X-Api-Key');
    expect(serialized).not.toContain('Authorization');
    expect((caught as IkedaApiError).requestId).toBe('req-sec-1');
  });

  it('encodes path parameters with encodeURIComponent to prevent path traversal', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { id: '1', slug: 'safe' },
          timestamp: '2026-12-04T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com/' },
      auth: { type: 'apiKey', apiKey: 'ik_test_123' },
      fetch: mockFetch,
    });

    await client.content.getArticleBySlug('../admin/secret?x=1');
    await client.content.getSectionByKey('hero/../../evil');

    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://api.example.com/content/v1/articles/by-slug/..%2Fadmin%2Fsecret%3Fx%3D1',
      expect.any(Object),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://api.example.com/content/v1/sections/by-key/hero%2F..%2F..%2Fevil',
      expect.any(Object),
    );
  });

  it('validates UUID format before emitting network requests in getById methods', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
      auth: { type: 'apiKey', apiKey: 'ik_test_123' },
      fetch: mockFetch,
    });

    await expect(client.catalog.getItemById('not-a-uuid')).rejects.toThrow(IkedaValidationError);
    await expect(client.identity.getTenant('12345')).rejects.toThrow(IkedaValidationError);
    await expect(
      client.catalog.getItemsBatch(['550e8400-e29b-41d4-a716-446655440000', 'bad-id']),
    ).rejects.toThrow(IkedaValidationError);

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
