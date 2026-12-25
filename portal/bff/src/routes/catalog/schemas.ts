import { z } from 'zod';
import { isSafeImageUrl } from '../../utils/validation.js';

export const MAX_BULK_ITEMS = 200;
export const MAX_EXPORT_ROWS = 2000;
export const EXPORT_PAGE_SIZE = 100;

const MAX_IMAGE_URL_LEN = 2048;
const MAX_GALLERY_URLS = 8;
const OPTION_KEY_REGEX = /^[a-z0-9_-]{1,40}$/;

export function isSafeCatalogImageUrl(raw: string): boolean {
  return isSafeImageUrl(raw, MAX_IMAGE_URL_LEN);
}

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

export const bulkImportCatalogItemsSchema = z.object({
  duplicate_mode: z.enum(['SKIP', 'UPSERT']).default('SKIP'),
  items: z
    .array(bulkCatalogItemSchema)
    .min(1, 'El lote debe contener al menos 1 ítem.')
    .max(MAX_BULK_ITEMS, `Máximo ${MAX_BULK_ITEMS} ítems por petición.`),
});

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

export const createCategorySchema = z.object({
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

export const updateCategorySchema = z.object({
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

export const createItemSchema = z.intersection(z.object(baseItemFields), itemDetailsSchema);

export const updateItemSchema = z.object({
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

export const createVariantSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la variante es obligatorio').max(150),
  sku: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
    z.string().trim().max(100).nullable().optional(),
  ),
  price_override: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().int().min(0, 'price_override debe ser >= 0').nullable().optional(),
  ),
  duration_override: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().int().positive('duration_override debe ser > 0').nullable().optional(),
  ),
  attributes: variantAttributesSchema.optional(),
  image_url: optionalNullableImageUrlSchema,
  display_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
});

export const updateVariantSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'El nombre de la variante no puede estar vacío')
    .max(150)
    .optional(),
  sku: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
    z.string().trim().max(100).nullable().optional(),
  ),
  price_override: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().int().min(0, 'price_override debe ser >= 0').nullable().optional(),
  ),
  duration_override: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().int().positive('duration_override debe ser > 0').nullable().optional(),
  ),
  attributes: variantAttributesSchema.optional(),
  image_url: optionalNullableImageUrlSchema,
  display_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
});

const CATALOG_WEBHOOK_EVENTS = [
  'catalog.item.changed',
  'catalog.category.changed',
  'catalog.variant.changed',
] as const;

const WEBHOOK_TRIGGER_MODES = ['IMMEDIATE', 'DEBOUNCED', 'MANUAL'] as const;

export const createCatalogWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL inválida'),
  events: z.array(z.enum(CATALOG_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

export const updateCatalogWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL inválida').optional(),
  events: z.array(z.enum(CATALOG_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});
