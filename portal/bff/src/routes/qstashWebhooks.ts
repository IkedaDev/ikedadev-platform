import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { config } from '../config.js';

const QSTASH_FORWARD_TIMEOUT_MS = 15_000;

const ALLOWED_QSTASH_ROUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  identity: new Set(['flush-webhooks']),
  content: new Set(['publish', 'flush-webhooks']),
  catalog: new Set(['flush-webhooks']),
  offers: new Set(['flush-webhooks']),
};

type AllowedQStashService = 'identity' | 'content' | 'catalog' | 'offers';

const FORWARDED_HEADERS = [
  'Content-Type',
  'Upstash-Signature',
  'Upstash-Message-Id',
  'Upstash-Retried',
  'User-Agent',
] as const;

export interface QStashWebhooksDeps {
  getServiceBaseUrls?: () => Record<AllowedQStashService, string>;
}

function isAllowedService(service: string): service is AllowedQStashService {
  return Object.prototype.hasOwnProperty.call(ALLOWED_QSTASH_ROUTES, service);
}

/**
 * Public passthrough proxy for signed Upstash QStash callbacks.
 * Mounted outside `requireAuth` so `ikeda-monolith` and standalone Rust services can remain
 * 100% private (`ClusterIP`) in K3s without direct internet exposure.
 *
 * Route contract: `POST /webhooks/qstash/:service/v1/internal/qstash/:action`
 *
 * - Enforces a strict allowlist of `(service, action)` pairs.
 * - Preserves the raw request body byte-for-byte via `arrayBuffer()` and forwards
 *   `Upstash-Signature` + `Content-Type` so HS256 + SHA-256 body verification inside Rust
 *   remains intact.
 * - Routes transparently via `IDENTITY_API_URL`, `CONTENT_API_URL`, and `CATALOG_API_URL`,
 *   supporting Monolith, Microservices, and Hybrid topologies with zero code changes.
 */
export function createQStashWebhooksRoutes(deps?: QStashWebhooksDeps) {
  const routes = new Hono();
  const getServiceBaseUrls =
    deps?.getServiceBaseUrls ??
    (() => ({
      identity: config.IDENTITY_API_URL,
      content: config.CONTENT_API_URL,
      catalog: config.CATALOG_API_URL,
      offers: config.OFFERS_API_URL,
    }));

  // POST /webhooks/qstash/:service/v1/internal/qstash/:action
  routes.post('/:service/v1/internal/qstash/:action', async (c) => {
    const service = c.req.param('service').trim().toLowerCase();
    const action = c.req.param('action').trim().toLowerCase();

    if (!isAllowedService(service) || !ALLOWED_QSTASH_ROUTES[service].has(action)) {
      return c.json(
        {
          success: false,
          code: 'QSTASH_ROUTE_NOT_ALLOWED',
          message: 'Ruta de callback QStash no permitida.',
        },
        404,
      );
    }

    const baseUrls = getServiceBaseUrls();
    const targetBaseUrl = baseUrls[service].replace(/\/+$/, '');
    const targetUrl = `${targetBaseUrl}/v1/internal/qstash/${encodeURIComponent(action)}`;

    const rawBody = await c.req.arrayBuffer();

    const forwardHeaders: Record<string, string> = {
      Accept: 'application/json',
    };
    for (const name of FORWARDED_HEADERS) {
      const value = c.req.header(name);
      if (value !== undefined && value !== '') {
        forwardHeaders[name] = value;
      }
    }

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(targetUrl, {
        method: 'POST',
        headers: forwardHeaders,
        body: rawBody,
        signal: AbortSignal.timeout(QSTASH_FORWARD_TIMEOUT_MS),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      return c.json(
        {
          success: false,
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE',
          message: `No se pudo reenviar el callback QStash a ${service}-api.`,
        },
        isTimeout ? 504 : 502,
      );
    }

    const responseText = await upstreamRes.text();
    const contentType = upstreamRes.headers.get('content-type') ?? 'application/json';
    const status = (upstreamRes.status >= 100 && upstreamRes.status <= 599
      ? upstreamRes.status
      : 502) as ContentfulStatusCode;

    return new Response(responseText, {
      status,
      headers: { 'Content-Type': contentType },
    });
  });

  return routes;
}

export const qstashWebhooksRoutes = createQStashWebhooksRoutes();
