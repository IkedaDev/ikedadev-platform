import { Hono } from 'hono';
import { billingClient } from '../../clients/billingClient.js';
import { UpstreamApiError } from '../../clients/http.js';
import { identityClient } from '../../clients/identityClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { config, resolvePortalBillingReturnUrls } from '../../config.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { dispatchSubscriptionNotification } from '../../notifications/subscriptionNotifications.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  checkoutPlatformSubscriptionSchema,
  createPlatformBillingWebhookSchema,
  createPlatformSubscriptionSchema,
  mapPlatformStatusToNotificationEvent,
  setupPlatformRecurringSchema,
  updatePlatformBillingWebhookSchema,
  updatePlatformSubscriptionSchema,
} from './schemas.js';

export const subscriptionsRoutes = new Hono();

// =============================================================================
// Platform SaaS Subscriptions & Suspension/Status Webhooks (platform:admin only)
// =============================================================================

// GET /api/platform/tenants/:id/subscription
subscriptionsRoutes.get('/:id/subscription', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  try {
    const data = await billingClient.getPlatformSubscriptionForTenant(id, ctx);
    return c.json({ success: true, data });
  } catch (err) {
    if (err instanceof UpstreamApiError && err.status === 404) {
      return c.json({ success: true, data: null });
    }
    throw err;
  }
});

// GET /api/platform/tenants/:id/subscription/gateways
subscriptionsRoutes.get('/:id/subscription/gateways', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.listPlatformCheckoutGateways(ctx);
  return c.json({ success: true, data });
});

// GET /api/platform/tenants/:id/subscription/invoices
subscriptionsRoutes.get('/:id/subscription/invoices', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  try {
    const sub = await billingClient.getPlatformSubscriptionForTenant(id, ctx);
    const data = await billingClient.listPlatformSubscriptionInvoices(
      { platform_subscription_id: sub.id, limit: 50 },
      ctx,
    );
    return c.json({ success: true, data });
  } catch (err) {
    if (err instanceof UpstreamApiError && err.status === 404) {
      return c.json({ success: true, data: [] });
    }
    throw err;
  }
});

// POST /api/platform/tenants/:id/subscription
subscriptionsRoutes.post('/:id/subscription', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createPlatformSubscriptionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de suscripción de plataforma inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const created = await billingClient.createPlatformSubscription(
    { ...parsed.data, target_tenant_id: id },
    ctx,
  );

  const notifEvent = mapPlatformStatusToNotificationEvent(created.status);
  if (notifEvent && created.status !== 'ACTIVE') {
    await dispatchSubscriptionNotification(
      {
        event_type: notifEvent,
        scope: 'platform_tenant',
        tenant_id: created.tenant_id,
        subscription_id: created.id,
        status: created.status,
        current_period_end: created.current_period_end,
        grace_period_ends_at: created.grace_period_ends_at,
        amount: created.amount,
        currency: created.currency,
        minor_unit_decimals: created.minor_unit_decimals,
        plan_code: created.plan_code,
        plan_name: created.plan_name,
        occurred_at: new Date().toISOString(),
      },
      ctx,
    );
  }

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.subscription.created',
      resource_type: 'platform_subscription',
      resource_id: created.id,
      properties: {
        target_tenant_id: id,
        plan_code: created.plan_code,
        status: created.status,
        amount: created.amount,
        currency: created.currency,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/platform/tenants/:id/subscription/:subId
subscriptionsRoutes.patch('/:id/subscription/:subId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const subId = c.req.param('subId');
  if (!isValidUuid(id) || !isValidUuid(subId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y subId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updatePlatformSubscriptionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de suscripción inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const updated = await billingClient.updatePlatformSubscription(
    subId,
    { ...parsed.data, target_tenant_id: id },
    ctx,
  );

  // Synchronize the BILLING suspension reason directly in identity-api so manual SaaS
  // subscription updates from the portal do not depend solely on the outbound webhook
  // round-trip. Never overwrites independent ADMIN/MAINTENANCE/ABUSE reasons, and preserves
  // the anti-self-suspension guardrail for PLATFORM_COLLECTOR_TENANT_ID.
  if (parsed.data.status) {
    const protectedTenantId = config.PLATFORM_COLLECTOR_TENANT_ID?.trim().toLowerCase();
    const isProtectedTenant =
      Boolean(protectedTenantId) && id.trim().toLowerCase() === protectedTenantId;

    if (
      (updated.status === 'SUSPENDED' || updated.status === 'CANCELED') &&
      !isProtectedTenant
    ) {
      await identityClient.patchTenant(id, { add_suspension_reason: 'BILLING' }, { ctx });
    } else if (updated.status === 'ACTIVE') {
      await identityClient.patchTenant(id, { remove_suspension_reason: 'BILLING' }, { ctx });
    }

    const notifEvent = mapPlatformStatusToNotificationEvent(updated.status);
    if (notifEvent) {
      await dispatchSubscriptionNotification(
        {
          event_type: notifEvent,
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
    }
  }

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.subscription.updated',
      resource_type: 'platform_subscription',
      resource_id: updated.id,
      properties: {
        target_tenant_id: id,
        plan_code: updated.plan_code,
        status: updated.status,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: updated });
});

// POST /api/platform/tenants/:id/subscription/:subId/checkout
subscriptionsRoutes.post('/:id/subscription/:subId/checkout', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const subId = c.req.param('subId');
  if (!isValidUuid(id) || !isValidUuid(subId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y subId deben ser UUIDs válidos',
      },
      422,
    );
  }

  const raw = await c.req.json().catch(() => ({}));
  const parsed = checkoutPlatformSubscriptionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de cobro de suscripción inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;
  const payload = {
    ...parsed.data,
    payer_email: parsed.data.payer_email || undefined,
    target_tenant_id: id,
  };

  const result = await billingClient.checkoutPlatformSubscription(
    subId,
    payload,
    ctx,
    idempotencyKey,
  );

  // When payment settles immediately (e.g. MANUAL), synchronize removal of the BILLING
  // suspension reason directly in identity-api (idempotent with the outbound webhook).
  if (result.transaction.status === 'APPROVED' && result.subscription.status === 'ACTIVE') {
    await identityClient.patchTenant(id, { remove_suspension_reason: 'BILLING' }, { ctx });
  }

  // Non-blocking notification hook when payment settles immediately (e.g. MANUAL)
  if (result.transaction.status === 'APPROVED') {
    void dispatchSubscriptionNotification(
      {
        event_type: 'platform.subscription.payment_succeeded',
        scope: 'platform_tenant',
        tenant_id: result.subscription.tenant_id,
        subscription_id: result.subscription.id,
        status: result.subscription.status,
        current_period_end: result.subscription.current_period_end,
        grace_period_ends_at: result.subscription.grace_period_ends_at,
        amount: result.invoice.total_amount,
        currency: result.invoice.currency,
        minor_unit_decimals: result.invoice.minor_unit_decimals,
        plan_code: result.subscription.plan_code,
        plan_name: result.subscription.plan_name,
        occurred_at: new Date().toISOString(),
      },
      ctx,
    );
  }

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.subscription.checkout_created',
      resource_type: 'platform_subscription',
      resource_id: result.subscription.id,
      properties: {
        target_tenant_id: id,
        invoice_id: result.invoice.id,
        invoice_number: result.invoice.invoice_number,
        provider: result.transaction.gateway_provider,
        transaction_status: result.transaction.status,
        amount: result.invoice.total_amount,
        currency: result.invoice.currency,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result }, 201);
});

// POST /api/platform/tenants/:id/subscription/:subId/recurring
subscriptionsRoutes.post('/:id/subscription/:subId/recurring', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const subId = c.req.param('subId');
  if (!isValidUuid(id) || !isValidUuid(subId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y subId deben ser UUIDs válidos',
      },
      422,
    );
  }

  const raw = await c.req.json().catch(() => ({}));
  const parsed = setupPlatformRecurringSchema.safeParse(raw);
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
  const defaultUrls = resolvePortalBillingReturnUrls();
  const payload = {
    ...parsed.data,
    payer_email: parsed.data.payer_email || undefined,
    back_url: parsed.data.back_url ?? defaultUrls.back_url,
    target_tenant_id: id,
  };

  const result = await billingClient.setupPlatformRecurring(subId, payload, ctx, idempotencyKey);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.subscription.recurring_setup_initiated',
      resource_type: 'platform_subscription',
      resource_id: result.subscription.id,
      properties: {
        target_tenant_id: id,
        provider: result.subscription.gateway_provider,
        external_subscription_id: result.external_subscription_id,
        status: result.status,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result }, 201);
});

// DELETE /api/platform/tenants/:id/subscription/:subId/recurring
subscriptionsRoutes.delete('/:id/subscription/:subId/recurring', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const subId = c.req.param('subId');
  if (!isValidUuid(id) || !isValidUuid(subId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y subId deben ser UUIDs válidos',
      },
      422,
    );
  }

  const updated = await billingClient.cancelPlatformRecurring(subId, id, ctx);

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
      event_name: 'platform.subscription.recurring_canceled',
      resource_type: 'platform_subscription',
      resource_id: updated.id,
      properties: {
        target_tenant_id: id,
        billing_mode: updated.billing_mode,
        current_period_end: updated.current_period_end,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: updated });
});

// GET /api/platform/tenants/:id/billing-webhooks
subscriptionsRoutes.get('/:id/billing-webhooks', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.listPlatformBillingWebhooks(id, ctx);
  return c.json({ success: true, data });
});

// POST /api/platform/tenants/:id/billing-webhooks
subscriptionsRoutes.post('/:id/billing-webhooks', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createPlatformBillingWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de webhook de suspensión inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.createPlatformBillingWebhook(id, parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

// PATCH /api/platform/tenants/:id/billing-webhooks/:webhookId
subscriptionsRoutes.patch('/:id/billing-webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updatePlatformBillingWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de webhook de suspensión inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.updatePlatformBillingWebhook(id, webhookId, parsed.data, ctx);
  return c.json({ success: true, data });
});

// DELETE /api/platform/tenants/:id/billing-webhooks/:webhookId
subscriptionsRoutes.delete('/:id/billing-webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  await billingClient.deletePlatformBillingWebhook(id, webhookId, ctx);
  return c.json({ success: true, message: 'Webhook de suspensión eliminado' });
});

// POST /api/platform/tenants/:id/billing-webhooks/:webhookId/test
subscriptionsRoutes.post('/:id/billing-webhooks/:webhookId/test', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const data = await billingClient.testPlatformBillingWebhook(id, webhookId, ctx);
  return c.json({ success: true, data });
});
