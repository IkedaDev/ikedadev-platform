import { Hono } from 'hono';
import { z } from 'zod';
import { canReadEvents, canWriteEvents, forbiddenResponse } from '../auth/permissions.js';
import { eventsClient } from '../clients/eventsClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isBookingManagedEvent(metadata: Record<string, unknown> | undefined | null): boolean {
  if (!metadata) return false;
  return metadata.source === 'tenant-portal-bff' || metadata.booking_managed === true;
}

const createEventSchema = z
  .object({
    calendar_id: z.string().uuid('calendar_id debe ser un UUID válido'),
    title: z.string().trim().min(1, 'El título del evento es obligatorio').max(200),
    description: z.string().max(1000).optional().nullable(),
    starts_at: z.string().datetime({ message: 'starts_at debe ser ISO-8601 UTC válido' }),
    ends_at: z.string().datetime({ message: 'ends_at debe ser ISO-8601 UTC válido' }),
    timezone: z.string().trim().min(1).optional(),
    rrule: z.string().trim().max(500).optional().nullable(),
    metadata: z.record(z.unknown()).optional(),
  })
  .refine((v) => new Date(v.starts_at).getTime() < new Date(v.ends_at).getTime(), {
    message: 'La hora de término debe ser posterior a la hora de inicio',
    path: ['ends_at'],
  });

const updateEventSchema = z.object({
  title: z.string().trim().min(1, 'El título del evento es obligatorio').max(200).optional(),
  description: z.string().max(1000).optional().nullable(),
  starts_at: z.string().datetime().optional(),
  ends_at: z.string().datetime().optional(),
  timezone: z.string().trim().min(1).optional(),
  rrule: z.string().trim().max(500).optional().nullable(),
  status: z.enum(['CONFIRMED', 'TENTATIVE', 'CANCELLED']).optional(),
});

export const eventsRoutes = new Hono();

// GET /api/events?calendar_id=...&starts_at=...&ends_at=...
eventsRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  if (!canReadEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar eventos del calendario.');
  }
  const calendarId = c.req.query('calendar_id') || c.req.query('calendarId') || '';
  const startsAt = c.req.query('starts_at') || c.req.query('start') || '';
  const endsAt = c.req.query('ends_at') || c.req.query('end') || '';

  if (!UUID_REGEX.test(calendarId) || !startsAt || !endsAt) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Debes indicar calendar_id (UUID), starts_at y ends_at válidos.',
      },
      422,
    );
  }

  const instances = await eventsClient.listEventsByRange(
    { calendar_id: calendarId, starts_at: startsAt, ends_at: endsAt },
    ctx,
  );

  return c.json({ success: true, data: instances });
});

// GET /api/events/:id
eventsRoutes.get('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar eventos del calendario.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }
  const event = await eventsClient.getEvent(id, ctx);
  return c.json({ success: true, data: event });
});

// POST /api/events (free calendar event / block without booking/service)
eventsRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear eventos en el calendario.');
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = createEventSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos del evento inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const calendar = await eventsClient.getCalendar(parsed.data.calendar_id, ctx);

  const created = await eventsClient.createEvent(
    {
      calendar_id: parsed.data.calendar_id,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      starts_at: parsed.data.starts_at,
      ends_at: parsed.data.ends_at,
      timezone: parsed.data.timezone || calendar.timezone || 'America/Santiago',
      rrule: parsed.data.rrule || null,
      status: 'CONFIRMED',
      metadata: {
        ...(parsed.data.metadata ?? {}),
        source: 'tenant-portal-event',
        kind: 'calendar_event',
      },
    },
    ctx,
  );

  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/events/:id
eventsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar eventos del calendario.');
  }

  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }

  const existing = await eventsClient.getEvent(id, ctx);
  if (isBookingManagedEvent(existing.metadata)) {
    return c.json(
      {
        success: false,
        code: 'BOOKING_MANAGED_EVENT',
        message: 'Este horario pertenece a una reserva y debe gestionarse desde la reserva asociada.',
      },
      409,
    );
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = updateEventSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const updated = await eventsClient.updateEvent(id, parsed.data, ctx);
  return c.json({ success: true, data: updated });
});

// DELETE /api/events/:id
eventsRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteEvents(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar eventos del calendario.');
  }

  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
      422,
    );
  }

  const existing = await eventsClient.getEvent(id, ctx);
  if (isBookingManagedEvent(existing.metadata)) {
    return c.json(
      {
        success: false,
        code: 'BOOKING_MANAGED_EVENT',
        message: 'Este horario pertenece a una reserva y debe eliminarse o cancelarse desde la reserva asociada.',
      },
      409,
    );
  }

  await eventsClient.deleteEvent(id, ctx);
  return c.json({ success: true, message: 'Evento eliminado del calendario' });
});
