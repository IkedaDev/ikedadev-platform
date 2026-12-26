import { Hono } from 'hono';
import { canReadCatalog, canWriteCatalog, forbiddenResponse } from '../../auth/permissions.js';
import { catalogClient } from '../../clients/catalogClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { isValidUuid } from '../../utils/validation.js';
import { createCategorySchema, updateCategorySchema } from './schemas.js';

export const categoriesRoutes = new Hono();

// GET /api/categories
categoriesRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCatalog(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar categorías del catálogo.');
  }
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
  await catalogClient.deleteCategory(id, ctx);
  return c.json({ success: true, message: 'Categoría eliminada' });
});
