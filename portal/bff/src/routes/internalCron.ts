import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { billingClient } from '../clients/billingClient.js';
import { config } from '../config.js';
import { dispatchSubscriptionNotification } from '../notifications/subscriptionNotifications.js';
import type { PlatformSubscription } from '../types/platform.js';

const notifyExpiringCronSchema = z.object({
  days_ahead: z.coerce.number().int().min(1).max(30).default(7),
  tenant_id: z.string().uuid().optional(),
});

/**
 * Constant-time API key comparison using SHA-256 digests (eliminates length oracles).
 */
export function verifyApiKeyTimingSafe(expected: string, provided: string | undefined): boolean {
  const trimmedExpected = expected.trim();
  const trimmedProvided = provided?.trim() ?? '';
  if (!trimmedExpected || !trimmedProvided) return false;
  const expectedDigest = createHash('sha256').update(trimmedExpected, 'utf8').digest();
  const providedDigest = createHash('sha256').update(trimmedProvided, 'utf8').digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

export interface InternalCronDeps {
  getPlatformAdminApiKey?: () => string | undefined;
  listAllPlatformSubscriptions?: (apiKey: string) => Promise<PlatformSubscription[]>;
}

/**
 * Internal cron endpoints authenticated strictly by `X-Api-Key == PLATFORM_ADMIN_API_KEY`
 * with fail-closed behavior when the secret is unset/empty and constant-time comparison.
 * Keeps `/api/*` strictly closed to `X-Api-Key`.
 */
export function createInternalCronRoutes(deps?: InternalCronDeps) {
  const routes = new Hono();
  const getPlatformAdminApiKey =
    deps?.getPlatformAdminApiKey ?? (() => config.PLATFORM_ADMIN_API_KEY);
  const listAllPlatformSubscriptions =
    deps?.listAllPlatformSubscriptions ??
    ((apiKey: string) => billingClient.listAllPlatformSubscriptions(undefined, apiKey));

  // POST /internal/cron/notify-expiring
  routes.post('/notify-expiring', async (c) => {
    const expectedKey = getPlatformAdminApiKey()?.trim();
    // Fail-closed: reject immediately before comparing if PLATFORM_ADMIN_API_KEY is not configured
    if (!expectedKey) {
      return c.json(
        {
          success: false,
          code: 'CRON_NOT_CONFIGURED',
          message: 'PLATFORM_ADMIN_API_KEY no está configurada en portal/bff.',
        },
        503,
      );
    }

    const providedKey = c.req.header('X-Api-Key');
    if (!verifyApiKeyTimingSafe(expectedKey, providedKey)) {
      return c.json(
        {
          success: false,
          code: 'UNAUTHORIZED',
          message: 'Credencial de cron inválida.',
        },
        401,
      );
    }

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = notifyExpiringCronSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'days_ahead debe ser un entero entre 1 y 30 y tenant_id un UUID válido.',
        },
        422,
      );
    }

    const { days_ahead: daysAhead, tenant_id: targetTenantId } = parsed.data;
    const subscriptions = await listAllPlatformSubscriptions(expectedKey);

    const nowMs = Date.now();
    const windowMs = daysAhead * 24 * 60 * 60 * 1000;
    const nowIso = new Date(nowMs).toISOString();

    const matching = subscriptions.filter((sub) => {
      if (targetTenantId && sub.tenant_id !== targetTenantId) return false;
      if (sub.status !== 'ACTIVE' && sub.status !== 'TRIALING') return false;
      const endMs = Date.parse(sub.current_period_end);
      if (!Number.isFinite(endMs)) return false;
      return endMs >= nowMs && endMs - nowMs <= windowMs;
    });

    let notified = 0;
    for (const sub of matching) {
      await dispatchSubscriptionNotification({
        event_type: 'platform.subscription.expiring_soon',
        scope: 'platform_tenant',
        tenant_id: sub.tenant_id,
        subscription_id: sub.id,
        status: sub.status,
        current_period_end: sub.current_period_end,
        grace_period_ends_at: sub.grace_period_ends_at,
        amount: sub.amount,
        currency: sub.currency,
        minor_unit_decimals: sub.minor_unit_decimals,
        plan_code: sub.plan_code,
        plan_name: sub.plan_name,
        occurred_at: nowIso,
      });
      notified += 1;
    }

    return c.json({
      success: true,
      data: {
        days_ahead: daysAhead,
        evaluated: subscriptions.length,
        matched: matching.length,
        notified,
      },
    });
  });

  return routes;
}

export const internalCronRoutes = createInternalCronRoutes();
