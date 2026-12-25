import { Hono } from 'hono';
import { canReadOffers, canWriteOffers, forbiddenResponse } from '../../auth/permissions.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type { Criteria } from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import { createOfferSchema, updateOfferSchema, type OffersRoutesDeps } from './schemas.js';

export function createOffersCrudRoutes(deps: OffersRoutesDeps): Hono {
  const routes = new Hono();

  // POST /api/offers/search
  routes.post('/search', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:read para consultar ofertas.');
    }
    const raw = (await c.req.json().catch(() => ({}))) as Criteria;
    const res = await deps.offersClient.searchOffers(raw ?? {}, ctx);
    return c.json(res);
  });

  // GET /api/offers/active (registered strictly BEFORE `/:id`)
  routes.get('/active', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(
        c,
        'Se requiere permiso offers:read para consultar ofertas activas.',
      );
    }
    const offers = await deps.offersClient.listPublicActive(ctx);
    return c.json({ success: true, data: offers });
  });

  // POST /api/offers
  routes.post('/', async (c) => {
    const ctx = getCtx(c);
    if (!canWriteOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:write para crear ofertas.');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = createOfferSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de oferta inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    const created = await deps.offersClient.createOffer(parsed.data, ctx);

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.offer.created',
        resource_type: 'offer',
        resource_id: created.id,
        properties: {
          offer_type: created.offer_type,
          code: created.code,
          discount_type: created.discount_type,
          discount_value: created.discount_value,
        },
      },
      ctx,
    );

    return c.json({ success: true, data: created }, 201);
  });

  // GET /api/offers/:id
  routes.get('/:id', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:read para ver ofertas.');
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const offer = await deps.offersClient.getOffer(id, ctx);
    return c.json({ success: true, data: offer });
  });

  // PATCH /api/offers/:id
  routes.patch('/:id', async (c) => {
    const ctx = getCtx(c);
    if (!canWriteOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:write para editar ofertas.');
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = updateOfferSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de actualización de oferta inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    const updated = await deps.offersClient.updateOffer(id, parsed.data, ctx);

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.offer.updated',
        resource_type: 'offer',
        resource_id: updated.id,
        properties: {
          updated_fields: Object.keys(parsed.data),
          is_active: updated.is_active,
        },
      },
      ctx,
    );

    return c.json({ success: true, data: updated });
  });

  // DELETE /api/offers/:id
  routes.delete('/:id', async (c) => {
    const ctx = getCtx(c);
    if (!canWriteOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:write para eliminar ofertas.');
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    await deps.offersClient.deleteOffer(id, ctx);

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.offer.deleted',
        resource_type: 'offer',
        resource_id: id,
        properties: { soft_delete: true },
      },
      ctx,
    );

    return c.json({ success: true, message: 'Oferta eliminada correctamente' });
  });

  // GET /api/offers/:id/redemptions
  routes.get('/:id/redemptions', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:read para ver historial de canjes.');
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const rawPage = c.req.query('page');
    const rawLimit = c.req.query('limit');
    const page = rawPage ? Number(rawPage) : 1;
    const limit = rawLimit ? Number(rawLimit) : 20;
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Los parámetros page (>=1) y limit (1..100) deben ser enteros válidos',
        },
        422,
      );
    }

    const res = await deps.offersClient.listRedemptions(id, { page, limit }, ctx);
    return c.json(res);
  });

  return routes;
}
