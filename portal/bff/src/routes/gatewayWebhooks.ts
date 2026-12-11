import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { config } from '../config.js';

const PROVIDER_REGEX = /^[a-z0-9_-]{2,32}$/i;
const WEBHOOK_FORWARD_TIMEOUT_MS = 15_000;

const FORWARDED_HEADERS = [
  'content-type',
  'x-signature',
  'x-request-id',
  'x-mercadopago-signature',
  'user-agent',
] as const;

export interface GatewayWebhooksDeps {
  getBillingApiBaseUrl?: () => string;
}

/**
 * Public passthrough proxy for external payment gateway webhooks (e.g. Mercado Pago).
 * Mounted outside `requireAuth` so `ikeda-monolith` / `billing-api` can remain 100%
 * internal in K3s without internet exposure.
 *
 * Preserves the raw request body byte-for-byte, all query parameters (`tenant_id`,
 * `invoice_id`, `data.id`, `type`, etc.), and signature headers so HMAC verification
 * inside `billing-api` remains intact.
 */
export function createGatewayWebhooksRoutes(deps?: GatewayWebhooksDeps) {
  const routes = new Hono();
  const getBillingBaseUrl =
    deps?.getBillingApiBaseUrl ?? (() => config.BILLING_API_URL.replace(/\/+$/, ''));

  // POST /webhooks/gateways/:provider
  routes.post('/:provider', async (c) => {
    const provider = c.req.param('provider').trim();
    if (!PROVIDER_REGEX.test(provider)) {
      return c.json(
        {
          success: false,
          code: 'INVALID_PROVIDER',
          message: 'Proveedor de pasarela inválido.',
        },
        400,
      );
    }

    const rawBody = await c.req.arrayBuffer();
    const incomingUrl = new URL(c.req.url);
    const targetUrl = `${getBillingBaseUrl()}/v1/webhooks/gateways/${encodeURIComponent(provider)}${incomingUrl.search}`;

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
        signal: AbortSignal.timeout(WEBHOOK_FORWARD_TIMEOUT_MS),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      return c.json(
        {
          success: false,
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE',
          message: 'No se pudo reenviar el webhook a billing-api.',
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

export const gatewayWebhooksRoutes = createGatewayWebhooksRoutes();
