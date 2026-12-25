import { Hono } from 'hono';
import { canReadCatalog, canWriteCatalog, forbiddenResponse } from '../../auth/permissions.js';
import { catalogClient } from '../../clients/catalogClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type {
  CatalogItem,
  CreateCatalogItemCommand,
  Criteria,
  FilterRule,
  ItemDetails,
  UpdateCatalogItemCommand,
} from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  bulkImportCatalogItemsSchema,
  createItemSchema,
  createVariantSchema,
  EXPORT_PAGE_SIZE,
  MAX_EXPORT_ROWS,
  updateItemSchema,
  updateVariantSchema,
} from './schemas.js';

export const itemsRoutes = new Hono();

// Static routes registered strictly BEFORE `/:id`

// POST /api/items/search
itemsRoutes.post('/search', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar el catálogo.');
  }
  const criteria = (await c.req.json().catch(() => ({}))) as Criteria;
  const result = await catalogClient.searchItems(criteria, ctx);
  return c.json(result);
});

// POST /api/items/bulk
itemsRoutes.post('/bulk', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para importar ítems del catálogo.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = bulkImportCatalogItemsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Lote de importación de catálogo inválido',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const summary = await catalogClient.bulkImportItems(parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.bulk_imported',
      resource_type: 'catalog_item',
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        module: 'catalog',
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

// GET /api/items/export
itemsRoutes.get('/export', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para exportar el catálogo.');
  }

  const search = c.req.query('search')?.trim() ?? '';
  const itemType = c.req.query('item_type')?.trim().toUpperCase() ?? '';
  const categoryId = c.req.query('category_id')?.trim() ?? '';

  if (categoryId && !isValidUuid(categoryId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'category_id debe ser un UUID válido',
      },
      422,
    );
  }

  const andRules: FilterRule[] = [];
  if (search) {
    andRules.push({
      or: [
        { field: 'name', operator: 'contains', value: search },
        { field: 'sku', operator: 'contains', value: search },
      ],
    });
  }
  if (itemType === 'SERVICE' || itemType === 'PRODUCT' || itemType === 'BUNDLE') {
    andRules.push({ field: 'item_type', operator: 'eq', value: itemType });
  }
  if (categoryId) {
    andRules.push({ field: 'category_id', operator: 'eq', value: categoryId });
  }

  const items: CatalogItem[] = [];
  let totalAvailable = 0;
  let page = 1;
  const maxPages = Math.ceil(MAX_EXPORT_ROWS / EXPORT_PAGE_SIZE);

  while (page <= maxPages && items.length < MAX_EXPORT_ROWS) {
    const res = await catalogClient.searchItems(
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
      event_name: 'catalog.exported',
      resource_type: 'catalog_item',
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        module: 'catalog',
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

// POST /api/items
itemsRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear ítems del catálogo.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createItemSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de ítem de catálogo inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }

  const created = await catalogClient.createItem(parsed.data as CreateCatalogItemCommand, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.created',
      resource_type: 'catalog_item',
      resource_id: created.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        name: created.name,
        item_type: created.item_type,
        base_price: created.base_price,
        currency: created.currency,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/items/:id
itemsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar ítems del catálogo.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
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
  const parsed = updateItemSchema.safeParse(raw);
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

  const data = parsed.data;
  let details: ItemDetails | undefined = data.details;

  if (!details && data.item_type) {
    if (data.item_type === 'SERVICE' && data.duration_minutes) {
      details = {
        item_type: 'SERVICE',
        duration_minutes: data.duration_minutes,
        buffer_minutes: data.buffer_minutes ?? 0,
      };
    } else if (data.item_type === 'PRODUCT') {
      details = {
        item_type: 'PRODUCT',
        unit_of_measure: data.unit_of_measure ?? null,
        track_inventory: data.track_inventory ?? false,
      };
    } else if (data.item_type === 'BUNDLE') {
      details = {
        item_type: 'BUNDLE',
        items: data.items ?? [],
      };
    }
  }

  const cmd: UpdateCatalogItemCommand = {
    category_id: data.category_id,
    sku: data.sku,
    name: data.name,
    description: data.description,
    image_url: data.image_url,
    gallery_urls: data.gallery_urls,
    base_price: data.base_price,
    currency: data.currency,
    tax_rate_bps: data.tax_rate_bps,
    tax_included: data.tax_included,
    details,
    is_active: data.is_active,
    metadata: data.metadata,
    option_schema: data.option_schema,
  };

  const updated = await catalogClient.updateItem(id, cmd, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.updated',
      resource_type: 'catalog_item',
      resource_id: updated.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        name: updated.name,
        updated_fields: Object.keys(parsed.data),
      },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

// DELETE /api/items/:id
itemsRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar ítems del catálogo.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  await catalogClient.deleteItem(id, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.deleted',
      resource_type: 'catalog_item',
      resource_id: id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
    },
    ctx,
  );
  return c.json({ success: true, message: 'Ítem eliminado' });
});

// GET /api/items/:id
itemsRoutes.get('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar ítems del catálogo.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const item = await catalogClient.getItemById(id, ctx);
  return c.json({ success: true, data: item });
});

// GET /api/items/:id/variants
itemsRoutes.get('/:id/variants', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar variantes del catálogo.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const variants = await catalogClient.listVariants(id, ctx);
  return c.json({ success: true, data: variants });
});

// POST /api/items/:id/variants
itemsRoutes.post('/:id/variants', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear variantes del catálogo.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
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
  const parsed = createVariantSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de variante inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const created = await catalogClient.createVariant(id, parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.variant_created',
      resource_type: 'catalog_item_variant',
      resource_id: created.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        item_id: id,
        name: created.name,
        sku: created.sku,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/items/:id/variants/:variantId
itemsRoutes.patch('/:id/variants/:variantId', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar variantes del catálogo.');
  }
  const id = c.req.param('id');
  const variantId = c.req.param('variantId');
  if (!isValidUuid(id) || !isValidUuid(variantId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y variantId deben ser UUID válidos',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateVariantSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de variante inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  // Preserve explicit `null` keys (clearing nullable fields) while omitting undefined keys
  const payload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v !== undefined) {
      payload[k] = v;
    }
  }
  const updated = await catalogClient.updateVariant(id, variantId, payload, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.variant_updated',
      resource_type: 'catalog_item_variant',
      resource_id: updated.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        item_id: id,
        name: updated.name,
        updated_fields: Object.keys(payload),
      },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

// DELETE /api/items/:id/variants/:variantId
itemsRoutes.delete('/:id/variants/:variantId', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar variantes del catálogo.');
  }
  const id = c.req.param('id');
  const variantId = c.req.param('variantId');
  if (!isValidUuid(id) || !isValidUuid(variantId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y variantId deben ser UUID válidos',
      },
      422,
    );
  }
  await catalogClient.deleteVariant(id, variantId, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.variant_deleted',
      resource_type: 'catalog_item_variant',
      resource_id: variantId,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        item_id: id,
      },
    },
    ctx,
  );
  return c.json({ success: true, message: 'Variante eliminada' });
});
