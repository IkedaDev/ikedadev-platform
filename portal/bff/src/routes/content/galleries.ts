import { Hono } from 'hono';
import {
  canPublishGallery,
  canReadGallery,
  canWriteGallery,
  forbiddenResponse,
} from '../../auth/permissions.js';
import { contentClient } from '../../clients/contentClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type { GalleryStatus } from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  batchCreateGalleryItemsSchema,
  createGalleryItemSchema,
  createGallerySchema,
  reorderGalleryItemsSchema,
  updateGalleryItemSchema,
  updateGallerySchema,
  updateGalleryStatusSchema,
} from './schemas.js';

export const galleriesRoutes = new Hono();

// ============================================================================
// Galleries (Photo Galleries & Items)
// ============================================================================

galleriesRoutes.get('/galleries', async (c) => {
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

galleriesRoutes.get('/galleries/by-slug/:slug', async (c) => {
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

galleriesRoutes.get('/galleries/:id', async (c) => {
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

galleriesRoutes.post('/galleries', async (c) => {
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

galleriesRoutes.patch('/galleries/:id', async (c) => {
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

galleriesRoutes.patch('/galleries/:id/status', async (c) => {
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

galleriesRoutes.delete('/galleries/:id', async (c) => {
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

galleriesRoutes.post('/galleries/:id/items', async (c) => {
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

galleriesRoutes.post('/galleries/:id/items/batch', async (c) => {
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

galleriesRoutes.patch('/galleries/:id/items/reorder', async (c) => {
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

galleriesRoutes.patch('/galleries/:id/items/:itemId', async (c) => {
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

galleriesRoutes.delete('/galleries/:id/items/:itemId', async (c) => {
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
