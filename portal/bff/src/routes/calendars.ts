import { Hono } from 'hono';
import { z } from 'zod';
import { canReadEvents, forbiddenResponse, isTenantAdmin } from '../auth/permissions.js';
import { eventsClient } from '../clients/eventsClient.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const HHMM_END_REGEX = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTACT_PHONE_ALLOWED_REGEX = /^\+?[0-9\s-]+$/;

function normalizeContactPhone(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

function isValidContactPhone(raw: string): boolean {
  const normalized = normalizeContactPhone(raw);
  if (normalized.length === 0) return true;
  if (normalized.length > 32) return false;
  if (!CONTACT_PHONE_ALLOWED_REGEX.test(normalized)) return false;
  const digitCount = normalized.replace(/\D/g, '').length;
  return digitCount >= 7 && digitCount <= 15;
}

const optionalNullableContactPhoneSchema = z
  .union([z.string(), z.null()])
  .optional()
  .refine(
    (val) => val === undefined || val === null || isValidContactPhone(val),
    'Número de teléfono/WhatsApp inválido (usa solo dígitos, espacios, guiones y "+" opcional al inicio, entre 7 y 15 dígitos)',
  )
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const normalized = normalizeContactPhone(val);
    return normalized.length === 0 ? null : normalized;
  });

const optionalNullablePublicLabelSchema = z
  .union([z.string(), z.null()])
  .optional()
  .refine(
    (val) => val === undefined || val === null || val.trim().length <= 120,
    'El nombre visible en la web no puede superar 120 caracteres',
  )
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  });

const optionalNullableOwnerUserIdSchema = z
  .union([z.string().regex(UUID_REGEX, 'owner_user_id debe ser un UUID válido'), z.null()])
  .optional();

const workingIntervalSchema = z
  .object({
    start: z.string().regex(HHMM_REGEX, 'Formato de inicio inválido (HH:MM)'),
    end: z.string().regex(HHMM_END_REGEX, 'Formato de término inválido (HH:MM)'),
  })
  .refine((v) => v.start < v.end, { message: 'La hora de inicio debe ser menor a la de término' });

const workingHoursSchema = z
  .object({
    mon: z.array(workingIntervalSchema).optional(),
    tue: z.array(workingIntervalSchema).optional(),
    wed: z.array(workingIntervalSchema).optional(),
    thu: z.array(workingIntervalSchema).optional(),
    fri: z.array(workingIntervalSchema).optional(),
    sat: z.array(workingIntervalSchema).optional(),
    sun: z.array(workingIntervalSchema).optional(),
  })
  .strict();

const createCalendarSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del calendario es obligatorio'),
  timezone: z.string().min(1).optional().default('America/Santiago'),
  allow_overlaps: z.boolean().optional().default(false),
  is_public: z.boolean().optional().default(false),
  owner_user_id: optionalNullableOwnerUserIdSchema,
  is_web_default: z.boolean().optional().default(false),
  public_label: optionalNullablePublicLabelSchema,
  contact_phone: optionalNullableContactPhoneSchema,
  display_order: z.number().int().min(-10000).max(10000).optional().default(0),
  working_hours: workingHoursSchema.optional().nullable(),
});

const updateCalendarSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del calendario es obligatorio').optional(),
  timezone: z.string().trim().min(1).optional(),
  allow_overlaps: z.boolean().optional(),
  is_public: z.boolean().optional(),
  owner_user_id: optionalNullableOwnerUserIdSchema,
  is_web_default: z.boolean().optional(),
  public_label: optionalNullablePublicLabelSchema,
  contact_phone: optionalNullableContactPhoneSchema,
  display_order: z.number().int().min(-10000).max(10000).optional(),
  working_hours: workingHoursSchema.optional().nullable(),
});

const updateCalendarSettingsSchema = z.object({
  whatsapp_mode: z.enum(['GENERAL', 'PER_CALENDAR'], {
    errorMap: () => ({
      message: 'whatsapp_mode debe ser GENERAL o PER_CALENDAR',
    }),
  }),
});

/**
 * Anti-IDOR verification: ensures `ownerUserId` belongs to the active tenant
 * and is currently active by querying `identity-api` (`GET /v1/users` under RLS)
 * forwarding the authenticated admin's Bearer token.
 */
async function verifyOwnerBelongsToActiveTenant(
  ownerUserId: string,
  ctx: ReturnType<typeof getCtx>,
): Promise<boolean> {
  const users = await identityClient.listUsers(ctx);
  return users.some((u) => u.id === ownerUserId && u.is_active);
}

export const calendarsRoutes = new Hono();

// GET /api/calendars
calendarsRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  if (!canReadEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar calendarios.');
  }
  const calendars = await eventsClient.listCalendars(ctx);
  return c.json({ success: true, data: calendars });
});

// GET /api/calendars/settings
calendarsRoutes.get('/settings', async (c) => {
  const ctx = getCtx(c);
  if (!canReadEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar la configuración de calendarios.');
  }
  const settings = await eventsClient.getCalendarSettings(ctx);
  return c.json({ success: true, data: settings });
});

// PATCH /api/calendars/settings
calendarsRoutes.patch('/settings', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo administradores pueden modificar la configuración de WhatsApp de los calendarios.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateCalendarSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Configuración de calendarios inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const updated = await eventsClient.updateCalendarSettings(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'calendar_settings.updated',
      resource_type: 'calendar_settings',
      resource_id: ctx.tenantId ?? 'unknown',
      properties: {
        whatsapp_mode: updated.whatsapp_mode,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: updated });
});

// POST /api/calendars
calendarsRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(c, 'Solo administradores pueden crear calendarios.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createCalendarSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de calendario inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  if (parsed.data.owner_user_id) {
    const belongs = await verifyOwnerBelongsToActiveTenant(parsed.data.owner_user_id, ctx);
    if (!belongs) {
      return c.json(
        {
          success: false,
          code: 'INVALID_OWNER_USER',
          message: 'El colaborador seleccionado no pertenece a este negocio o no está activo.',
        },
        422,
      );
    }
  }

  const created = await eventsClient.createCalendar(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'calendar.created',
      resource_type: 'calendar',
      resource_id: created.id,
      properties: {
        name: created.name,
        owner_user_id: created.owner_user_id,
        is_public: created.is_public,
        is_web_default: created.is_web_default,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/calendars/:id
calendarsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(c, 'Solo administradores pueden modificar calendarios.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateCalendarSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de calendario inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  if (parsed.data.owner_user_id) {
    const belongs = await verifyOwnerBelongsToActiveTenant(parsed.data.owner_user_id, ctx);
    if (!belongs) {
      return c.json(
        {
          success: false,
          code: 'INVALID_OWNER_USER',
          message: 'El colaborador seleccionado no pertenece a este negocio o no está activo.',
        },
        422,
      );
    }
  }

  const updated = await eventsClient.updateCalendar(id, parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'calendar.updated',
      resource_type: 'calendar',
      resource_id: updated.id,
      properties: {
        name: updated.name,
        owner_user_id: updated.owner_user_id,
        is_public: updated.is_public,
        is_web_default: updated.is_web_default,
        updated_fields: Object.keys(parsed.data),
      },
    },
    ctx,
  );

  return c.json({ success: true, data: updated });
});

// GET /api/calendars/:id/availability?starts_at=...&ends_at=...&slot_duration_minutes=...
calendarsRoutes.get('/:id/availability', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  const starts_at = c.req.query('starts_at') || c.req.query('start');
  const ends_at = c.req.query('ends_at') || c.req.query('end');
  const slotDurationRaw =
    c.req.query('slot_duration_minutes') || c.req.query('slotDurationMinutes');

  if (!starts_at || !ends_at) {
    return c.json(
      {
        success: false,
        message: 'Debes indicar los query params starts_at (o start) y ends_at (o end) en formato ISO-8601 UTC',
      },
      400,
    );
  }

  const slot_duration_minutes = slotDurationRaw ? Number(slotDurationRaw) : undefined;

  const availability = await eventsClient.getCalendarAvailability(
    id,
    {
      starts_at,
      ends_at,
      slot_duration_minutes:
        slot_duration_minutes && Number.isFinite(slot_duration_minutes)
          ? slot_duration_minutes
          : undefined,
    },
    ctx,
  );

  return c.json({ success: true, data: availability });
});
