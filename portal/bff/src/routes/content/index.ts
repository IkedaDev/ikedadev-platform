import { Hono } from 'hono';
import {
  canManageContentWebhooks,
  canReadContentWebhooks,
  forbiddenResponse,
  hasFeature,
  moduleDisabledResponse,
  requireAnyFeature,
  requireFeature,
} from '../../auth/permissions.js';
import { contentClient } from '../../clients/contentClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { isValidUuid } from '../../utils/validation.js';
import { articlesRoutes } from './articles.js';
import { galleriesRoutes } from './galleries.js';
import { createWebhookSchema, updateWebhookSchema } from './schemas.js';
import { sectionsRoutes } from './sections.js';

export const contentRoutes = new Hono();

// Commercial module entitlement guards (3-layer defense: BFF layer)
// Registered strictly BEFORE mounting sub-routers.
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

contentRoutes.route('/', articlesRoutes);
contentRoutes.route('/', sectionsRoutes);
contentRoutes.route('/', galleriesRoutes);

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
    if (
      parsed.data.events.some((e) => e.startsWith('article.')) &&
      !hasFeature(ctx.features, 'blog')
    ) {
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
    if (
      parsed.data.events.some((e) => e.startsWith('article.')) &&
      !hasFeature(ctx.features, 'blog')
    ) {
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
