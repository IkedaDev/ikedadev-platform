import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageCatalogWebhooks,
  canReadCatalog,
  canReadCatalogWebhooks,
  canWriteCatalog,
  forbiddenResponse,
} from '../auth/permissions.js';
import { catalogClient } from '../clients/catalogClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { config } from '../config.js';
import type {
  CatalogItem,
  CreateCatalogItemCommand,
  Criteria,
  FilterRule,
  ItemDetails,
  UpdateCatalogItemCommand,
} from '../types/platform.js';

const MAX_BULK_ITEMS = 200;
const MAX_EXPORT_ROWS = 2000;
const EXPORT_PAGE_SIZE = 100;

const bulkCatalogItemSchema = z.object({
  row_number: z.number().int().positive().optional(),
  item_type: z.string(),
  name: z.string(),
  sku: z.string().optional().nullable(),
  category_id: z.string().uuid().optional().nullable(),
  category_name: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  image_url: z.string().optional().nullable(),
  gallery_urls: z.array(z.string()).optional(),
  base_price: z.coerce.number().int(),
  currency: z.string().optional(),
  tax_rate_bps: z.coerce.number().int().optional(),
  tax_included: z.boolean().optional(),
  duration_minutes: z.coerce.number().int().optional().nullable(),
  buffer_minutes: z.coerce.number().int().optional().nullable(),
  unit_of_measure: z.string().optional().nullable(),
  track_inventory: z.boolean().optional(),
  items: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        quantity: z.coerce.number().int().positive(),
      }),
    )
    .optional(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const bulkImportCatalogItemsSchema = z.object({
  duplicate_mode: z.enum(['SKIP', 'UPSERT']).default('SKIP'),
  items: z
    .array(bulkCatalogItemSchema)
    .min(1, 'El lote debe contener al menos 1 ítem.')
    .max(MAX_BULK_ITEMS, `Máximo ${MAX_BULK_ITEMS} ítems por petición.`),
});

const MAX_IMAGE_URL_LEN = 2048;
const MAX_GALLERY_URLS = 8;
const OPTION_KEY_REGEX = /^[a-z0-9_-]{1,40}$/;

const optionAxisSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(OPTION_KEY_REGEX, 'La clave del eje debe usar [a-z0-9_-] (1 a 40 caracteres)'),
  label: z
    .string()
    .trim()
    .min(1, 'El nombre del eje es obligatorio')
    .max(60, 'El nombre del eje no puede superar 60 caracteres'),
  values: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Cada valor debe tener al menos 1 carácter')
        .max(80, 'Cada valor no puede superar 80 caracteres'),
    )
    .min(1, 'Cada eje debe tener al menos un valor')
    .max(50, 'Cada eje admite como máximo 50 valores')
    .refine(
      (vals) => new Set(vals).size === vals.length,
      'Los valores de un eje no pueden repetirse',
    ),
});

const optionSchemaField = z
  .array(optionAxisSchema)
  .max(5, 'Se admiten como máximo 5 ejes de opciones')
  .refine(
    (axes) => new Set(axes.map((a) => a.key)).size === axes.length,
    'Las claves de los ejes no pueden repetirse',
  );

const variantAttributesSchema = z
  .record(
    z.string().trim().regex(OPTION_KEY_REGEX, 'Clave de atributo inválida ([a-z0-9_-], 1..40)'),
    z
      .string()
      .trim()
      .min(1, 'El valor del atributo no puede estar vacío')
      .max(100, 'El valor del atributo no puede superar 100 caracteres'),
  )
  .refine((attrs) => Object.keys(attrs).length <= 10, 'Máximo 10 atributos por variante');

export function isSafeCatalogImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IMAGE_URL_LEN) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (trimmed.startsWith('//')) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
    if (parsed.protocol === 'http:' && !config.BFF_PUBLIC_URL.startsWith('https://')) {
      return Boolean(parsed.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

const safeImageUrlSchema = z
  .string()
  .trim()
  .max(MAX_IMAGE_URL_LEN, `La URL de imagen no puede superar ${MAX_IMAGE_URL_LEN} caracteres`)
  .refine(isSafeCatalogImageUrl, 'URL de imagen inválida (usa https://)');

const optionalNullableImageUrlSchema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
  safeImageUrlSchema.nullable().optional(),
);

const galleryUrlsSchema = z
  .array(safeImageUrlSchema)
  .max(MAX_GALLERY_URLS, `La galería admite como máximo ${MAX_GALLERY_URLS} imágenes`)
  .refine(
    (urls) => new Set(urls).size === urls.length,
    'La galería no puede contener URLs duplicadas',
  );

const createCategorySchema = z.object({
  parent_id: z.string().uuid().optional().nullable(),
  name: z.string().trim().min(1, 'El nombre de la categoría es obligatorio'),
  slug: z
    .string()
    .trim()
    .min(1, 'El slug es obligatorio')
    .regex(/^[a-z0-9-]+$/, 'El slug solo puede contener minúsculas, números y guiones'),
  description: z.string().optional().nullable(),
  display_order: z.number().int().optional(),
  is_active: z.boolean().optional(),
});

const updateCategorySchema = z.object({
  parent_id: z.string().uuid().optional().nullable(),
  name: z.string().trim().min(1, 'El nombre de la categoría no puede estar vacío').optional(),
  slug: z
    .string()
    .trim()
    .min(1, 'El slug no puede estar vacío')
    .regex(/^[a-z0-9-]+$/, 'El slug solo puede contener minúsculas, números y guiones')
    .optional(),
  description: z.string().optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
});

const itemDetailsSchema = z.discriminatedUnion('item_type', [
  z.object({
    item_type: z.literal('SERVICE'),
    duration_minutes: z.coerce.number().int().positive('duration_minutes debe ser > 0'),
    buffer_minutes: z.coerce.number().int().min(0).optional().default(0),
  }),
  z.object({
    item_type: z.literal('PRODUCT'),
    unit_of_measure: z.string().optional().nullable(),
    track_inventory: z.boolean().optional().default(false),
  }),
  z.object({
    item_type: z.literal('BUNDLE'),
    items: z
      .array(
        z.object({
          item_id: z.string().uuid(),
          quantity: z.coerce.number().int().positive(),
        }),
      )
      .optional()
      .default([]),
  }),
]);

const baseItemFields = {
  category_id: z.string().uuid().optional().nullable(),
  sku: z.string().optional().nullable(),
  name: z.string().trim().min(1, 'El nombre del ítem es obligatorio'),
  description: z.string().optional().nullable(),
  image_url: optionalNullableImageUrlSchema,
  gallery_urls: galleryUrlsSchema.optional(),
  base_price: z.coerce.number().int().min(0, 'base_price debe ser >= 0'),
  currency: z.string().length(3).optional().default('CLP'),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional(),
  tax_included: z.boolean().optional(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
  option_schema: optionSchemaField.optional(),
};

const createItemSchema = z.intersection(z.object(baseItemFields), itemDetailsSchema);

const updateItemSchema = z.object({
  category_id: z.string().uuid().optional().nullable(),
  sku: z.string().optional().nullable(),
  name: z.string().trim().min(1).optional(),
  description: z.string().optional().nullable(),
  image_url: optionalNullableImageUrlSchema,
  gallery_urls: galleryUrlsSchema.optional(),
  base_price: z.coerce.number().int().min(0).optional(),
  currency: z.string().length(3).optional(),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional(),
  tax_included: z.boolean().optional(),
  details: itemDetailsSchema.optional(),
  // Also accept flattened fields from clients and pack them into `details` for catalog-api
  item_type: z.enum(['SERVICE', 'PRODUCT', 'BUNDLE']).optional(),
  duration_minutes: z.coerce.number().int().positive().optional(),
  buffer_minutes: z.coerce.number().int().min(0).optional(),
  unit_of_measure: z.string().optional().nullable(),
  track_inventory: z.boolean().optional(),
  items: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        quantity: z.coerce.number().int().positive(),
      }),
    )
    .optional(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
  option_schema: optionSchemaField.optional(),
});

const createVariantSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la variante es obligatorio').max(150),
  sku: z
    .preprocess((val) => (typeof val === 'string' && val.trim() === '' ? null : val), z.string().trim().max(100).nullable().optional()),
  price_override: z
    .preprocess(
      (val) => (val === '' ? null : val),
      z.coerce.number().int().min(0, 'price_override debe ser >= 0').nullable().optional(),
    ),
  duration_override: z
    .preprocess(
      (val) => (val === '' ? null : val),
      z.coerce.number().int().positive('duration_override debe ser > 0').nullable().optional(),
    ),
  attributes: variantAttributesSchema.optional(),
  image_url: optionalNullableImageUrlSchema,
  display_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
});

const updateVariantSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la variante no puede estar vacío').max(150).optional(),
  sku: z
    .preprocess((val) => (typeof val === 'string' && val.trim() === '' ? null : val), z.string().trim().max(100).nullable().optional()),
  price_override: z
    .preprocess(
      (val) => (val === '' ? null : val),
      z.coerce.number().int().min(0, 'price_override debe ser >= 0').nullable().optional(),
    ),
  duration_override: z
    .preprocess(
      (val) => (val === '' ? null : val),
      z.coerce.number().int().positive('duration_override debe ser > 0').nullable().optional(),
    ),
  attributes: variantAttributesSchema.optional(),
  image_url: optionalNullableImageUrlSchema,
  display_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
});

import { getAuthRequestContext as getCtx } from '../middleware/auth.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const categoriesRoutes = new Hono();

// GET /api/categories
categoriesRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  const categories = await catalogClient.listCategories(ctx);
  return c.json({ success: true, data: categories });
});

// POST /api/categories
categoriesRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear categorías de catálogo.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createCategorySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de categoría inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await catalogClient.createCategory(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/categories/:id
categoriesRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar categorías de catálogo.');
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
  const parsed = updateCategorySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de categoría inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const updated = await catalogClient.updateCategory(id, parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'catalog.category_updated',
      resource_type: 'category',
      resource_id: updated.id,
      actor_id: ctx.actorId,
      request_id: ctx.requestId,
      properties: {
        name: updated.name,
        slug: updated.slug,
        updated_fields: Object.keys(parsed.data),
      },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

// DELETE /api/categories/:id
categoriesRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar categorías de catálogo.');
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
  await catalogClient.deleteCategory(id, ctx);
  return c.json({ success: true, message: 'Categoría eliminada' });
});

export const itemsRoutes = new Hono();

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

  if (categoryId && !UUID_REGEX.test(categoryId)) {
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
  if (!UUID_REGEX.test(id) || !UUID_REGEX.test(variantId)) {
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
  if (!UUID_REGEX.test(id) || !UUID_REGEX.test(variantId)) {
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

// ============================================================================
// Catalog Deploy Hooks (SSG) — mounted at /api/catalog/webhooks
// ============================================================================

const CATALOG_WEBHOOK_EVENTS = [
  'catalog.item.changed',
  'catalog.category.changed',
  'catalog.variant.changed',
] as const;

const WEBHOOK_TRIGGER_MODES = ['IMMEDIATE', 'DEBOUNCED', 'MANUAL'] as const;

const createCatalogWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL inválida'),
  events: z.array(z.enum(CATALOG_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

const updateCatalogWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL inválida').optional(),
  events: z.array(z.enum(CATALOG_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

export const catalogWebhooksRoutes = new Hono();

catalogWebhooksRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver los Deploy Hooks del catálogo.');
  }
  const data = await catalogClient.listWebhooks(ctx);
  return c.json({ success: true, data });
});

catalogWebhooksRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear Deploy Hooks del catálogo.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createCatalogWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Deploy Hook inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await catalogClient.createWebhook(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

catalogWebhooksRoutes.post('/flush', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar cambios pendientes del catálogo.');
  }
  const data = await catalogClient.flushAllWebhooks(ctx);
  return c.json({ success: true, data });
});

catalogWebhooksRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar Deploy Hooks del catálogo.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateCatalogWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de Deploy Hook inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await catalogClient.updateWebhook(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

catalogWebhooksRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar Deploy Hooks del catálogo.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  await catalogClient.deleteWebhook(id, ctx);
  return c.json({ success: true });
});

catalogWebhooksRoutes.post('/:id/test', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para probar Deploy Hooks del catálogo.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const data = await catalogClient.testWebhook(id, ctx);
  return c.json({ success: true, data });
});

catalogWebhooksRoutes.post('/:id/flush', async (c) => {
  const ctx = getCtx(c);
  if (!canManageCatalogWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar cambios pendientes del catálogo.');
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const data = await catalogClient.flushWebhook(id, ctx);
  return c.json({ success: true, data });
});
