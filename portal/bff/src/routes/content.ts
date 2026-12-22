import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageContentWebhooks,
  canPublishBlog,
  canPublishGallery,
  canPublishSections,
  canReadBlog,
  canReadContentWebhooks,
  canReadGallery,
  canReadSections,
  canWriteBlog,
  canWriteGallery,
  canWriteSections,
  forbiddenResponse,
  hasFeature,
  isPlatformAdmin,
  moduleDisabledResponse,
  requireAnyFeature,
  requireFeature,
} from '../auth/permissions.js';
import { contentClient } from '../clients/contentClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type { ArticleStatus, Criteria, GalleryStatus, SectionStatus } from '../types/platform.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function isSafeGalleryUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) {
    return false;
  }
  const allowHttp =
    process.env.ALLOW_INSECURE_HTTP_URLS === 'true' ||
    process.env.ALLOW_INSECURE_HTTP_URLS === '1';
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && allowHttp) return true;
    return false;
  } catch {
    return false;
  }
}

const articleSeoSchema = z.object({
  meta_title: z.string().max(160).optional().nullable(),
  meta_description: z.string().max(320).optional().nullable(),
  canonical_url: z.string().max(2048).optional().nullable(),
  og_image_url: z.string().max(2048).optional().nullable(),
  noindex: z.boolean().optional(),
});

const createArticleSchema = z.object({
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

const updateArticleSchema = z.object({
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

const updateArticleStatusSchema = z.object({
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED']),
  scheduled_for: z.string().datetime().optional().nullable(),
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  slug: z.string().trim().max(150).optional(),
  description: z.string().optional().nullable(),
  display_order: z.coerce.number().int().optional(),
});

const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  slug: z.string().trim().max(150).optional(),
  description: z.string().optional().nullable(),
  display_order: z.coerce.number().int().optional(),
});

const createTagSchema = z.object({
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

const createWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL inválida'),
  events: z.array(z.enum(WEBHOOK_EVENT_VALUES)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
});

const updateWebhookSchema = z.object({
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

const createSectionSchema = z.object({
  section_key: z.string().trim().min(1, 'La clave de sección es obligatoria').max(100),
  title: z.string().trim().min(1, 'El título es obligatorio').max(255),
  description: z.string().max(1000).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  fields_schema: z.array(sectionFieldDefinitionSchema).max(50).optional().default([]),
  content: z.record(z.unknown()).optional(),
  is_structure_locked: z.boolean().optional(),
});

const updateSectionSchema = z.object({
  section_key: z.string().trim().min(1).max(100).optional(),
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().max(1000).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  fields_schema: z.array(sectionFieldDefinitionSchema).max(50).optional(),
  content: z.record(z.unknown()).optional(),
  is_structure_locked: z.boolean().optional(),
});

const updateSectionStatusSchema = z.object({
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

const putSiteSettingsSchemaBody = z.object({
  template_id: z.string().trim().min(1, 'template_id es obligatorio').max(100),
  schema_version: z.coerce.number().int().min(1).optional(),
  settings_schema: z.array(siteSettingFieldDefinitionSchema).max(100).default([]),
});

const patchSiteSettingsBody = z.object({
  values: z.record(z.unknown()),
});

const importSectionsBlueprintSchema = z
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
  .refine(isSafeGalleryUrl, 'La URL de la imagen debe ser una URL HTTPS válida');

const safeOptionalImageUrlSchema = z
  .string()
  .trim()
  .max(2048, 'La URL no puede superar 2048 caracteres')
  .refine((v) => v === '' || isSafeGalleryUrl(v), 'La URL debe ser una URL HTTPS válida')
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

const createGallerySchema = z.object({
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

const updateGallerySchema = z.object({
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

const updateGalleryStatusSchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED']),
});

const createGalleryItemSchema = z.object({
  image_url: safeRequiredImageUrlSchema,
  title: z.string().max(255).optional().nullable(),
  caption: z.string().max(4000).optional().nullable(),
  alt_text: z.string().max(255).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  metadata: galleryItemMetadataSchema.optional(),
});

const batchCreateGalleryItemsSchema = z.object({
  items: z
    .array(createGalleryItemSchema)
    .min(1, 'Debes enviar al menos una imagen')
    .max(50, 'No puedes agregar más de 50 imágenes por lote'),
});

const updateGalleryItemSchema = z.object({
  image_url: safeRequiredImageUrlSchema.optional(),
  title: z.string().max(255).optional().nullable(),
  caption: z.string().max(4000).optional().nullable(),
  alt_text: z.string().max(255).optional().nullable(),
  display_order: z.coerce.number().int().optional(),
  metadata: galleryItemMetadataSchema.optional(),
});

const reorderGalleryItemsSchema = z.object({
  item_ids: z
    .array(z.string().uuid('Cada item_id debe ser un UUID válido'))
    .min(1, 'Debes enviar al menos un ítem para reordenar')
    .max(200, 'No puedes reordenar más de 200 ítems a la vez')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'No se permiten item_ids duplicados al reordenar',
    ),
});

export const contentRoutes = new Hono();

// Commercial module entitlement guards (3-layer defense: BFF layer)
// Note: `/articles/preview` is self-signed by preview token and excluded from `blog` gate.
contentRoutes.use('/articles', requireFeature('blog'));
contentRoutes.use('/articles/*', async (c, next) => {
  if (c.req.path.endsWith('/articles/preview')) {
    return next();
  }
  return requireFeature('blog')(c, next);
});
contentRoutes.use('/categories', requireFeature('blog'));
contentRoutes.use('/categories/*', requireFeature('blog'));
contentRoutes.use('/tags', requireFeature('blog'));
contentRoutes.use('/tags/*', requireFeature('blog'));
contentRoutes.use('/sections', requireFeature('site_sections'));
contentRoutes.use('/sections/*', requireFeature('site_sections'));
contentRoutes.use('/site-settings', requireFeature('site_sections'));
contentRoutes.use('/site-settings/*', requireFeature('site_sections'));
contentRoutes.use('/galleries', requireFeature('gallery'));
contentRoutes.use('/galleries/*', requireFeature('gallery'));
contentRoutes.use('/webhooks', requireAnyFeature(['blog', 'site_sections', 'gallery']));
contentRoutes.use('/webhooks/*', requireAnyFeature(['blog', 'site_sections', 'gallery']));

// ============================================================================
// Articles
// ============================================================================

contentRoutes.get('/articles', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver los artículos.');
  }
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20) || 20));
  const status = c.req.query('status')?.trim();
  const q = c.req.query('q')?.trim();
  const categoryId = c.req.query('category_id')?.trim();

  const rules: Array<{ field: string; operator: 'eq' | 'contains'; value: unknown }> = [];
  if (status && ['DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED'].includes(status)) {
    rules.push({ field: 'status', operator: 'eq', value: status });
  }
  if (q) {
    rules.push({ field: 'title', operator: 'contains', value: q });
  }
  if (categoryId) {
    if (!isValidUuid(categoryId)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'category_id debe ser un UUID válido' },
        422,
      );
    }
    rules.push({ field: 'category_id', operator: 'eq', value: categoryId });
  }

  const criteria: Criteria = {
    ...(rules.length > 0 ? { filter: { and: rules } } : {}),
    orderBy: [{ field: 'updated_at', direction: 'desc' }],
    pagination: { page, limit },
  };

  const result = await contentClient.searchArticles(criteria, ctx);
  return c.json(result);
});

contentRoutes.get('/articles/preview', async (c) => {
  const token = c.req.query('token')?.trim();
  if (!token) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Falta el parámetro token' },
      422,
    );
  }
  const article = await contentClient.previewArticleByToken(token);
  return c.json({ success: true, data: article });
});

contentRoutes.get('/articles/by-slug/:slug', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar artículos.');
  }
  const slug = c.req.param('slug').trim();
  if (!slug) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'slug es obligatorio' },
      422,
    );
  }
  const article = await contentClient.getArticleBySlug(slug, ctx);
  return c.json({ success: true, data: article });
});

contentRoutes.get('/articles/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar artículos.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  const article = await contentClient.getArticle(id, ctx);
  return c.json({ success: true, data: article });
});

contentRoutes.post('/articles', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear artículos.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createArticleSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de artículo inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const article = await contentClient.createArticle(parsed.data, ctx);
  return c.json({ success: true, data: article }, 201);
});

contentRoutes.patch('/articles/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar artículos.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateArticleSchema.safeParse(raw);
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
  const article = await contentClient.updateArticle(id, parsed.data, ctx);
  return c.json({ success: true, data: article });
});

contentRoutes.patch('/articles/:id/status', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishBlog(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para publicar, programar o archivar artículos.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateArticleStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Estado o fecha programada inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const article = await contentClient.updateArticleStatus(
    id,
    {
      status: parsed.data.status as ArticleStatus,
      scheduled_for: parsed.data.scheduled_for ?? null,
    },
    ctx,
  );

  // Fire-and-forget AUDIT telemetry event on editorial lifecycle transitions
  const eventName =
    article.status === 'PUBLISHED'
      ? 'content.article.published'
      : article.status === 'SCHEDULED'
        ? 'content.article.scheduled'
        : article.status === 'ARCHIVED'
          ? 'content.article.archived'
          : 'content.article.status_changed';

  telemetryClient.emitAuditEventAsync(
    {
      event_name: eventName,
      resource_type: 'article',
      resource_id: article.id,
      properties: {
        slug: article.slug,
        title: article.title,
        status: article.status,
        scheduled_for: article.scheduled_for,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: article });
});

contentRoutes.delete('/articles/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar artículos.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  await contentClient.deleteArticle(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.article.deleted',
      resource_type: 'article',
      resource_id: id,
    },
    ctx,
  );

  return c.json({ success: true });
});

contentRoutes.get('/articles/:id/revisions', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar revisiones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  const revisions = await contentClient.listRevisions(id, ctx);
  return c.json({ success: true, data: revisions });
});

contentRoutes.post('/articles/:id/revisions/:revisionId/restore', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para restaurar revisiones.');
  }
  const id = c.req.param('id');
  const revisionId = c.req.param('revisionId');
  if (!isValidUuid(id) || !isValidUuid(revisionId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo o revisión inválido' },
      422,
    );
  }
  const article = await contentClient.restoreRevision(id, revisionId, ctx);
  return c.json({ success: true, data: article });
});

contentRoutes.post('/articles/:id/preview-token', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para generar enlaces de vista previa.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de artículo inválido' },
      422,
    );
  }
  const token = await contentClient.generatePreviewToken(id, ctx);
  return c.json({ success: true, data: token });
});

// ============================================================================
// Taxonomy (Categories & Tags)
// ============================================================================

contentRoutes.get('/categories', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar categorías editoriales.');
  }
  const data = await contentClient.listCategories(ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/categories', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear categorías editoriales.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createCategorySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Categoría inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await contentClient.createCategory(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

contentRoutes.patch('/categories/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar categorías editoriales.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de categoría inválido' },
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
  const data = await contentClient.updateCategory(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

contentRoutes.delete('/categories/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar categorías editoriales.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de categoría inválido' },
      422,
    );
  }
  await contentClient.deleteCategory(id, ctx);
  return c.json({ success: true });
});

contentRoutes.get('/tags', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar etiquetas.');
  }
  const data = await contentClient.listTags(ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/tags', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishBlog(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo administradores o usuarios con permiso de publicación pueden crear etiquetas del blog.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createTagSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Etiqueta inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await contentClient.createTag(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

contentRoutes.delete('/tags/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishBlog(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo administradores o usuarios con permiso de publicación pueden eliminar etiquetas del blog.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de etiqueta inválido' },
      422,
    );
  }
  await contentClient.deleteTag(id, ctx);
  return c.json({ success: true });
});

// ============================================================================
// Deploy Hooks (SSG)
// ============================================================================

contentRoutes.get('/webhooks', async (c) => {
  const ctx = getCtx(c);
  if (!canReadContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver los Deploy Hooks.');
  }
  const data = await contentClient.listWebhooks(ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/webhooks', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear Deploy Hooks.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createWebhookSchema.safeParse(raw);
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
  if (parsed.data.events) {
    if (parsed.data.events.some((e) => e.startsWith('article.')) && !hasFeature(ctx.features, 'blog')) {
      return moduleDisabledResponse(c, 'blog');
    }
    if (
      parsed.data.events.some((e) => e.startsWith('section.')) &&
      !hasFeature(ctx.features, 'site_sections')
    ) {
      return moduleDisabledResponse(c, 'site_sections');
    }
    if (
      parsed.data.events.some((e) => e.startsWith('gallery.')) &&
      !hasFeature(ctx.features, 'gallery')
    ) {
      return moduleDisabledResponse(c, 'gallery');
    }
  }
  const data = await contentClient.createWebhook(parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

contentRoutes.post('/webhooks/flush', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar cambios pendientes.');
  }
  const data = await contentClient.flushAllWebhooks(ctx);
  return c.json({ success: true, data });
});

contentRoutes.patch('/webhooks/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar Deploy Hooks.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateWebhookSchema.safeParse(raw);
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
  if (parsed.data.events) {
    if (parsed.data.events.some((e) => e.startsWith('article.')) && !hasFeature(ctx.features, 'blog')) {
      return moduleDisabledResponse(c, 'blog');
    }
    if (
      parsed.data.events.some((e) => e.startsWith('section.')) &&
      !hasFeature(ctx.features, 'site_sections')
    ) {
      return moduleDisabledResponse(c, 'site_sections');
    }
    if (
      parsed.data.events.some((e) => e.startsWith('gallery.')) &&
      !hasFeature(ctx.features, 'gallery')
    ) {
      return moduleDisabledResponse(c, 'gallery');
    }
  }
  const data = await contentClient.updateWebhook(id, parsed.data, ctx);
  return c.json({ success: true, data });
});

contentRoutes.delete('/webhooks/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar Deploy Hooks.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  await contentClient.deleteWebhook(id, ctx);
  return c.json({ success: true });
});

contentRoutes.post('/webhooks/:id/test', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para probar Deploy Hooks.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const data = await contentClient.testWebhook(id, ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/webhooks/:id/flush', async (c) => {
  const ctx = getCtx(c);
  if (!canManageContentWebhooks(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar cambios pendientes.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const data = await contentClient.flushWebhook(id, ctx);
  return c.json({ success: true, data });
});

// ============================================================================
// Site Sections (Dynamic Website Sections)
// ============================================================================

contentRoutes.get('/sections', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver las secciones del sitio web.');
  }
  const rawStatus = c.req.query('status')?.trim().toUpperCase();
  if (rawStatus && rawStatus !== 'DRAFT' && rawStatus !== 'PUBLISHED') {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'status debe ser DRAFT o PUBLISHED',
      },
      422,
    );
  }
  const data = await contentClient.listSections(rawStatus as SectionStatus | undefined, ctx);
  return c.json({ success: true, data });
});

contentRoutes.get('/sections/export', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede exportar blueprints de secciones.',
    );
  }
  const rawInclude = c.req.query('include_content')?.trim().toLowerCase();
  const includeContent = rawInclude !== 'false' && rawInclude !== '0';
  const blueprint = await contentClient.exportSections(includeContent, ctx);
  return c.json({ success: true, data: blueprint });
});

contentRoutes.post('/sections/import', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede importar blueprints de secciones.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = importSectionsBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message:
          parsed.error.issues[0]?.message ?? 'Blueprint de secciones inválido.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const schemaVersion = parsed.data.schema_version ?? parsed.data.schemaVersion ?? 1;
  const payload = {
    schema_version: schemaVersion,
    ...(parsed.data.template ? { template: parsed.data.template } : {}),
    mode: parsed.data.mode,
    include_content: parsed.data.include_content,
    overwrite_existing_content: parsed.data.overwrite_existing_content,
    sections: parsed.data.sections,
    ...(parsed.data.settings ? { settings: parsed.data.settings } : {}),
  };

  const result = await contentClient.importSections(payload, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.sections.blueprint_imported',
      resource_type: 'site_section',
      properties: {
        mode: payload.mode,
        template: payload.template ?? null,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result });
});

contentRoutes.get('/sections/by-key/:key', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar secciones del sitio web.');
  }
  const key = c.req.param('key').trim();
  if (!key) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'key es obligatorio' },
      422,
    );
  }
  const data = await contentClient.getSectionByKey(key, ctx);
  return c.json({ success: true, data });
});

contentRoutes.get('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const data = await contentClient.getSection(id, ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/sections', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear secciones del sitio web.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createSectionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de sección inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  if (parsed.data.is_structure_locked === true && !isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede bloquear la estructura de una sección.',
    );
  }
  const section = await contentClient.createSection(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.section.created',
      resource_type: 'site_section',
      resource_id: section.id,
      properties: {
        section_key: section.section_key,
        title: section.title,
        is_structure_locked: section.is_structure_locked,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: section }, 201);
});

contentRoutes.patch('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateSectionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de sección inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const touchesAdminMetadata =
    parsed.data.section_key !== undefined ||
    parsed.data.title !== undefined ||
    parsed.data.description !== undefined ||
    parsed.data.display_order !== undefined ||
    parsed.data.fields_schema !== undefined ||
    parsed.data.is_structure_locked !== undefined;

  if (touchesAdminMetadata && !canPublishSections(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para modificar la estructura o configuración de una sección.',
    );
  }
  if (parsed.data.is_structure_locked !== undefined && !isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede modificar el bloqueo de estructura.',
    );
  }

  const section = await contentClient.updateSection(id, parsed.data, ctx);
  return c.json({ success: true, data: section });
});

contentRoutes.patch('/sections/:id/status', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar o despublicar secciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateSectionStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Estado de sección inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const section = await contentClient.updateSectionStatus(
    id,
    { status: parsed.data.status },
    ctx,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name:
        section.status === 'PUBLISHED'
          ? 'content.section.published'
          : 'content.section.unpublished',
      resource_type: 'site_section',
      resource_id: section.id,
      properties: {
        section_key: section.section_key,
        title: section.title,
        status: section.status,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: section });
});

contentRoutes.delete('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  await contentClient.deleteSection(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.section.deleted',
      resource_type: 'site_section',
      resource_id: id,
    },
    ctx,
  );

  return c.json({ success: true });
});

// ============================================================================
// Site Settings (Schema-Driven Template Design Configuration)
// ============================================================================

contentRoutes.get('/site-settings', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver la configuración de diseño del sitio.');
  }
  const data = await contentClient.getSiteSettings(ctx);
  return c.json({ success: true, data });
});

contentRoutes.put('/site-settings/schema', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede modificar el esquema de diseño de la plantilla.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = putSiteSettingsSchemaBody.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Esquema de diseño de plantilla inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const data = await contentClient.putSiteSettingsSchema(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.site_settings.schema_updated',
      resource_type: 'site_settings',
      properties: {
        template_id: data.template_id,
        schema_version: data.schema_version,
        fields_count: data.settings_schema.length,
      },
    },
    ctx,
  );

  return c.json({ success: true, data });
});

contentRoutes.patch('/site-settings', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para modificar el diseño publicado del sitio web.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = patchSiteSettingsBody.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Valores de diseño inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const data = await contentClient.updateSiteSettings(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.site_settings.updated',
      resource_type: 'site_settings',
      properties: {
        template_id: data.template_id,
        updated_keys: Object.keys(parsed.data.values),
      },
    },
    ctx,
  );

  return c.json({ success: true, data });
});

// ============================================================================
// Galleries (Photo Galleries & Items)
// ============================================================================

contentRoutes.get('/galleries', async (c) => {
  const ctx = getCtx(c);
  if (!canReadGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver las galerías.');
  }
  const rawStatus = c.req.query('status')?.trim().toUpperCase();
  let status: GalleryStatus | undefined;
  if (rawStatus) {
    if (rawStatus !== 'DRAFT' && rawStatus !== 'PUBLISHED') {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'Estado de galería inválido' },
        422,
      );
    }
    status = rawStatus;
  }
  const includeItems = c.req.query('include_items') === 'true';
  const category = c.req.query('category')?.trim() || undefined;
  const tag = c.req.query('tag')?.trim() || undefined;
  const rawFeatured = c.req.query('featured')?.trim().toLowerCase();
  let featured: boolean | undefined;
  if (rawFeatured === 'true') featured = true;
  else if (rawFeatured === 'false') featured = false;
  const rawYear = c.req.query('year')?.trim();
  let year: number | undefined;
  if (rawYear) {
    const parsedYear = Number.parseInt(rawYear, 10);
    if (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'Año inválido (YYYY)' },
        422,
      );
    }
    year = parsedYear;
  }
  const data = await contentClient.listGalleries(
    { status, category, tag, featured, year, include_items: includeItems },
    ctx,
  );
  return c.json({ success: true, data });
});

contentRoutes.get('/galleries/by-slug/:slug', async (c) => {
  const ctx = getCtx(c);
  if (!canReadGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver galerías.');
  }
  const slug = c.req.param('slug').trim();
  if (!slug || slug.length > 120) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Slug de galería inválido' },
      422,
    );
  }
  const data = await contentClient.getGalleryBySlug(slug, ctx);
  return c.json({ success: true, data });
});

contentRoutes.get('/galleries/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver esta galería.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const data = await contentClient.getGallery(id, ctx);
  return c.json({ success: true, data });
});

contentRoutes.post('/galleries', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear galerías.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createGallerySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de galería inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const gallery = await contentClient.createGallery(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.gallery.created',
      resource_type: 'gallery',
      resource_id: gallery.id,
      properties: { slug: gallery.slug, title: gallery.title },
    },
    ctx,
  );

  return c.json({ success: true, data: gallery }, 201);
});

contentRoutes.patch('/galleries/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar galerías.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateGallerySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de galería inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const gallery = await contentClient.updateGallery(id, parsed.data, ctx);
  return c.json({ success: true, data: gallery });
});

contentRoutes.patch('/galleries/:id/status', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar o despublicar galerías.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateGalleryStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Estado de publicación inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const gallery = await contentClient.updateGalleryStatus(id, { status: parsed.data.status }, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name:
        gallery.status === 'PUBLISHED'
          ? 'content.gallery.published'
          : 'content.gallery.unpublished',
      resource_type: 'gallery',
      resource_id: gallery.id,
      properties: { slug: gallery.slug, title: gallery.title, status: gallery.status },
    },
    ctx,
  );

  return c.json({ success: true, data: gallery });
});

contentRoutes.delete('/galleries/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar galerías.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  await contentClient.deleteGallery(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.gallery.deleted',
      resource_type: 'gallery',
      resource_id: id,
    },
    ctx,
  );

  return c.json({ success: true });
});

contentRoutes.post('/galleries/:id/items', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para agregar imágenes a la galería.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createGalleryItemSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de imagen inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const item = await contentClient.addGalleryItem(id, parsed.data, ctx);
  return c.json({ success: true, data: item }, 201);
});

contentRoutes.post('/galleries/:id/items/batch', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para agregar imágenes en lote a la galería.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = batchCreateGalleryItemsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Lote de imágenes inválido (1..50 imágenes con URL HTTPS)',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const items = await contentClient.addGalleryItemsBatch(id, parsed.data.items, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.gallery.items_batch_added',
      resource_type: 'gallery',
      resource_id: id,
      properties: { added_count: items.length },
    },
    ctx,
  );

  return c.json({ success: true, data: items }, 201);
});

contentRoutes.patch('/galleries/:id/items/reorder', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para reordenar imágenes de la galería.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = reorderGalleryItemsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Lista de reordenamiento inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const items = await contentClient.reorderGalleryItems(id, parsed.data.item_ids, ctx);
  return c.json({ success: true, data: items });
});

contentRoutes.patch('/galleries/:id/items/:itemId', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar imágenes de la galería.');
  }
  const id = c.req.param('id');
  const itemId = c.req.param('itemId');
  if (!isValidUuid(id) || !isValidUuid(itemId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería o imagen inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateGalleryItemSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de imagen inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const item = await contentClient.updateGalleryItem(id, itemId, parsed.data, ctx);
  return c.json({ success: true, data: item });
});

contentRoutes.delete('/galleries/:id/items/:itemId', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteGallery(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar imágenes de la galería.');
  }
  const id = c.req.param('id');
  const itemId = c.req.param('itemId');
  if (!isValidUuid(id) || !isValidUuid(itemId)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de galería o imagen inválido' },
      422,
    );
  }
  await contentClient.deleteGalleryItem(id, itemId, ctx);
  return c.json({ success: true });
});
