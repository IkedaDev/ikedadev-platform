import { describe, expect, it, vi } from 'vitest';
import {
  IkedaApiError,
  IkedaTimeoutError,
  IkedaValidationError,
  createIkedaClient,
} from '../src/index.js';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('HttpClient routing, retries, timeouts and headers', () => {
  it('resolves monolith prefixes and normalizes trailing slashes', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({ success: true, data: [], timestamp: '2026-12-04T12:00:00Z' }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://monolith.ikeda.dev///' },
      auth: { type: 'apiKey', apiKey: 'ik_test_key' },
      fetch: mockFetch,
    });

    await client.content.listCategories();
    await client.catalog.listCategories();

    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://monolith.ikeda.dev/content/v1/categories',
      expect.any(Object),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://monolith.ikeda.dev/catalog/v1/categories',
      expect.any(Object),
    );
  });

  it('supports microservices routing mode and validates missing service URLs', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ success: true, data: [], timestamp: '2026-12-04T12:00:00Z' }),
    );

    const client = createIkedaClient({
      routing: {
        mode: 'microservices',
        urls: {
          content: 'https://content.ikeda.dev/',
        },
      },
      auth: { type: 'apiKey', apiKey: 'ik_test_key' },
      fetch: mockFetch,
    });

    await client.content.listCategories();
    expect(mockFetch).toHaveBeenCalledWith(
      'https://content.ikeda.dev/v1/categories',
      expect.any(Object),
    );

    await expect(client.catalog.listCategories()).rejects.toThrow(IkedaValidationError);
  });

  it('retries idempotent GET on 503 and 429 (respecting Retry-After)', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, message: 'Rate limited', data: null, timestamp: '2026-12-04T12:00:00Z' },
          429,
          { 'retry-after': '0' },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, message: 'Unavailable', data: null, timestamp: '2026-12-04T12:00:00Z' },
          503,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: [], timestamp: '2026-12-04T12:00:00Z' }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_test' },
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 10 },
      fetch: mockFetch,
    });

    const categories = await client.content.listCategories();
    expect(categories).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('never retries POST without idempotencyKey, but retries POST with idempotencyKey', async () => {
    const fail503 = () =>
      jsonResponse(
        { success: false, message: 'Bad Gateway', data: null, timestamp: '2026-12-04T12:00:00Z' },
        503,
      );

    const mockFetchNoKey = vi.fn<typeof fetch>().mockResolvedValue(fail503());
    const clientNoKey = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_test' },
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
      fetch: mockFetchNoKey,
    });

    await expect(clientNoKey.content.searchArticles()).rejects.toThrow(IkedaApiError);
    expect(mockFetchNoKey).toHaveBeenCalledTimes(1);

    const mockFetchWithKey = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(fail503())
      .mockResolvedValueOnce(
        jsonResponse({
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
          timestamp: '2026-12-04T12:00:00Z',
        }),
      );

    const clientWithKey = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_test' },
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
      fetch: mockFetchWithKey,
    });

    const page = await clientWithKey.content.searchArticles(undefined, {
      idempotencyKey: 'idem-search-1',
    });
    expect(page.data).toEqual([]);
    expect(mockFetchWithKey).toHaveBeenCalledTimes(2);

    const sentHeaders = mockFetchWithKey.mock.calls[0]?.[1]?.headers as Headers;
    expect(sentHeaders.get('Idempotency-Key')).toBe('idem-search-1');
  });

  it('propagates X-Request-Id and attaches X-Serverless-Authorization without overwriting Authorization', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { success: true, data: [], timestamp: '2026-12-04T12:00:00Z' },
        200,
        { 'x-request-id': 'req-server-echo' },
      ),
    );

    const getServerlessAuthToken = vi.fn(async (audience: string) => `gcp-id-token-for:${audience}`);

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://run.ikeda.dev' },
      auth: { type: 'bearer', token: async () => 'user-jwt-abc' },
      getServerlessAuthToken,
      fetch: mockFetch,
    });

    const res = await client.content.listSections(
      { status: 'PUBLISHED' },
      { requestId: 'req-client-1' },
    );

    expect(res.requestId).toBe('req-server-echo');
    expect(getServerlessAuthToken).toHaveBeenCalledWith('https://run.ikeda.dev');

    const sentHeaders = mockFetch.mock.calls[0]?.[1]?.headers as Headers;
    expect(sentHeaders.get('X-Request-Id')).toBe('req-client-1');
    expect(sentHeaders.get('Authorization')).toBe('Bearer user-jwt-abc');
    expect(sentHeaders.get('X-Serverless-Authorization')).toBe(
      'Bearer gcp-id-token-for:https://run.ikeda.dev',
    );
    expect(sentHeaders.has('X-Api-Key')).toBe(false);
  });

  it('throws IkedaTimeoutError when request exceeds timeoutMs', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
          });
        }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_test' },
      timeoutMs: 25,
      retry: false,
      fetch: mockFetch,
    });

    await expect(client.content.listCategories()).rejects.toThrow(IkedaTimeoutError);
  });

  it('invokes globalThis.fetch with globalThis as receiver (Cloudflare Workers workerd compatibility)', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    const strictFetch = function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation: function called with incorrect 'this' reference");
      }
      calls += 1;
      return Promise.resolve(
        jsonResponse({ success: true, data: [], timestamp: '2026-12-04T12:00:00Z' }),
      );
    };

    globalThis.fetch = strictFetch as unknown as typeof fetch;
    try {
      const client = createIkedaClient({
        routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
        auth: { type: 'apiKey', apiKey: 'ik_test' },
        retry: false,
      });

      const categories = await client.content.listCategories();
      expect(categories).toEqual([]);
      expect(calls).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
