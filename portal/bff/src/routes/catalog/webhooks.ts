import { Hono } from 'hono';
import {
  canManageCatalogWebhooks,
  canReadCatalogWebhooks,
  forbiddenResponse,
} from '../../auth/permissions.js';
import { catalogClient } from '../../clients/catalogClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { isValidUuid } from '../../utils/validation.js';
import { createCatalogWebhookSchema, updateCatalogWebhookSchema } from './schemas.js';

// ============================================================================
// Catalog Deploy Hooks (SSG) — mounted at /api/catalog/webhooks
// ============================================================================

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
    return forbiddenResponse(
      c,
      'No tienes permisos para publicar cambios pendientes del catálogo.',
    );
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
  if (!isValidUuid(id)) {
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
  if (!isValidUuid(id)) {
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
  if (!isValidUuid(id)) {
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
    return forbiddenResponse(
      c,
      'No tienes permisos para publicar cambios pendientes del catálogo.',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
      422,
    );
  }
  const data = await catalogClient.flushWebhook(id, ctx);
  return c.json({ success: true, data });
});
