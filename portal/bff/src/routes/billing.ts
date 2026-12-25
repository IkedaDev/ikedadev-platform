import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageBillingGateways,
  canReadBilling,
  canRefundBilling,
  canWriteBilling,
  forbiddenResponse,
  isPlatformAdmin,
} from '../auth/permissions.js';
import { billingClient } from '../clients/billingClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import { dispatchSubscriptionNotificationsAsync } from '../notifications/subscriptionNotifications.js';
import type { Criteria, FilterRule } from '../types/platform.js';
import { createSendInvoiceReceiptHandler } from './billingReceipt.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

const GATEWAY_PROVIDERS = [
  'MERCADOPAGO',
  'TRANSBANK',
  'KHIPU',
  'PAYPAL',
  'STRIPE',
  'MANUAL',
] as const;

const GATEWAY_ENVS = ['SANDBOX', 'PRODUCTION'] as const;
const BILLING_INTERVALS = ['DAY', 'WEEK', 'MONTH', 'YEAR'] as const;

const createGatewaySchema = z.object({
  provider: z.enum(GATEWAY_PROVIDERS),
  display_name: z.string().trim().min(1, 'El nombre es obligatorio').max(120),
  environment: z.enum(GATEWAY_ENVS).optional().default('SANDBOX'),
  supported_currencies: z
    .array(z.string().trim().length(3).transform((v) => v.toUpperCase()))
    .min(1)
    .optional()
    .default(['CLP']),
  credentials: z.record(z.string(), z.unknown()).optional().default({}),
  is_active: z.boolean().optional().default(true),
  is_default: z.boolean().optional().default(false),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const updateGatewaySchema = z.object({
  display_name: z.string().trim().min(1).max(120).optional(),
  environment: z.enum(GATEWAY_ENVS).optional(),
  supported_currencies: z
    .array(z.string().trim().length(3).transform((v) => v.toUpperCase()))
    .min(1)
    .optional(),
  credentials: z.record(z.string(), z.unknown()).optional(),
  is_active: z.boolean().optional(),
  is_default: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const createPlanSchema = z.object({
  catalog_item_id: z.string().uuid().optional().nullable(),
  code: z.string().trim().min(1, 'El código del plan es obligatorio').max(64),
  name: z.string().trim().min(1, 'El nombre del plan es obligatorio').max(150),
  description: z.string().trim().max(2000).optional().nullable(),
  billing_interval: z.enum(BILLING_INTERVALS).default('MONTH'),
  interval_count: z.coerce.number().int().min(1).max(365).default(1),
  trial_days: z.coerce.number().int().min(0).max(365).default(0),
  grace_period_days: z.coerce.number().int().min(0).max(90).default(3),
  amount: z.coerce.number().int().min(0),
  currency: z
    .string()
    .trim()
    .length(3, 'Moneda ISO 4217 de 3 letras')
    .transform((v) => v.toUpperCase())
    .default('CLP'),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).default(0),
  tax_included: z.boolean().default(true),
  is_active: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const updatePlanSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().max(2000).optional(),
  trial_days: z.coerce.number().int().min(0).max(365).optional(),
  grace_period_days: z.coerce.number().int().min(0).max(90).optional(),
  amount: z.coerce.number().int().min(0).optional(),
  currency: z
    .string()
    .trim()
    .length(3)
    .transform((v) => v.toUpperCase())
    .optional(),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional(),
  tax_included: z.boolean().optional(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const createSubscriptionSchema = z.object({
  plan_id: z.string().uuid('plan_id debe ser un UUID válido'),
  client_id: z.string().uuid('client_id debe ser un UUID válido'),
  gateway_provider: z.enum(GATEWAY_PROVIDERS).optional().default('MANUAL'),
  discount_amount_snapshot: z.coerce.number().int().min(0).optional().default(0),
  applied_offer_id: z.string().uuid().optional().nullable(),
  trial_days: z.coerce.number().int().min(0).max(365).optional(),
  payer_email: z.string().trim().email().optional(),
  back_url: z.string().url().optional(),
  sync_with_gateway: z.boolean().optional().default(false),
  starts_at: z.string().datetime().optional(),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const cancelSubscriptionSchema = z.object({
  cancel_at_period_end: z.boolean().optional().default(false),
  reason: z.string().trim().max(500).optional(),
});

const processDueSchema = z.object({
  as_of: z.string().datetime().optional(),
});

const invoiceItemInputSchema = z.object({
  source_item_id: z.string().uuid().optional().nullable(),
  source_variant_id: z.string().uuid().optional().nullable(),
  applied_offer_id: z.string().uuid().optional().nullable(),
  description_snapshot: z.string().trim().min(1, 'La descripción es obligatoria').max(255),
  sku_snapshot: z.string().trim().max(100).optional().nullable(),
  quantity: z.coerce.number().int().min(1).default(1),
  unit_price_snapshot: z.coerce.number().int().min(0),
  discount_amount_snapshot: z.coerce.number().int().min(0).optional().default(0),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional().default(0),
  tax_included: z.boolean().optional().default(true),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const createInvoiceSchema = z.object({
  client_id: z.string().uuid().optional().nullable(),
  subscription_id: z.string().uuid().optional().nullable(),
  booking_id: z.string().uuid().optional().nullable(),
  currency: z
    .string()
    .trim()
    .length(3, 'Moneda ISO 4217 de 3 letras')
    .transform((v) => v.toUpperCase())
    .default('CLP'),
  status: z.enum(['DRAFT', 'OPEN']).optional().default('OPEN'),
  due_at: z.string().datetime().optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .default({})
    .transform((meta) => {
      const sanitized = { ...meta };
      delete sanitized.platform_subscription_tenant_id;
      return sanitized;
    }),
  items: z.array(invoiceItemInputSchema).min(1, 'Debes incluir al menos un ítem'),
});

const PAYMENT_SOURCES = ['GATEWAY', 'MANUAL', 'VOUCHER', 'GIFTCARD', 'CREDIT'] as const;

const checkoutInvoiceSchema = z.object({
  provider: z.enum(GATEWAY_PROVIDERS).optional(),
  environment: z.enum(GATEWAY_ENVS).optional(),
  amount: z.coerce.number().int().positive('El monto del abono debe ser mayor a 0').optional(),
  payment_source: z.enum(PAYMENT_SOURCES).optional(),
  reference: z.string().trim().max(120, 'La referencia no puede superar 120 caracteres').optional(),
  payer_email: z.string().trim().email().optional(),
  notification_url: z.string().url().optional(),
  success_url: z.string().url().optional(),
  failure_url: z.string().url().optional(),
  pending_url: z.string().url().optional(),
  payment_method_type: z.string().trim().max(64).optional(),
});

const refundPaymentSchema = z.object({
  amount: z.coerce.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional(),
});

export const billingRoutes = new Hono();

// =============================================================================
// Payment Gateways
// =============================================================================

billingRoutes.get('/gateways', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para ver pasarelas de pago.');
  }
  const data = await billingClient.listGateways(ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/gateways', async (c) => {
  const ctx = getCtx(c);
  if (!canManageBillingGateways(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:gateways:write o tenant:admin para configurar pasarelas.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createGatewaySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de pasarela inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.createGateway(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

billingRoutes.patch('/gateways/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageBillingGateways(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:gateways:write o tenant:admin para actualizar pasarelas.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateGatewaySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de pasarela inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.updateGateway(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

billingRoutes.delete('/gateways/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageBillingGateways(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:gateways:write o tenant:admin para eliminar pasarelas.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  await billingClient.deleteGateway(id, ctx);
  return c.json({ success: true, message: 'Pasarela eliminada' });
});

// =============================================================================
// Platform Collector Payment Gateways (platform:admin only, exempt from billing feature)
// =============================================================================

export const platformBillingGatewaysRoutes = new Hono();

platformBillingGatewaysRoutes.use('*', async (c, next) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol platform:admin para gestionar pasarelas de cobro de plataforma.',
    );
  }
  await next();
});

platformBillingGatewaysRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  const data = await billingClient.listPlatformGateways(ctx);
  return c.json({ success: true, data });
});

platformBillingGatewaysRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = createGatewaySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de pasarela inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.createPlatformGateway(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

platformBillingGatewaysRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateGatewaySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de pasarela inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.updatePlatformGateway(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

platformBillingGatewaysRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  await billingClient.deletePlatformGateway(id, ctx);
  return c.json({ success: true, message: 'Pasarela de plataforma eliminada' });
});

// =============================================================================
// Subscription Plans
// =============================================================================

billingRoutes.get('/plans', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar planes.');
  }
  const data = await billingClient.listPlans(ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/plans', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para crear planes.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createPlanSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de plan inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.createPlan(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

billingRoutes.patch('/plans/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para actualizar planes.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updatePlanSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de plan inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.updatePlan(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

billingRoutes.delete('/plans/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para eliminar planes.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  await billingClient.deletePlan(id, ctx);
  return c.json({ success: true, message: 'Plan eliminado' });
});

// =============================================================================
// Customer Subscriptions
// =============================================================================

billingRoutes.get('/subscriptions', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar suscripciones.');
  }
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20) || 20));
  const status = c.req.query('status')?.trim().toUpperCase();
  const clientId = c.req.query('client_id')?.trim();

  if (clientId && !isValidUuid(clientId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'client_id debe ser un UUID válido' },
      422,
    );
  }

  const rules: FilterRule[] = [];
  if (status) {
    rules.push({ field: 'status', operator: 'eq', value: status });
  }
  if (clientId) {
    rules.push({ field: 'client_id', operator: 'eq', value: clientId });
  }

  const criteria: Criteria = {
    filter: rules.length > 0 ? { and: rules } : undefined,
    orderBy: [{ field: 'created_at', direction: 'desc' }],
    pagination: { page, limit },
  };

  const result = await billingClient.searchSubscriptions(criteria, ctx);
  return c.json(result);
});

billingRoutes.get('/subscriptions/expiring-soon', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:read para consultar vencimientos próximos.',
    );
  }
  const rawDays = Number(c.req.query('within_days') ?? 7);
  const withinDays = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, Math.round(rawDays))) : 7;
  const data = await billingClient.listExpiringSubscriptions(withinDays, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/subscriptions/process-due', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:write para evaluar vencimientos de suscripciones.',
    );
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = processDueSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Parámetros de evaluación de vencimientos inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const result = await billingClient.processDueSubscriptions(parsed.data, ctx);

  // Forward structured lifecycle events to the decoupled notification hook (non-blocking)
  if (Array.isArray(result.notifications) && result.notifications.length > 0) {
    const occurredAt = new Date().toISOString();
    dispatchSubscriptionNotificationsAsync(
      result.notifications.map((ev) => ({
        event_type: ev.event_type,
        scope: 'tenant_customer',
        tenant_id: ev.tenant_id,
        subscription_id: ev.subscription_id,
        client_id: ev.client_id,
        status: ev.status,
        current_period_end: ev.current_period_end,
        grace_period_ends_at: ev.grace_period_ends_at,
        amount: ev.amount,
        currency: ev.currency,
        minor_unit_decimals: ev.minor_unit_decimals,
        occurred_at: occurredAt,
      })),
      ctx,
    );
  }

  return c.json({ success: true, data: result });
});

billingRoutes.post('/subscriptions', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para crear suscripciones.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createSubscriptionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de suscripción inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key') || undefined;
  const data = await billingClient.createSubscription(parsed.data, ctx, idempotencyKey);
  return c.json({ success: true, data }, 201);
});

billingRoutes.get('/subscriptions/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar suscripciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.getSubscription(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/subscriptions/:id/pause', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para pausar suscripciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.pauseSubscription(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/subscriptions/:id/resume', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para reanudar suscripciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.resumeSubscription(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/subscriptions/:id/cancel', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para cancelar suscripciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = cancelSubscriptionSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de cancelación inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await billingClient.cancelSubscription(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

// =============================================================================
// Billing Summary & Invoices, Checkouts & Refunds
// =============================================================================

billingRoutes.get('/summary', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar el resumen financiero.');
  }
  const month = c.req.query('month')?.trim() || undefined;
  if (month && !MONTH_REGEX.test(month)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'month debe tener formato YYYY-MM válido',
      },
      422,
    );
  }
  const data = await billingClient.getBillingSummary(month, ctx);
  return c.json({ success: true, data });
});

billingRoutes.get('/invoices', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar facturas.');
  }
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20) || 20));
  const status = c.req.query('status')?.trim().toUpperCase();
  const clientId = c.req.query('client_id')?.trim();
  const bookingId = c.req.query('booking_id')?.trim();

  if (clientId && !isValidUuid(clientId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'client_id debe ser un UUID válido' },
      422,
    );
  }
  if (bookingId && !isValidUuid(bookingId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'booking_id debe ser un UUID válido' },
      422,
    );
  }

  const rules: FilterRule[] = [
    // Exclude platform SaaS invoices (managed exclusively in Facturación SaaS / Mi Plan)
    { field: 'platform_subscription_id', operator: 'isNull' },
  ];
  if (status) {
    rules.push({ field: 'status', operator: 'eq', value: status });
  }
  if (clientId) {
    rules.push({ field: 'client_id', operator: 'eq', value: clientId });
  }
  if (bookingId) {
    rules.push({ field: 'booking_id', operator: 'eq', value: bookingId });
  }

  const criteria: Criteria = {
    filter: rules.length > 0 ? { and: rules } : undefined,
    orderBy: [{ field: 'created_at', direction: 'desc' }],
    pagination: { page, limit },
  };

  const result = await billingClient.searchInvoices(criteria, ctx);
  return c.json(result);
});

billingRoutes.post('/invoices', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para crear facturas.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createInvoiceSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de factura inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key') || undefined;
  const data = await billingClient.createInvoice(parsed.data, ctx, idempotencyKey);
  return c.json({ success: true, data }, 201);
});

billingRoutes.get('/invoices/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar facturas.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.getInvoice(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.get('/invoices/:id/payments', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:read para consultar pagos de facturas.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.listInvoicePayments(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/invoices/:id/send-receipt', createSendInvoiceReceiptHandler());

billingRoutes.post('/invoices/:id/void', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:write para anular facturas.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const data = await billingClient.voidInvoice(id, ctx);
  return c.json({ success: true, data });
});

billingRoutes.post('/invoices/:id/checkout', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBilling(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso billing:write para iniciar cobros o checkouts.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = checkoutInvoiceSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de checkout inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key') || undefined;
  const data = await billingClient.checkoutInvoice(id, parsed.data, ctx, idempotencyKey);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'billing.checkout.created',
      resource_type: 'invoice',
      resource_id: id,
      properties: {
        provider: data.gateway_provider,
        status: data.status,
        amount: data.amount,
        currency: data.currency,
      },
    },
    ctx,
  );
  return c.json({ success: true, data }, 201);
});

billingRoutes.post('/payments/:id/refund', async (c) => {
  const ctx = getCtx(c);
  if (!canRefundBilling(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso billing:refund para emitir reembolsos.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = refundPaymentSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de reembolso inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key') || undefined;
  const data = await billingClient.refundPayment(id, parsed.data, ctx, idempotencyKey);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'billing.payment.refunded',
      resource_type: 'payment_transaction',
      resource_id: id,
      properties: {
        refund_id: data.id,
        amount: data.amount,
        currency: data.currency,
        status: data.status,
      },
    },
    ctx,
  );
  return c.json({ success: true, data }, 201);
});
