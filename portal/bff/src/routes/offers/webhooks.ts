import { Hono } from 'hono';
import {
  canManageOffersWebhooks,
  canReadOffersWebhooks,
  forbiddenResponse,
} from '../../auth/permissions.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  createOfferWebhookSchema,
  updateOfferWebhookSchema,
  type OffersRoutesDeps,
} from './schemas.js';

export function createOffersWebhooksRoutes(deps: OffersRoutesDeps): Hono {
  const routes = new Hono();

  // ============================================================================
  // Offers Deploy Hooks (SSG) — mounted at /api/offers/webhooks
  // (Must be registered BEFORE `/:id` so `/webhooks` is never captured as `:id`)
  // ============================================================================

  // GET /api/offers/webhooks
  routes.get('/webhooks', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(c, 'No tienes permisos para ver los Deploy Hooks de ofertas.');
    }
    const data = await deps.offersClient.listWebhooks(ctx);
    return c.json({ success: true, data });
  });

  // POST /api/offers/webhooks
  routes.post('/webhooks', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(c, 'No tienes permisos para crear Deploy Hooks de ofertas.');
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = createOfferWebhookSchema.safeParse(raw);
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
    const data = await deps.offersClient.createWebhook(parsed.data, ctx);
    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.webhook.created',
        resource_type: 'offer_webhook',
        resource_id: data.id,
        properties: { name: data.name, trigger_mode: data.trigger_mode },
      },
      ctx,
    );
    return c.json({ success: true, data }, 201);
  });

  // POST /api/offers/webhooks/flush
  routes.post('/webhooks/flush', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(
        c,
        'No tienes permisos para publicar cambios pendientes de ofertas.',
      );
    }
    const data = await deps.offersClient.flushAllWebhooks(ctx);
    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.webhook.flushed_all',
        resource_type: 'offer_webhook',
        properties: { flushed_count: data.flushed_count },
      },
      ctx,
    );
    return c.json({ success: true, data });
  });

  // PATCH /api/offers/webhooks/:id
  routes.patch('/webhooks/:id', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(c, 'No tienes permisos para editar Deploy Hooks de ofertas.');
    }
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
        422,
      );
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = updateOfferWebhookSchema.safeParse(raw);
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
    const data = await deps.offersClient.updateWebhook(id, parsed.data, ctx);
    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.webhook.updated',
        resource_type: 'offer_webhook',
        resource_id: data.id,
        properties: { updated_fields: Object.keys(parsed.data) },
      },
      ctx,
    );
    return c.json({ success: true, data });
  });

  // DELETE /api/offers/webhooks/:id
  routes.delete('/webhooks/:id', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(c, 'No tienes permisos para eliminar Deploy Hooks de ofertas.');
    }
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
        422,
      );
    }
    await deps.offersClient.deleteWebhook(id, ctx);
    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.webhook.deleted',
        resource_type: 'offer_webhook',
        resource_id: id,
      },
      ctx,
    );
    return c.json({ success: true });
  });

  // POST /api/offers/webhooks/:id/test
  routes.post('/webhooks/:id/test', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(c, 'No tienes permisos para probar Deploy Hooks de ofertas.');
    }
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
        422,
      );
    }
    const data = await deps.offersClient.testWebhook(id, ctx);
    return c.json({ success: true, data });
  });

  // POST /api/offers/webhooks/:id/flush
  routes.post('/webhooks/:id/flush', async (c) => {
    const ctx = getCtx(c);
    if (!canManageOffersWebhooks(ctx.roles)) {
      return forbiddenResponse(
        c,
        'No tienes permisos para publicar cambios pendientes de ofertas.',
      );
    }
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'ID de webhook inválido' },
        422,
      );
    }
    const data = await deps.offersClient.flushWebhook(id, ctx);
    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.webhook.flushed',
        resource_type: 'offer_webhook',
        resource_id: id,
        properties: { flushed_count: data.flushed_count },
      },
      ctx,
    );
    return c.json({ success: true, data });
  });

  return routes;
}
