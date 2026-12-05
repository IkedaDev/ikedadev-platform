import { Hono } from 'hono';
import { z } from 'zod';
import { canWriteEvents, forbiddenResponse, isTenantAdmin } from '../auth/permissions.js';
import { eventsClient } from '../clients/eventsClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const HHMM_END_REGEX = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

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
  working_hours: workingHoursSchema.optional().nullable(),
});

const updateCalendarSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del calendario es obligatorio').optional(),
  timezone: z.string().trim().min(1).optional(),
  allow_overlaps: z.boolean().optional(),
  is_public: z.boolean().optional(),
  working_hours: workingHoursSchema.optional().nullable(),
});

export const calendarsRoutes = new Hono();

// GET /api/calendars
calendarsRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  const calendars = await eventsClient.listCalendars(ctx);
  return c.json({ success: true, data: calendars });
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
        message: 'Datos de calendario inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await eventsClient.createCalendar(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/calendars/:id
calendarsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para modificar calendarios.');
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
  const updated = await eventsClient.updateCalendar(id, parsed.data, ctx);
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
