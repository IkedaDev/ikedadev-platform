import { Hono } from 'hono';
import { z } from 'zod';
import {
  canReadBookings,
  canReadCrm,
  canReadEvents,
  canWriteCrm,
  forbiddenResponse,
  hasFeature,
  isTenantAdmin,
} from '../auth/permissions.js';
import { bookingsClient } from '../clients/bookingsClient.js';
import { crmClient } from '../clients/crmClient.js';
import { eventsClient } from '../clients/eventsClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type { Calendar, Client, Criteria, FilterRule } from '../types/platform.js';

const MAX_BULK_ITEMS = 200;
const MAX_EXPORT_ROWS = 2000;
const EXPORT_PAGE_SIZE = 100;

const bulkClientItemSchema = z.object({
  row_number: z.number().int().positive().optional(),
  full_name: z.string(),
  email: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  tax_id: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  is_active: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  custom_fields: z.record(z.unknown()).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const bulkImportClientsSchema = z.object({
  duplicate_mode: z.enum(['SKIP', 'UPSERT']).default('SKIP'),
  items: z
    .array(bulkClientItemSchema)
    .min(1, 'El lote debe contener al menos 1 cliente.')
    .max(MAX_BULK_ITEMS, `Máximo ${MAX_BULK_ITEMS} clientes por petición.`),
});

const createClientSchema = z.object({
  full_name: z.string().trim().min(1, 'El nombre completo es obligatorio'),
  email: z.string().email('Email inválido').optional().nullable().or(z.literal('')),
  phone: z.string().optional().nullable(),
  tax_id: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  is_active: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const updateClientSchema = createClientSchema.partial();

const customFieldTypeSchema = z.enum(['text', 'number', 'date', 'boolean', 'select']);

const createCustomFieldSchema = z
  .object({
    label: z.string().trim().min(1, 'La etiqueta es obligatoria').max(120),
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,63}$/, 'La clave debe estar en snake_case minúsculas')
      .optional(),
    field_type: customFieldTypeSchema,
    options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    placeholder: z.string().trim().max(200).optional().nullable(),
    is_required: z.boolean().optional(),
    sort_order: z.number().int().optional(),
  })
  .refine(
    (data) => data.field_type !== 'select' || (Array.isArray(data.options) && data.options.length > 0),
    {
      message: 'Un campo de tipo lista desplegable requiere al menos una opción.',
      path: ['options'],
    },
  );

const updateCustomFieldSchema = z
  .object({
    label: z.string().trim().min(1, 'La etiqueta es obligatoria').max(120).optional(),
    field_type: customFieldTypeSchema.optional(),
    options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    placeholder: z.string().trim().max(200).optional().nullable(),
    is_required: z.boolean().optional(),
    sort_order: z.number().int().optional(),
  })
  .refine(
    (data) =>
      data.field_type !== 'select' ||
      data.options === undefined ||
      data.options.length > 0,
    {
      message: 'Un campo de tipo lista desplegable requiere al menos una opción.',
      path: ['options'],
    },
  );

const tagToneSchema = z.enum(['blue', 'green', 'amber', 'red', 'gray']);

const createClientTagSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la etiqueta es obligatorio').max(40, 'Máximo 40 caracteres'),
  tone: tagToneSchema.default('gray'),
});

const updateClientTagSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la etiqueta es obligatorio').max(40, 'Máximo 40 caracteres').optional(),
  tone: tagToneSchema.optional(),
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const clientsRoutes = new Hono();

// ============================================================================
// Tenant Custom Field Definitions (registered before `/:id`)
// ============================================================================

// GET /api/clients/custom-fields
clientsRoutes.get('/custom-fields', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar campos personalizados.');
  }
  const items = await crmClient.listCustomFields(ctx);
  return c.json({ success: true, data: items });
});

// POST /api/clients/custom-fields (tenant:admin or platform:admin only)
clientsRoutes.post('/custom-fields', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede crear campos personalizados.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createCustomFieldSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos del campo personalizado inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await crmClient.createCustomField(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/clients/custom-fields/:id (tenant:admin or platform:admin only; key is immutable)
clientsRoutes.patch('/custom-fields/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede editar campos personalizados.',
    );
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
  const parsed = updateCustomFieldSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const updated = await crmClient.updateCustomField(id, parsed.data, ctx);
  return c.json({ success: true, data: updated });
});

// DELETE /api/clients/custom-fields/:id (tenant:admin or platform:admin only)
clientsRoutes.delete('/custom-fields/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede eliminar campos personalizados.',
    );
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
  await crmClient.deleteCustomField(id, ctx);
  return c.json({ success: true, message: 'Campo personalizado eliminado' });
});

// ============================================================================
// Tenant Client Tag Catalog (registered before `/:id`)
// ============================================================================

// GET /api/clients/tags
clientsRoutes.get('/tags', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar etiquetas de clientes.');
  }
  const items = await crmClient.listTags(ctx);
  return c.json({ success: true, data: items });
});

// POST /api/clients/tags (tenant:admin or platform:admin only)
clientsRoutes.post('/tags', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede crear etiquetas.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createClientTagSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de etiqueta inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await crmClient.createTag(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/clients/tags/:id (tenant:admin or platform:admin only)
clientsRoutes.patch('/tags/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede editar etiquetas.',
    );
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
  const parsed = updateClientTagSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const updated = await crmClient.updateTag(id, parsed.data, ctx);
  return c.json({ success: true, data: updated });
});

// DELETE /api/clients/tags/:id (tenant:admin or platform:admin only)
clientsRoutes.delete('/tags/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador del negocio o de plataforma puede eliminar etiquetas.',
    );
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
  await crmClient.deleteTag(id, ctx);
  return c.json({ success: true, message: 'Etiqueta eliminada' });
});

// ============================================================================
// Clients CRUD & Search
// ============================================================================

// POST /api/clients/search
clientsRoutes.post('/search', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar clientes.');
  }
  const body = (await c.req.json().catch(() => ({}))) as Criteria;
  const result = await crmClient.searchClients(body, ctx);
  return c.json(result);
});

// POST /api/clients/bulk
clientsRoutes.post('/bulk', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para importar clientes.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = bulkImportClientsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Lote de importación de clientes inválido',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const summary = await crmClient.bulkImportClients(parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'clients.bulk_imported',
      resource_type: 'client',
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        module: 'crm',
        duplicate_mode: parsed.data.duplicate_mode,
        total_rows: parsed.data.items.length,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped,
        failed: summary.failed,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: summary });
});

// GET /api/clients/export
clientsRoutes.get('/export', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para exportar clientes.');
  }

  const search = c.req.query('search')?.trim() ?? '';
  const tag = c.req.query('tag')?.trim() ?? '';
  const isActiveParam = c.req.query('is_active')?.trim() ?? '';

  const andRules: FilterRule[] = [];
  if (search) {
    andRules.push({
      or: [
        { field: 'full_name', operator: 'contains', value: search },
        { field: 'email', operator: 'contains', value: search },
        { field: 'tax_id', operator: 'contains', value: search },
        { field: 'phone', operator: 'contains', value: search },
      ],
    });
  }
  if (tag) {
    andRules.push({ field: 'tags', operator: 'contains', value: tag });
  }
  if (isActiveParam === 'true' || isActiveParam === 'false') {
    andRules.push({ field: 'is_active', operator: 'eq', value: isActiveParam === 'true' });
  }

  const items: Client[] = [];
  let totalAvailable = 0;
  let page = 1;
  const maxPages = Math.ceil(MAX_EXPORT_ROWS / EXPORT_PAGE_SIZE);

  while (page <= maxPages && items.length < MAX_EXPORT_ROWS) {
    const res = await crmClient.searchClients(
      {
        filter: andRules.length > 0 ? { and: andRules } : undefined,
        orderBy: [{ field: 'created_at', direction: 'desc' }],
        pagination: { page, limit: EXPORT_PAGE_SIZE },
      },
      ctx,
    );
    totalAvailable = res.pagination.total_items;
    items.push(...res.data);
    if (!res.pagination.has_next_page || res.data.length === 0) {
      break;
    }
    page += 1;
  }

  const capped = items.slice(0, MAX_EXPORT_ROWS);
  const truncated = totalAvailable > capped.length;

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'clients.exported',
      resource_type: 'client',
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        module: 'crm',
        exported_count: capped.length,
        total_available: totalAvailable,
        truncated,
      },
    },
    ctx,
  );

  return c.json({
    success: true,
    data: capped,
    total_available: totalAvailable,
    truncated,
    max_rows: MAX_EXPORT_ROWS,
  });
});

// GET /api/clients/:id/bookings — Compact booking summary & upcoming/recent list for Client360Drawer
clientsRoutes.get('/:id/bookings', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar clientes.');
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

  if (!hasFeature(ctx.features, 'bookings') || !canReadBookings(ctx.roles)) {
    return c.json({
      success: true,
      data: {
        summary: { total: 0, upcoming: 0, completed: 0, no_show: 0, cancelled: 0 },
        upcoming: [],
        recent: [],
      },
    });
  }

  const [page, calendars] = await Promise.all([
    bookingsClient.searchBookings(
      {
        filter: {
          and: [{ field: 'client_id', operator: 'eq', value: id }],
        },
        orderBy: [{ field: 'starts_at', direction: 'desc' }],
        pagination: { page: 1, limit: 50 },
      },
      ctx,
    ),
    hasFeature(ctx.features, 'events') && canReadEvents(ctx.roles)
      ? eventsClient.listCalendars(ctx).catch((): Calendar[] => [])
      : Promise.resolve([] as Calendar[]),
  ]);

  const calendarMap = new Map(calendars.map((cal) => [cal.id, cal.name]));
  const nowMs = Date.now();

  let completed = 0;
  let noShow = 0;
  let cancelled = 0;

  const mapped = page.data.map((b) => {
    if (b.status === 'COMPLETED') completed += 1;
    else if (b.status === 'NO_SHOW') noShow += 1;
    else if (b.status === 'CANCELLED') cancelled += 1;

    return {
      id: b.id,
      booking_code: b.booking_code,
      calendar_id: b.calendar_id ?? null,
      calendar_name: b.calendar_id ? (calendarMap.get(b.calendar_id) ?? null) : null,
      starts_at: b.starts_at,
      ends_at: b.ends_at,
      status: b.status,
      total_price: b.total_price,
      currency: b.currency,
      items: b.items.map((item) => ({
        name_snapshot: item.name_snapshot,
        quantity: item.quantity,
      })),
    };
  });

  const upcoming = mapped
    .filter(
      (b) =>
        new Date(b.starts_at).getTime() >= nowMs &&
        b.status !== 'CANCELLED' &&
        b.status !== 'COMPLETED' &&
        b.status !== 'NO_SHOW',
    )
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())
    .slice(0, 5);

  const upcomingIds = new Set(upcoming.map((b) => b.id));
  const recent = mapped.filter((b) => !upcomingIds.has(b.id)).slice(0, 8);

  return c.json({
    success: true,
    data: {
      summary: {
        total: page.pagination.total_items,
        completed,
        no_show: noShow,
        cancelled,
        upcoming: upcoming.length,
      },
      upcoming,
      recent,
    },
  });
});

// POST /api/clients
clientsRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear clientes.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createClientSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de cliente inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }

  const payload = {
    ...parsed.data,
    email: parsed.data.email || null,
  };
  const created = await crmClient.createClient(payload, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'client.created',
      resource_type: 'client',
      resource_id: created.id,
      client_id: created.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        full_name: created.full_name,
        email: created.email,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/clients/:id
clientsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar clientes.');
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
  const parsed = updateClientSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de actualización inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }

  const updated = await crmClient.updateClient(id, parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'client.updated',
      resource_type: 'client',
      resource_id: updated.id,
      client_id: updated.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        updated_fields: Object.keys(parsed.data),
      },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

// DELETE /api/clients/:id
clientsRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCrm(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar clientes.');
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
  await crmClient.deleteClient(id, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'client.deleted',
      resource_type: 'client',
      resource_id: id,
      client_id: id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
    },
    ctx,
  );
  return c.json({ success: true, message: 'Cliente eliminado' });
});
