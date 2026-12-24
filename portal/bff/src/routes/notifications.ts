import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageNotificationsConfig,
  canReadNotifications,
  canSendNotifications,
  forbiddenResponse,
  isPlatformAdmin,
} from '../auth/permissions.js';
import { notificationsClient } from '../clients/notificationsClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import { isValidUuid } from '../utils/validation.js';

const upsertConfigSchema = z.object({
  provider: z.enum(['RESEND', 'POSTMARK', 'SMTP']),
  from_email: z.string().trim().email('El correo remitente no es válido'),
  from_name: z.string().trim().max(120).optional().nullable(),
  reply_to: z
    .string()
    .trim()
    .email('El correo reply_to no es válido')
    .optional()
    .or(z.literal(''))
    .nullable(),
  is_active: z.boolean().optional(),
  smtp_host: z.string().trim().max(255).optional().nullable(),
  smtp_port: z.coerce.number().int().min(1).max(65535).optional().nullable(),
  smtp_tls_mode: z.enum(['STARTTLS', 'TLS', 'NONE']).optional().nullable(),
  smtp_username: z.string().trim().max(255).optional().nullable(),
  postmark_message_stream: z.string().trim().max(100).optional().nullable(),
  api_key: z.string().trim().optional().nullable(),
  server_token: z.string().trim().optional().nullable(),
  smtp_password: z.string().optional().nullable(),
});

const sendEmailSchema = z.object({
  to: z.array(z.string().trim().email('Correo destinatario inválido')).min(1).max(50),
  cc: z.array(z.string().trim().email()).max(50).optional(),
  bcc: z.array(z.string().trim().email()).max(50).optional(),
  reply_to: z.string().trim().email().optional().or(z.literal('')).nullable(),
  subject: z.string().trim().max(300).optional(),
  html: z.string().optional(),
  text: z.string().optional(),
  template_key: z.string().trim().max(100).optional(),
  variables: z.record(z.unknown()).optional(),
  target_tenant_id: z.string().uuid().optional().nullable(),
  idempotency_key: z.string().trim().max(255).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const sendTestEmailSchema = z.object({
  to: z.string().trim().email('Ingresa un correo electrónico válido para la prueba'),
});

const createTemplateSchema = z.object({
  key: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(160),
  subject: z.string().trim().min(1).max(300),
  html_body: z.string().trim().min(1),
  text_body: z.string().optional().nullable(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const updateTemplateSchema = createTemplateSchema.omit({ key: true }).partial();

// =============================================================================
// Tenant Notifications Routes (`/api/notifications/*`, under requireFeature('notifications'))
// =============================================================================

export const notificationsRoutes = new Hono();

notificationsRoutes.get('/config', async (c) => {
  const ctx = getCtx(c);
  if (!canReadNotifications(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:read.');
  }
  const data = await notificationsClient.getEmailConfig(ctx);
  return c.json({ success: true, data });
});

notificationsRoutes.put('/config', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = upsertConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Configuración de correo inválida.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const saved = await notificationsClient.upsertEmailConfig(parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'notifications.config.updated',
      resource_type: 'email_provider_config',
      resource_id: saved.id,
      properties: { provider: saved.provider, from_email: saved.from_email },
    },
    ctx,
  );
  return c.json({ success: true, data: saved });
});

notificationsRoutes.delete('/config', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  await notificationsClient.deleteEmailConfig(ctx);
  return c.body(null, 204);
});

notificationsRoutes.post('/send', async (c) => {
  const ctx = getCtx(c);
  if (!canSendNotifications(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:send.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = sendEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos del correo inválidos.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;
  const delivery = await notificationsClient.sendEmail(parsed.data, { ctx, idempotencyKey });
  return c.json({ success: true, data: delivery }, 201);
});

notificationsRoutes.post('/test', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = sendTestEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Correo de prueba inválido.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const delivery = await notificationsClient.sendTestEmail(parsed.data.to, ctx);
  return c.json({ success: true, data: delivery }, 201);
});

notificationsRoutes.get('/templates', async (c) => {
  const ctx = getCtx(c);
  if (!canReadNotifications(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:read.');
  }
  const data = await notificationsClient.listTemplates(ctx);
  return c.json({ success: true, data });
});

notificationsRoutes.post('/templates', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de plantilla inválidos.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const created = await notificationsClient.createTemplate(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

notificationsRoutes.patch('/templates/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de plantilla inválidos.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const updated = await notificationsClient.updateTemplate(id, parsed.data, ctx);
  return c.json({ success: true, data: updated });
});

notificationsRoutes.delete('/templates/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageNotificationsConfig(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:config:write o tenant:admin.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  await notificationsClient.deleteTemplate(id, ctx);
  return c.body(null, 204);
});

notificationsRoutes.post('/deliveries/search', async (c) => {
  const ctx = getCtx(c);
  if (!canReadNotifications(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso notifications:read.');
  }
  const body = await c.req.json().catch(() => ({}));
  const res = await notificationsClient.searchDeliveries(body, ctx);
  return c.json(res);
});

// =============================================================================
// Platform Notifications Routes (`/api/platform/notifications/*`, platform:admin only)
// =============================================================================

export const platformNotificationsRoutes = new Hono();

platformNotificationsRoutes.use('*', async (c, next) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol platform:admin para gestionar notificaciones de plataforma.',
    );
  }
  await next();
});

platformNotificationsRoutes.get('/config', async (c) => {
  const ctx = getCtx(c);
  const data = await notificationsClient.getPlatformEmailConfig(ctx);
  return c.json({ success: true, data });
});

platformNotificationsRoutes.put('/config', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = upsertConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Configuración de correo de plataforma inválida.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const saved = await notificationsClient.upsertPlatformEmailConfig(parsed.data, ctx);
  return c.json({ success: true, data: saved });
});

platformNotificationsRoutes.delete('/config', async (c) => {
  const ctx = getCtx(c);
  await notificationsClient.deletePlatformEmailConfig(ctx);
  return c.body(null, 204);
});

platformNotificationsRoutes.post('/send', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = sendEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de aviso de plataforma inválidos.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;
  const delivery = await notificationsClient.sendPlatformEmail(parsed.data, {
    ctx,
    idempotencyKey,
  });
  return c.json({ success: true, data: delivery }, 201);
});

platformNotificationsRoutes.post('/test', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = sendTestEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Correo de prueba inválido.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const delivery = await notificationsClient.sendPlatformTestEmail(parsed.data.to, ctx);
  return c.json({ success: true, data: delivery }, 201);
});

platformNotificationsRoutes.post('/deliveries/search', async (c) => {
  const ctx = getCtx(c);
  const body = await c.req.json().catch(() => ({}));
  const res = await notificationsClient.searchPlatformDeliveries(body, ctx);
  return c.json(res);
});
