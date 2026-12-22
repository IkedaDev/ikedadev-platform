import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageOffersWebhooks,
  canReadCatalog,
  canReadOffers,
  canReadOffersWebhooks,
  canRedeemOffers,
  canWriteOffers,
  forbiddenResponse,
  hasFeature,
} from '../auth/permissions.js';
import { catalogClient } from '../clients/catalogClient.js';
import type { RequestContext } from '../clients/http.js';
import { offersClient, type OffersClientPort } from '../clients/offersClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type {
  CatalogItem,
  CatalogVariant,
  Criteria,
  EvaluationLineInput,
} from '../types/platform.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HHMM_REGEX = /^\d{2}:\d{2}$/;
const COUPON_CODE_REGEX = /^[A-Z0-9_-]{2,64}$/;
const CURRENCY_REGEX = /^[A-Z]{3}$/;
const MAX_CONDITIONS_BYTES = 8 * 1024;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseHhmmToMinutes(raw: string, allow24: boolean): number | null {
  if (!HHMM_REGEX.test(raw)) return null;
  const hh = Number(raw.slice(0, 2));
  const mm = Number(raw.slice(3, 5));
  if (hh === 24 && mm === 0 && allow24) return 24 * 60;
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

const scheduleWindowSchema = z
  .object({
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Selecciona al menos un día (1=Lun..7=Dom)')
      .max(7),
    start: z.string().regex(HHMM_REGEX, 'Formato de hora inicio inválido (HH:MM)'),
    end: z.string().regex(HHMM_REGEX, 'Formato de hora fin inválido (HH:MM)'),
  })
  .strict()
  .superRefine((win, ctx) => {
    if (new Set(win.days).size !== win.days.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['days'],
        message: 'No puede haber días duplicados en el mismo tramo',
      });
    }
    const startMin = parseHhmmToMinutes(win.start, false);
    const endMin = parseHhmmToMinutes(win.end, true);
    if (startMin === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['start'],
        message: 'Hora inicio fuera de rango (00:00..23:59)',
      });
    }
    if (endMin === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end'],
        message: 'Hora fin fuera de rango (00:01..24:00)',
      });
    }
    if (startMin !== null && endMin !== null && startMin >= endMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end'],
        message: 'La hora de término debe ser posterior a la hora de inicio',
      });
    }
  });

const offerScheduleSchema = z
  .object({
    timezone: z
      .string()
      .trim()
      .min(1, 'La zona horaria es obligatoria')
      .max(64)
      .refine((tz) => isValidIanaTimezone(tz), 'Zona horaria IANA inválida'),
    windows: z
      .array(scheduleWindowSchema)
      .min(1, 'Agrega al menos un tramo horario')
      .max(28, 'Máximo 28 tramos horarios'),
  })
  .strict()
  .superRefine((sched, ctx) => {
    const byDay = new Map<number, Array<[number, number]>>();
    for (const w of sched.windows) {
      const s = parseHhmmToMinutes(w.start, false);
      const e = parseHhmmToMinutes(w.end, true);
      if (s === null || e === null) continue;
      for (const d of w.days) {
        const list = byDay.get(d) ?? [];
        list.push([s, e]);
        byDay.set(d, list);
      }
    }
    for (const [day, intervals] of byDay.entries()) {
      intervals.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < intervals.length; i += 1) {
        if (intervals[i - 1][1] > intervals[i][0]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['windows'],
            message: `Existen tramos horarios solapados en el día ${day}`,
          });
          return;
        }
      }
    }
  });

const offerConditionsSchema = z
  .object({
    schedule: offerScheduleSchema.optional(),
  })
  .strict()
  .refine(
    (val) => Buffer.byteLength(JSON.stringify(val), 'utf8') <= MAX_CONDITIONS_BYTES,
    'Las condiciones exceden el tamaño máximo permitido (8 KB)',
  );

const offerTargetSchema = z
  .object({
    scope_type: z.enum(['ALL', 'CATEGORY', 'ITEM', 'VARIANT']),
    target_id: z.string().uuid().nullable().optional(),
  })
  .strict()
  .superRefine((t, ctx) => {
    if (t.scope_type === 'ALL' && t.target_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['target_id'],
        message: 'target_id debe ser nulo cuando scope_type es ALL',
      });
    }
    if (t.scope_type !== 'ALL' && !t.target_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['target_id'],
        message: `target_id es obligatorio para scope_type ${t.scope_type}`,
      });
    }
  });

const offerTargetsArraySchema = z
  .array(offerTargetSchema)
  .min(1, 'Debes definir al menos un alcance (target)')
  .max(200, 'Máximo 200 alcances por oferta')
  .superRefine((targets, ctx) => {
    const hasAll = targets.some((t) => t.scope_type === 'ALL');
    if (hasAll && targets.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'El alcance ALL no puede combinarse con objetivos específicos',
      });
    }
    const seen = new Set<string>();
    for (const t of targets) {
      const key = `${t.scope_type}:${t.target_id ?? ''}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'No puede haber alcances duplicados',
        });
        return;
      }
      seen.add(key);
    }
  });

export const createOfferSchema = z
  .object({
    offer_type: z.enum(['PROMOTION', 'COUPON']),
    code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => COUPON_CODE_REGEX.test(v), 'El código debe tener 2..64 caracteres [A-Z0-9_-]')
      .nullable()
      .optional(),
    name: z.string().trim().min(1, 'El nombre es obligatorio').max(160),
    description: z.string().trim().max(2000).nullable().optional(),
    discount_type: z.enum(['PERCENTAGE_BPS', 'FIXED_AMOUNT']),
    discount_value: z.number().int().positive('El valor de descuento debe ser > 0'),
    max_discount_amount: z.number().int().positive().nullable().optional(),
    currency: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => CURRENCY_REGEX.test(v), 'Moneda ISO 4217 inválida (3 letras)')
      .default('CLP'),
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }).nullable().optional(),
    min_subtotal_amount: z.number().int().min(0).default(0),
    max_redemptions: z.number().int().positive().nullable().optional(),
    max_redemptions_per_client: z.number().int().positive().nullable().optional(),
    conditions_version: z.literal(1).default(1),
    conditions: offerConditionsSchema.default({}),
    priority: z.number().int().min(-10000).max(10000).default(0),
    is_stackable: z.boolean().default(false),
    is_public: z.boolean().default(false),
    is_active: z.boolean().default(true),
    metadata: z.record(z.unknown()).default({}),
    targets: offerTargetsArraySchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.offer_type === 'COUPON') {
      if (!data.code) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['code'],
          message: 'El código es obligatorio para cupones',
        });
      }
      if (data.is_public) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['is_public'],
          message: 'Los cupones no pueden ser públicos (is_public debe ser false)',
        });
      }
    } else if (data.code) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['code'],
        message: 'Las promociones automáticas no deben tener código',
      });
    }

    if (data.discount_type === 'PERCENTAGE_BPS' && data.discount_value > 10000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discount_value'],
        message: 'El porcentaje no puede superar 100% (10000 bps)',
      });
    }
    if (data.discount_type === 'FIXED_AMOUNT' && data.max_discount_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['max_discount_amount'],
        message: 'max_discount_amount solo aplica a descuentos porcentuales',
      });
    }
    if (data.ends_at && new Date(data.ends_at).getTime() <= new Date(data.starts_at).getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ends_at'],
        message: 'La fecha de término debe ser posterior a la fecha de inicio',
      });
    }
  });

export const updateOfferSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    discount_type: z.enum(['PERCENTAGE_BPS', 'FIXED_AMOUNT']).optional(),
    discount_value: z.number().int().positive().optional(),
    max_discount_amount: z.number().int().positive().nullable().optional(),
    currency: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => CURRENCY_REGEX.test(v), 'Moneda ISO 4217 inválida')
      .optional(),
    starts_at: z.string().datetime({ offset: true }).optional(),
    ends_at: z.string().datetime({ offset: true }).nullable().optional(),
    min_subtotal_amount: z.number().int().min(0).optional(),
    max_redemptions: z.number().int().positive().nullable().optional(),
    max_redemptions_per_client: z.number().int().positive().nullable().optional(),
    conditions_version: z.literal(1).optional(),
    conditions: offerConditionsSchema.optional(),
    priority: z.number().int().min(-10000).max(10000).optional(),
    is_stackable: z.boolean().optional(),
    is_public: z.boolean().optional(),
    is_active: z.boolean().optional(),
    metadata: z.record(z.unknown()).optional(),
    targets: offerTargetsArraySchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.discount_type === 'PERCENTAGE_BPS' &&
      data.discount_value !== undefined &&
      data.discount_value > 10000
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discount_value'],
        message: 'El porcentaje no puede superar 100% (10000 bps)',
      });
    }
    if (data.discount_type === 'FIXED_AMOUNT' && data.max_discount_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['max_discount_amount'],
        message: 'max_discount_amount solo aplica a descuentos porcentuales',
      });
    }
    if (
      data.starts_at &&
      data.ends_at &&
      new Date(data.ends_at).getTime() <= new Date(data.starts_at).getTime()
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ends_at'],
        message: 'La fecha de término debe ser posterior a la fecha de inicio',
      });
    }
  });

const catalogSelectionLineSchema = z
  .object({
    item_id: z.string().uuid('item_id debe ser un UUID válido'),
    variant_id: z.string().uuid('variant_id debe ser un UUID válido').nullable().optional(),
    quantity: z.number().int().min(1).max(10000),
  })
  .strict();

const manualSimulationLineSchema = z
  .object({
    unit_price: z.number().int().min(0),
    quantity: z.number().int().min(1).max(10000),
    currency: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => CURRENCY_REGEX.test(v), 'Moneda ISO 4217 inválida'),
  })
  .strict();

export const evaluateOffersRequestSchema = z
  .object({
    items: z.array(catalogSelectionLineSchema).min(1).max(200).optional(),
    manual_lines: z.array(manualSimulationLineSchema).min(1).max(200).optional(),
    coupon_code: z.string().trim().max(64).nullable().optional(),
    client_id: z.string().uuid().nullable().optional(),
    at: z.string().datetime({ offset: true }).nullable().optional(),
    schedule_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasItems = Boolean(data.items && data.items.length > 0);
    const hasManual = Boolean(data.manual_lines && data.manual_lines.length > 0);
    if (hasItems === hasManual) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Envía exactamente uno de: items (catálogo) o manual_lines (simulación manual)',
      });
    }
  });

export const redeemOffersRequestSchema = z
  .object({
    items: z.array(catalogSelectionLineSchema).min(1).max(200),
    coupon_code: z.string().trim().max(64).nullable().optional(),
    client_id: z.string().uuid().nullable().optional(),
    reference_type: z.enum(['INVOICE', 'BOOKING', 'SUBSCRIPTION', 'ORDER']),
    reference_id: z.string().uuid().nullable().optional(),
    schedule_at: z.string().datetime({ offset: true }).nullable().optional(),
    expected_discount_total: z.number().int().min(0).optional(),
    expected_final_total: z.number().int().min(0).optional(),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

const OFFER_WEBHOOK_EVENTS = ['offer.created', 'offer.updated', 'offer.deleted'] as const;
const WEBHOOK_TRIGGER_MODES = ['IMMEDIATE', 'DEBOUNCED', 'MANUAL'] as const;

export const createOfferWebhookSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
    target_url: z.string().url('URL inválida'),
    events: z.array(z.enum(OFFER_WEBHOOK_EVENTS)).min(1).optional(),
    is_active: z.boolean().optional(),
    trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
    cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
  })
  .strict();

export const updateOfferWebhookSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    target_url: z.string().url('URL inválida').optional(),
    events: z.array(z.enum(OFFER_WEBHOOK_EVENTS)).min(1).optional(),
    is_active: z.boolean().optional(),
    trigger_mode: z.enum(WEBHOOK_TRIGGER_MODES).optional(),
    cooldown_seconds: z.coerce.number().int().min(30).max(3600).optional(),
  })
  .strict();

export interface OffersRoutesDeps {
  offersClient: OffersClientPort;
  catalogClient: {
    batchGetItems: (ids: string[], ctx?: RequestContext) => Promise<CatalogItem[]>;
    listVariants: (itemId: string, ctx?: RequestContext) => Promise<CatalogVariant[]>;
  };
  telemetryClient: {
    emitAuditEventAsync: typeof telemetryClient.emitAuditEventAsync;
  };
}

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

export function createOffersRoutes(
  deps: OffersRoutesDeps = { offersClient, catalogClient, telemetryClient },
): Hono {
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

  // GET /api/offers/active
  routes.get('/active', async (c) => {
    const ctx = getCtx(c);
    if (!canReadOffers(ctx.roles)) {
      return forbiddenResponse(c, 'Se requiere permiso offers:read para consultar ofertas activas.');
    }
    const offers = await deps.offersClient.listPublicActive(ctx);
    return c.json({ success: true, data: offers });
  });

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
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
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

export const offersRoutes = createOffersRoutes();
