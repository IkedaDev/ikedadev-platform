import { Hono } from 'hono';
import {
  canPublishBlog,
  canReadBlog,
  canWriteBlog,
  forbiddenResponse,
} from '../../auth/permissions.js';
import { contentClient } from '../../clients/contentClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type { ArticleStatus, Criteria } from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  createArticleSchema,
  createCategorySchema,
  createTagSchema,
  updateArticleSchema,
  updateArticleStatusSchema,
  updateCategorySchema,
} from './schemas.js';

export const articlesRoutes = new Hono();

// ============================================================================
// Articles
// ============================================================================

articlesRoutes.get('/articles', async (c) => {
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

articlesRoutes.get('/articles/preview', async (c) => {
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

articlesRoutes.get('/articles/by-slug/:slug', async (c) => {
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

articlesRoutes.get('/articles/:id', async (c) => {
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

articlesRoutes.post('/articles', async (c) => {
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

articlesRoutes.patch('/articles/:id', async (c) => {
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

articlesRoutes.patch('/articles/:id/status', async (c) => {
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

articlesRoutes.delete('/articles/:id', async (c) => {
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

articlesRoutes.get('/articles/:id/revisions', async (c) => {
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

articlesRoutes.post('/articles/:id/revisions/:revisionId/restore', async (c) => {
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

articlesRoutes.post('/articles/:id/preview-token', async (c) => {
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

articlesRoutes.get('/categories', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar categorías editoriales.');
  }
  const data = await contentClient.listCategories(ctx);
  return c.json({ success: true, data });
});

articlesRoutes.post('/categories', async (c) => {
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

articlesRoutes.patch('/categories/:id', async (c) => {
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

articlesRoutes.delete('/categories/:id', async (c) => {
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

articlesRoutes.get('/tags', async (c) => {
  const ctx = getCtx(c);
  if (!canReadBlog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar etiquetas.');
  }
  const data = await contentClient.listTags(ctx);
  return c.json({ success: true, data });
});

articlesRoutes.post('/tags', async (c) => {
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

articlesRoutes.delete('/tags/:id', async (c) => {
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
