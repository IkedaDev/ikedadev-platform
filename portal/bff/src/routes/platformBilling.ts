import { Hono } from 'hono';
import { z } from 'zod';
import { forbiddenResponse, isPlatformAdmin, isTenantAdmin } from '../auth/permissions.js';
import { billingClient } from '../clients/billingClient.js';
import { UpstreamApiError } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import {
  dispatchSubscriptionNotification,
  dispatchSubscriptionNotificationsAsync,
  type SubscriptionNotificationEvent,
} from '../notifications/subscriptionNotifications.js';
import type { Invoice, PlatformSubscription, Tenant } from '../types/platform.js';

const ONLINE_GATEWAY_PROVIDERS = ['MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE'] as const;

const selfServiceCheckoutSchema = z.object({
  provider: z.enum(ONLINE_GATEWAY_PROVIDERS).optional(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']).optional(),
  payer_email: z.string().trim().email('Correo del pagador inválido').optional().or(z.literal('')),
  success_url: z.string().url('success_url inválida').optional(),
  failure_url: z.string().url('failure_url inválida').optional(),
  pending_url: z.string().url('pending_url inválida').optional(),
});

const selfServiceRecurringSchema = z.object({
  provider: z.enum(ONLINE_GATEWAY_PROVIDERS).optional(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']).optional(),
  payer_email: z.string().trim().email('Correo del pagador inválido').optional().or(z.literal('')),
  back_url: z.string().url('back_url inválida').optional(),
});

// =============================================================================
// Platform Consolidated SaaS Billing View (platform:admin only)
// =============================================================================

export const platformBillingRoutes = new Hono();

platformBillingRoutes.use('*', async (c, next) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol platform:admin para consultar la facturación SaaS consolidada.',
    );
  }
  await next();
});

// GET /api/platform/billing/overview
// Orchestrates identity-api (tenants) + billing-api (platform_subscriptions + SaaS invoices)
// in memory inside the BFF (zero HTTP between Rust microservices).
platformBillingRoutes.get('/overview', async (c) => {
  const ctx = getCtx(c);
  const [firstTenantsPage, subscriptions, invoices] = await Promise.all([
    identityClient.listTenants({ page: 1, limit: 100 }, ctx),
    billingClient.listAllPlatformSubscriptions(ctx),
    billingClient.listPlatformSubscriptionInvoices({ limit: 100 }, ctx),
  ]);

  const tenants: Tenant[] = [...firstTenantsPage.data];
  const totalPages = Math.min(firstTenantsPage.pagination?.total_pages ?? 1, 10);
  if (totalPages > 1) {
    const extraPages = await Promise.all(
      Array.from({ length: totalPages - 1 }, (_, i) =>
        identityClient.listTenants({ page: i + 2, limit: 100 }, ctx),
      ),
    );
    for (const pageRes of extraPages) {
      tenants.push(...pageRes.data);
    }
  }
  const subByTenant = new Map<string, PlatformSubscription>();
  for (const sub of subscriptions) {
    if (!subByTenant.has(sub.tenant_id)) {
      subByTenant.set(sub.tenant_id, sub);
    }
  }

  const tenantById = new Map<string, Tenant>();
  for (const t of tenants) {
    tenantById.set(t.id, t);
  }

  const nowMs = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  let active = 0;
  let trialing = 0;
  let expiringSoon = 0;
  let pastDue = 0;
  let suspended = 0;
  let canceled = 0;
  let unassigned = 0;
  let autoRecurring = 0;

  const items = tenants.map((tenant) => {
    const sub = subByTenant.get(tenant.id) ?? null;
    let isExpiringSoon = false;
    if (!sub) {
      unassigned += 1;
    } else {
      if (sub.billing_mode === 'AUTO_RECURRING') {
        autoRecurring += 1;
      }
      const endMs = Date.parse(sub.current_period_end);
      if (
        (sub.status === 'ACTIVE' || sub.status === 'TRIALING') &&
        Number.isFinite(endMs) &&
        endMs >= nowMs &&
        endMs - nowMs <= sevenDaysMs
      ) {
        isExpiringSoon = true;
        expiringSoon += 1;
      }
      switch (sub.status) {
        case 'ACTIVE':
          active += 1;
          break;
        case 'TRIALING':
          trialing += 1;
          break;
        case 'PAST_DUE':
          pastDue += 1;
          break;
        case 'SUSPENDED':
          suspended += 1;
          break;
        case 'CANCELED':
          canceled += 1;
          break;
      }
    }

    return {
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      tenant_slug: tenant.slug,
      tenant_status: tenant.status,
      subscription: sub,
      is_expiring_soon: isExpiringSoon,
    };
  });

  const enrichedInvoices = invoices.map((inv: Invoice) => {
    const targetTenantId =
      typeof inv.metadata?.platform_subscription_tenant_id === 'string'
        ? inv.metadata.platform_subscription_tenant_id
        : null;
    const tenant = targetTenantId ? tenantById.get(targetTenantId) : undefined;
    return {
      ...inv,
      target_tenant_id: targetTenantId,
      target_tenant_name: tenant?.name ?? null,
      target_tenant_slug: tenant?.slug ?? null,
    };
  });

  return c.json({
    success: true,
    data: {
      summary: {
        total_tenants: tenants.length,
        active,
        trialing,
        expiring_soon: expiringSoon,
        past_due: pastDue,
        suspended,
        canceled,
        unassigned,
        auto_recurring: autoRecurring,
      },
      items,
      invoices: enrichedInvoices,
    },
  });
});

const processDuePlatformSchema = z.object({
  grace_period_days: z.coerce.number().int().min(0).max(30).optional(),
});

// POST /api/platform/billing/process-due (platform:admin only)
platformBillingRoutes.post('/process-due', async (c) => {
  const ctx = getCtx(c);
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = processDuePlatformSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'grace_period_days debe ser un entero entre 0 y 30.',
      },
      422,
    );
  }
  const result = await billingClient.processDuePlatformSubscriptions(parsed.data, ctx);

  // Non-blocking notification dispatch for any newly transitioned PAST_DUE / SUSPENDED subscriptions
  const nowIso = new Date().toISOString();
  const events: SubscriptionNotificationEvent[] = [];
  for (const t of result.transitions ?? []) {
    const eventType =
      t.new_status === 'PAST_DUE'
        ? 'platform.subscription.past_due'
        : t.new_status === 'SUSPENDED'
          ? 'platform.subscription.suspended'
          : null;
    if (!eventType) continue;
    events.push({
      event_type: eventType,
      scope: 'platform_tenant',
      tenant_id: t.tenant_id,
      subscription_id: t.subscription_id,
      status: t.new_status,
      plan_code: t.plan_code,
      current_period_end: nowIso,
      grace_period_ends_at: null,
      amount: 0,
      currency: 'CLP',
      minor_unit_decimals: 0,
      occurred_at: nowIso,
    });
  }
  dispatchSubscriptionNotificationsAsync(events, ctx);

  return c.json({ success: true, data: result });
});

const notifyExpiringPlatformSchema = z.object({
  days_ahead: z.coerce.number().int().min(1).max(30).default(7),
  tenant_id: z.string().uuid().optional(),
});

// POST /api/platform/billing/notify-expiring (platform:admin only)
// Evaluates active/trialing SaaS subscriptions expiring within `days_ahead` days
// and dispatches `platform.subscription.expiring_soon` via SubscriptionNotificationHook.
platformBillingRoutes.post('/notify-expiring', async (c) => {
  const ctx = getCtx(c);
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = notifyExpiringPlatformSchema.safeParse(rawBody ?? {});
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
  const subscriptions = await billingClient.listAllPlatformSubscriptions(ctx);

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
    await dispatchSubscriptionNotification(
      {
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
      },
      ctx,
    );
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

// =============================================================================
// Tenant Admin Self-Service "Mi Plan" Routes (tenant:admin / platform:admin,
// strictly scoped to session ctx.tenantId, exempt from commercial features.billing)
// =============================================================================

export const myPlanRoutes = new Hono();

myPlanRoutes.use('*', async (c, next) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol tenant:admin o platform:admin para gestionar el plan del negocio.',
    );
  }
  await next();
});

// GET /api/my-plan
myPlanRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  let subscription: PlatformSubscription | null = null;
  try {
    subscription = await billingClient.getCurrentPlatformSubscription(ctx);
  } catch (err) {
    if (err instanceof UpstreamApiError && err.status === 404) {
      subscription = null;
    } else {
      throw err;
    }
  }

  if (!subscription) {
    return c.json({
      success: true,
      data: {
        subscription: null,
        invoices: [],
        gateways: [],
      },
    });
  }

  const [invoices, gateways] = await Promise.all([
    billingClient.listCurrentPlatformSubscriptionInvoices(50, ctx).catch(() => []),
    billingClient.listCurrentPlatformSubscriptionGateways(ctx).catch(() => []),
  ]);

  return c.json({
    success: true,
    data: {
      subscription,
      invoices,
      gateways,
    },
  });
});

// POST /api/my-plan/checkout
myPlanRoutes.post('/checkout', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = selfServiceCheckoutSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de pago inválidos. El autoservicio requiere una pasarela online.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;
  const payload = {
    ...parsed.data,
    payer_email: parsed.data.payer_email || undefined,
  };

  const result = await billingClient.checkoutCurrentPlatformSubscription(
    payload,
    ctx,
    idempotencyKey,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'my_plan.checkout_created',
      resource_type: 'platform_subscription',
      resource_id: result.subscription.id,
      properties: {
        invoice_id: result.invoice.id,
        invoice_number: result.invoice.invoice_number,
        provider: result.transaction.gateway_provider,
        amount: result.invoice.total_amount,
        currency: result.invoice.currency,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result }, 201);
});

// POST /api/my-plan/recurring
myPlanRoutes.post('/recurring', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = selfServiceRecurringSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de débito automático inválidos. Se requiere una pasarela online compatible.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;
  const payload = {
    ...parsed.data,
    payer_email: parsed.data.payer_email || undefined,
  };

  const result = await billingClient.setupCurrentPlatformRecurring(payload, ctx, idempotencyKey);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'my_plan.recurring_setup_initiated',
      resource_type: 'platform_subscription',
      resource_id: result.subscription.id,
      properties: {
        provider: result.subscription.gateway_provider,
        external_subscription_id: result.external_subscription_id,
        status: result.status,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result }, 201);
});

// DELETE /api/my-plan/recurring
myPlanRoutes.delete('/recurring', async (c) => {
  const ctx = getCtx(c);
  const updated = await billingClient.cancelCurrentPlatformRecurring(ctx);

  void dispatchSubscriptionNotification(
    {
      event_type: 'platform.subscription.recurring_canceled',
      scope: 'platform_tenant',
      tenant_id: updated.tenant_id,
      subscription_id: updated.id,
      status: updated.status,
      current_period_end: updated.current_period_end,
      grace_period_ends_at: updated.grace_period_ends_at,
      amount: updated.amount,
      currency: updated.currency,
      minor_unit_decimals: updated.minor_unit_decimals,
      plan_code: updated.plan_code,
      plan_name: updated.plan_name,
      occurred_at: new Date().toISOString(),
    },
    ctx,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'my_plan.recurring_canceled',
      resource_type: 'platform_subscription',
      resource_id: updated.id,
      properties: {
        billing_mode: updated.billing_mode,
        current_period_end: updated.current_period_end,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: updated });
});
