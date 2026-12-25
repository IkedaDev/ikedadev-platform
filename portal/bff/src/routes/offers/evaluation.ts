import { Hono } from 'hono';
import {
  canReadCatalog,
  canReadOffers,
  canRedeemOffers,
  forbiddenResponse,
  hasFeature,
} from '../../auth/permissions.js';
import type { RequestContext } from '../../clients/http.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type { CatalogItem, CatalogVariant, EvaluationLineInput } from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  evaluateOffersRequestSchema,
  redeemOffersRequestSchema,
  type OffersRoutesDeps,
} from './schemas.js';

/**
 * Resolves authoritative `unit_price`, `currency`, and `category_id` directly from `catalog-api`
 * so the browser can never manipulate prices during `/evaluate` or `/redeem`.
 */
async function resolveAuthoritativeCatalogLines(
  selections: Array<{ item_id: string; variant_id?: string | null; quantity: number }>,
  catClient: OffersRoutesDeps['catalogClient'],
  ctx: RequestContext,
): Promise<{ ok: true; lines: EvaluationLineInput[] } | { ok: false; message: string }> {
  const itemIds = Array.from(new Set(selections.map((s) => s.item_id)));
  const items = await catClient.batchGetItems(itemIds, ctx);
  const itemMap = new Map<string, CatalogItem>(items.map((it) => [it.id, it]));

  // Load variants only for items where a variant_id was requested
  const itemsNeedingVariants = Array.from(
    new Set(selections.filter((s) => Boolean(s.variant_id)).map((s) => s.item_id)),
  );
  const variantsByItem = new Map<string, Map<string, CatalogVariant>>();
  if (itemsNeedingVariants.length > 0) {
    const lists = await Promise.all(
      itemsNeedingVariants.map(async (itemId) => ({
        itemId,
        variants: await catClient.listVariants(itemId, ctx),
      })),
    );
    for (const entry of lists) {
      variantsByItem.set(entry.itemId, new Map(entry.variants.map((v) => [v.id, v])));
    }
  }

  const resolved: EvaluationLineInput[] = [];
  for (const sel of selections) {
    const item = itemMap.get(sel.item_id);
    if (!item || !item.is_active) {
      return {
        ok: false,
        message: `El ítem ${sel.item_id} no existe o no está activo en el catálogo`,
      };
    }
    let unitPrice = item.base_price;
    let variantId: string | null = null;
    if (sel.variant_id) {
      const variant = variantsByItem.get(sel.item_id)?.get(sel.variant_id);
      if (!variant || !variant.is_active) {
        return {
          ok: false,
          message: `La variante ${sel.variant_id} no existe o no está activa para el ítem ${item.name}`,
        };
      }
      variantId = variant.id;
      if (typeof variant.price_override === 'number') {
        unitPrice = variant.price_override;
      }
    }
    resolved.push({
      item_id: item.id,
      variant_id: variantId,
      category_id: item.category_id ?? null,
      unit_price: unitPrice,
      quantity: sel.quantity,
      currency: item.currency.toUpperCase(),
    });
  }

  return { ok: true, lines: resolved };
}

export function createOffersEvaluationRoutes(deps: OffersRoutesDeps): Hono {
  const routes = new Hono();

  // POST /api/offers/evaluate (pure quote; resolves authoritative prices from catalog-api when active)
  routes.post('/evaluate', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:read para simular descuentos.');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = evaluateOffersRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de evaluación inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    const input = parsed.data;
    const catalogAvailable = hasFeature(ctx.features, 'catalog') && canReadCatalog(ctx.roles);
    let lines: EvaluationLineInput[];

    if (input.items) {
      if (!catalogAvailable) {
        return c.json(
          {
            success: false,
            code: 'MODULE_DISABLED',
            message:
              'El módulo de catálogo no está activo o no tienes permiso catalog:read. Usa simulación manual.',
          },
          403,
        );
      }
      const resolved = await resolveAuthoritativeCatalogLines(
        input.items,
        deps.catalogClient,
        ctx,
      );
      if (!resolved.ok) {
        return c.json(
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: resolved.message,
          },
          422,
        );
      }
      lines = resolved.lines;
    } else {
      // Manual read-only simulation: allowed ONLY when catalog is unavailable or unreadable
      if (catalogAvailable) {
        return c.json(
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message:
              'Debes seleccionar ítems del catálogo (items) cuando el módulo de catálogo está activo.',
          },
          422,
        );
      }
      lines = (input.manual_lines ?? []).map((ml, idx) => ({
        item_id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        variant_id: null,
        category_id: null,
        unit_price: ml.unit_price,
        quantity: ml.quantity,
        currency: ml.currency,
      }));
    }

    const result = await deps.offersClient.evaluate(
      {
        lines,
        coupon_code: input.coupon_code || undefined,
        client_id: input.client_id || undefined,
        at: input.at || undefined,
        schedule_at: input.schedule_at || undefined,
      },
      ctx,
    );

    return c.json({ success: true, data: result });
  });

  // POST /api/offers/redeem (transactional; mandatory Idempotency-Key + authoritative catalog prices)
  routes.post('/redeem', async (c) => {
    const ctx = getCtx(c);
    if (!canRedeemOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:redeem para canjear ofertas.');
    }

    const idempotencyKey = (c.req.header('Idempotency-Key') ?? '').trim();
    if (!idempotencyKey || idempotencyKey.length > 255) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'El header Idempotency-Key es obligatorio (1..255 caracteres).',
        },
        422,
      );
    }

    if (!hasFeature(ctx.features, 'catalog') || !canReadCatalog(ctx.roles)) {
      return c.json(
        {
          success: false,
          code: 'MODULE_DISABLED',
          message:
            'El canje desde el portal requiere el módulo de catálogo activo para validar precios.',
        },
        403,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = redeemOffersRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de canje inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    const input = parsed.data;
    const resolved = await resolveAuthoritativeCatalogLines(input.items, deps.catalogClient, ctx);
    if (!resolved.ok) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: resolved.message,
        },
        422,
      );
    }

    const result = await deps.offersClient.redeem(
      {
        lines: resolved.lines,
        coupon_code: input.coupon_code || undefined,
        client_id: input.client_id || undefined,
        reference_type: input.reference_type,
        reference_id: input.reference_id || undefined,
        schedule_at: input.schedule_at || undefined,
        expected_discount_total: input.expected_discount_total,
        expected_final_total: input.expected_final_total,
        metadata: input.metadata ?? {},
      },
      idempotencyKey,
      ctx,
    );

    if (!result.replayed) {
      deps.telemetryClient.emitAuditEventAsync(
        {
          event_name: 'offers.redemption.applied',
          resource_type: 'offer_redemption',
          resource_id: result.redemptions[0]?.id,
          properties: {
            reference_type: input.reference_type,
            offer_ids: result.redemptions.map((r) => r.offer_id),
            total_discount: result.redemptions.reduce(
              (acc, r) => acc + r.discount_amount_snapshot,
              0,
            ),
          },
        },
        ctx,
      );
    }

    return c.json({ success: true, data: result });
  });

  // POST /api/offers/redemptions/:id/reverse
  routes.post('/redemptions/:id/reverse', async (c) => {
    const ctx = getCtx(c);
    if (!canRedeemOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:redeem para revertir canjes.');
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const reversed = await deps.offersClient.reverseRedemption(id, ctx);

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'offers.redemption.reversed',
        resource_type: 'offer_redemption',
        resource_id: reversed.id,
        properties: { offer_id: reversed.offer_id },
      },
      ctx,
    );

    return c.json({ success: true, data: reversed });
  });

  return routes;
}
