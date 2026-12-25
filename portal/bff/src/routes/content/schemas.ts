import { z } from 'zod';
import { isSafeImageUrl } from '../../utils/validation.js';

export const articleSeoSchema = z.object({
  meta_title: z.string().max(160).optional().nullable(),
  meta_description: z.string().max(320).optional().nullable(),
  canonical_url: z.string().max(2048).optional().nullable(),
  og_image_url: z.string().max(2048).optional().nullable(),
  noindex: z.boolean().optional(),
});

export const createArticleSchema = z.object({
  category_id: z.string().uuid().optional().nullable(),
  slug: z.string().trim().max(180).optional().nullable(),
  title: z.string().trim().min(1, 'El título es obligatorio').max(255),
  excerpt: z.string().optional().nullable(),
  content_json: z.record(z.unknown()).optional(),
  content_html: z.string().optional(),
  cover_image_url: z.string().max(2048).optional().nullable(),
  author_name_snapshot: z.string().max(150).optional().nullable(),
  seo: articleSeoSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
  tag_ids: z.array(z.string().uuid()).optional(),
});

export const updateArticleSchema = z.object({
  category_id: z.string().uuid().optional().nullable(),
  slug: z.string().trim().max(180).optional(),
  title: z.string().trim().min(1).max(255).optional(),
  excerpt: z.string().optional().nullable(),
  content_json: z.record(z.unknown()).optional(),
  content_html: z.string().optional(),
  cover_image_url: z.string().max(2048).optional().nullable(),
  seo: articleSeoSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
  tag_ids: z.array(z.string().uuid()).optional(),
});

export const updateArticleStatusSchema = z.object({
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED']),
  scheduled_for: z.string().datetime().optional().nullable(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  slug: z.string().trim().max(150).optional(),
  description: z.string().optional().nullable(),
  display_order: z.coerce.number().int().optional(),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  slug: z.string().trim().max(150).optional(),
  description: z.string().optional().nullable(),
  display_order: z.coerce.number().int().optional(),
});

export const createTagSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(100),
  slug: z.string().trim().max(100).optional(),
});

const WEBHOOK_EVENT_VALUES = [
  'article.published',
  'article.updated',
  'article.unpublished',
  'section.published',
  'section.updated',
  'section.unpublished',
  'gallery.published',
  'gallery.updated',
  'gallery.unpublished',
] as const;

const WEBHOOK_TRIGGER_MODES = ['IMMEDIATE', 'DEBOUNCED', 'MANUAL'] as const;

export const createWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL inválida'),
  events: z.array(z.enum(WEBHOOK_EVENT_VALUES)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

export const updateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL inválida').optional(),
  events: z.array(z.enum(WEBHOOK_EVENT_VALUES)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

const SCALAR_FIELD_TYPES = [
  'text',
  'textarea',
  'richtext',
  'image',
  'url',
  'email',
  'phone',
  'boolean',
  'number',
] as const;

const subFieldDefinitionSchema = z.object({
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(150),
  type: z.enum(SCALAR_FIELD_TYPES),
  required: z.boolean().optional().default(false),
  placeholder: z.string().max(255).optional().nullable(),
  help_text: z.string().max(500).optional().nullable(),
});

const sectionFieldDefinitionSchema = z.object({
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(150),
  type: z.enum([...SCALAR_FIELD_TYPES, 'repeater']),
  required: z.boolean().optional().default(false),
  placeholder: z.string().max(255).optional().nullable(),
  help_text: z.string().max(500).optional().nullable(),
  fields: z.array(subFieldDefinitionSchema).max(20).optional().nullable(),
});

export const createSectionSchema = z.object({
  section_key: z.string().trim().min(1, 'La clave de sección es obligatoria').max(100),
  title: z.string().trim().min(1, 'El título es obligatorio').max(255),
  description: z.string().max(1000).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  fields_schema: z.array(sectionFieldDefinitionSchema).max(50).optional().default([]),
  content: z.record(z.unknown()).optional(),
  is_structure_locked: z.boolean().optional(),
});

export const updateSectionSchema = z.object({
  section_key: z.string().trim().min(1).max(100).optional(),
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().max(1000).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  fields_schema: z.array(sectionFieldDefinitionSchema).max(50).optional(),
  content: z.record(z.unknown()).optional(),
  is_structure_locked: z.boolean().optional(),
});

export const updateSectionStatusSchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED']),
});

const blueprintSectionItemSchema = z.object({
  section_key: z.string().trim().min(1, 'La clave de sección es obligatoria').max(100),
  title: z.string().trim().min(1, 'El título es obligatorio').max(255),
  description: z.string().max(1000).optional().nullable(),
  display_order: z.coerce.number().int().optional().default(0),
  fields_schema: z.array(sectionFieldDefinitionSchema).max(50).optional().default([]),
  content: z.record(z.unknown()).optional().nullable(),
  status: z.enum(['DRAFT', 'PUBLISHED']).optional().default('DRAFT'),
  is_structure_locked: z.boolean().optional().default(true),
});

const SITE_SETTING_FIELD_TYPES = [
  'color',
  'select',
  'boolean',
  'text',
  'textarea',
  'number',
  'image',
  'url',
] as const;

const SITE_SETTING_MEDIA_CONTEXTS = ['branding', 'content', 'general'] as const;

const siteSettingOptionSchema = z.object({
  value: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(150),
});

const siteSettingFieldDefinitionSchema = z.object({
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(150),
  type: z.enum(SITE_SETTING_FIELD_TYPES),
  group: z.string().trim().max(100).optional(),
  default: z.unknown().optional(),
  placeholder: z.string().max(255).optional(),
  help_text: z.string().max(500).optional(),
  options: z.array(siteSettingOptionSchema).max(100).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  max_length: z.number().int().min(1).max(5000).optional(),
  media_context: z.enum(SITE_SETTING_MEDIA_CONTEXTS).optional(),
});

const siteSettingsBlueprintSchema = z
  .object({
    template_id: z.string().trim().min(1).max(100),
    schema_version: z.coerce.number().int().min(1).optional(),
    schema: z.array(siteSettingFieldDefinitionSchema).max(100).optional(),
    settings_schema: z.array(siteSettingFieldDefinitionSchema).max(100).optional(),
    values: z.record(z.unknown()).optional().nullable(),
  })
  .transform((data) => ({
    template_id: data.template_id,
    ...(data.schema_version !== undefined ? { schema_version: data.schema_version } : {}),
    schema: data.schema ?? data.settings_schema ?? [],
    ...(data.values !== undefined ? { values: data.values } : {}),
  }));

export const putSiteSettingsSchemaBody = z.object({
  template_id: z.string().trim().min(1, 'template_id es obligatorio').max(100),
  schema_version: z.coerce.number().int().min(1).optional(),
  settings_schema: z.array(siteSettingFieldDefinitionSchema).max(100).default([]),
});

export const patchSiteSettingsBody = z.object({
  values: z.record(z.unknown()),
});

export const importSectionsBlueprintSchema = z
  .object({
    schema_version: z.coerce.number().int().optional(),
    schemaVersion: z.coerce.number().int().optional(),
    template: z.string().trim().max(120).optional().nullable(),
    mode: z.enum(['CREATE_ONLY', 'SYNC_SCHEMA']).optional().default('CREATE_ONLY'),
    include_content: z.boolean().optional().default(true),
    overwrite_existing_content: z.boolean().optional().default(false),
    sections: z
      .array(blueprintSectionItemSchema)
      .min(1, 'El blueprint debe incluir al menos 1 sección')
      .max(50, 'El blueprint no puede superar 50 secciones'),
    settings: siteSettingsBlueprintSchema.optional().nullable(),
  })
  .superRefine((data, ctx) => {
    const version = data.schema_version ?? data.schemaVersion;
    if (version !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['schema_version'],
        message: 'Versión de blueprint no soportada (se esperaba schema_version: 1).',
      });
    }
  });

const safeRequiredImageUrlSchema = z
  .string()
  .trim()
  .min(1, 'La URL de la imagen es obligatoria')
  .max(2048, 'La URL no puede superar 2048 caracteres')
  .refine((v) => isSafeImageUrl(v, 2048), 'La URL de la imagen debe ser una URL HTTPS válida');

const safeOptionalImageUrlSchema = z
  .string()
  .trim()
  .max(2048, 'La URL no puede superar 2048 caracteres')
  .refine((v) => v === '' || isSafeImageUrl(v, 2048), 'La URL debe ser una URL HTTPS válida')
  .transform((v) => (v === '' ? null : v));

const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const safeOptionalDateSchema = z
  .string()
  .trim()
  .refine((v) => v === '' || ISO_DATE_ONLY_REGEX.test(v), 'La fecha debe tener formato YYYY-MM-DD')
  .transform((v) => (v === '' ? null : v));

const gallerySeoSchema = z.object({
  meta_title: z.string().max(160).optional().nullable(),
  meta_description: z.string().max(320).optional().nullable(),
  canonical_url: safeOptionalImageUrlSchema.optional().nullable(),
  og_image_url: safeOptionalImageUrlSchema.optional().nullable(),
  noindex: z.boolean().optional(),
});

const galleryTagsSchema = z
  .array(z.string().trim().min(1).max(60))
  .max(20, 'Máximo 20 etiquetas por galería');

const galleryItemMetadataSchema = z
  .record(z.unknown())
  .refine(
    (obj) =>
      (obj.credit === undefined ||
        (typeof obj.credit === 'string' && obj.credit.trim().length <= 150)) &&
      (obj.location === undefined ||
        (typeof obj.location === 'string' && obj.location.trim().length <= 255)),
    'credit (<=150) o location (<=255) inválidos en metadata',
  )
  .refine((obj) => JSON.stringify(obj).length <= 32 * 1024, 'metadata excede el límite de 32 KiB');

export const createGallerySchema = z.object({
  title: z.string().trim().min(1, 'El título es obligatorio').max(255),
  slug: z.string().trim().max(120).optional(),
  description: z.string().max(4000).optional().nullable(),
  cover_image_url: safeOptionalImageUrlSchema.optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  event_date: safeOptionalDateSchema.optional().nullable(),
  category: z.string().trim().max(100).optional().nullable(),
  tags: galleryTagsSchema.optional(),
  location: z.string().trim().max(255).optional().nullable(),
  credit: z.string().trim().max(150).optional().nullable(),
  is_featured: z.boolean().optional(),
  seo: gallerySeoSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const updateGallerySchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  slug: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(4000).optional().nullable(),
  cover_image_url: safeOptionalImageUrlSchema.optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  event_date: safeOptionalDateSchema.optional().nullable(),
  category: z.string().trim().max(100).optional().nullable(),
  tags: galleryTagsSchema.optional(),
  location: z.string().trim().max(255).optional().nullable(),
  credit: z.string().trim().max(150).optional().nullable(),
  is_featured: z.boolean().optional(),
  seo: gallerySeoSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const updateGalleryStatusSchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED']),
});

export const createGalleryItemSchema = z.object({
  image_url: safeRequiredImageUrlSchema,
  title: z.string().max(255).optional().nullable(),
  caption: z.string().max(4000).optional().nullable(),
  alt_text: z.string().max(255).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  metadata: galleryItemMetadataSchema.optional(),
});

export const batchCreateGalleryItemsSchema = z.object({
  items: z
    .array(createGalleryItemSchema)
    .min(1, 'Debes enviar al menos una imagen')
    .max(50, 'No puedes agregar más de 50 imágenes por lote'),
});

export const updateGalleryItemSchema = z.object({
  image_url: safeRequiredImageUrlSchema.optional(),
  title: z.string().max(255).optional().nullable(),
  caption: z.string().max(4000).optional().nullable(),
  alt_text: z.string().max(255).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  metadata: galleryItemMetadataSchema.optional(),
});

export const reorderGalleryItemsSchema = z.object({
  item_ids: z
    .array(z.string().uuid('Cada item_id debe ser un UUID válido'))
    .min(1, 'Debes enviar al menos un ítem para reordenar')
    .max(200, 'No puedes reordenar más de 200 ítems a la vez')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'No se permiten item_ids duplicados al reordenar',
    ),
});
