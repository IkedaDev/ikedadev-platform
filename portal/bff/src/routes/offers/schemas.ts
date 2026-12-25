import { z } from 'zod';
import type { RequestContext } from '../../clients/http.js';
import type { OffersClientPort } from '../../clients/offersClient.js';
import type { telemetryClient } from '../../clients/telemetryClient.js';
import type { CatalogItem, CatalogVariant } from '../../types/platform.js';

const HHMM_REGEX = /^\d{2}:\d{2}$/;
const COUPON_CODE_REGEX = /^[A-Z0-9_-]{2,64}$/;
const CURRENCY_REGEX = /^[A-Z]{3}$/;
const MAX_CONDITIONS_BYTES = 8 * 1024;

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
