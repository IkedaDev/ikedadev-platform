import { z } from 'zod';
import { UpstreamApiError } from '../../clients/http.js';
import { DEFAULT_TENANT_SETTINGS, isSafeLogoUrl } from '../settings.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const brandingSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (v) => isSafeLogoUrl(v),
      'logoUrl debe estar vacío o ser una URL válida (http/https o ruta relativa)',
    )
    .optional(),
  primaryColor: z
    .string()
    .regex(HEX_COLOR_REGEX, 'primaryColor debe tener formato hexadecimal #RRGGBB')
    .optional(),
  accentColor: z
    .string()
    .regex(HEX_COLOR_REGEX, 'accentColor debe tener formato hexadecimal #RRGGBB')
    .optional(),
  themeMode: z.enum(['light', 'dark', 'system']).optional(),
});

export const localeSchema = z.object({
  currency: z
    .string()
    .trim()
    .min(3)
    .max(5)
    .transform((v) => v.toUpperCase())
    .optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  language: z.enum(['es', 'en']).optional(),
});

export const featuresSchema = z.object({
  crm: z.boolean().optional(),
  catalog: z.boolean().optional(),
  events: z.boolean().optional(),
  bookings: z.boolean().optional(),
  telemetry: z.boolean().optional(),
  blog: z.boolean().optional(),
  site_sections: z.boolean().optional(),
  gallery: z.boolean().optional(),
  media: z.boolean().optional(),
  billing: z.boolean().optional(),
  notifications: z.boolean().optional(),
  offers: z.boolean().optional(),
  inventory: z.boolean().optional(),
  customer_auth: z.boolean().optional(),
});

export const createTenantSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del negocio es obligatorio').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'El slug debe tener al menos 2 caracteres')
    .max(64, 'El slug no puede superar 64 caracteres')
    .regex(SLUG_REGEX, 'El slug solo puede contener minúsculas, números y guiones'),
  branding: brandingSchema.optional(),
  locale: localeSchema.optional(),
  features: featuresSchema.optional(),
});

const PLATFORM_BILLING_INTERVALS = ['DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
const PLATFORM_GATEWAY_PROVIDERS = [
  'MERCADOPAGO',
  'TRANSBANK',
  'KHIPU',
  'PAYPAL',
  'STRIPE',
  'MANUAL',
] as const;

export const onboardTenantSchema = createTenantSchema.extend({
  initialAdmin: z
    .object({
      email: z.string().trim().email('Email del administrador inválido'),
      fullName: z.string().trim().min(1, 'El nombre del administrador es obligatorio').max(120),
      password: z
        .string()
        .min(8, 'La contraseña debe tener al menos 8 caracteres')
        .max(128)
        .optional(),
    })
    .optional(),
  initialApiKey: z
    .object({
      name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio').max(100),
      scopes: z.array(z.string().trim().min(1)).default([]),
    })
    .optional(),
  initialSubscription: z
    .object({
      plan_code: z.string().trim().min(2, 'El código de plan es obligatorio').max(64),
      plan_name: z.string().trim().min(2, 'El nombre del plan es obligatorio').max(120),
      status: z.enum(['TRIALING', 'ACTIVE']).optional().default('TRIALING'),
      billing_interval: z.enum(PLATFORM_BILLING_INTERVALS).optional().default('MONTH'),
      interval_count: z.coerce.number().int().min(1).max(24).optional().default(1),
      amount: z.coerce.number().int().min(0, 'El monto debe ser >= 0'),
      currency: z
        .string()
        .trim()
        .length(3, 'Moneda ISO 4217 de 3 letras')
        .transform((v) => v.toUpperCase())
        .optional()
        .default('CLP'),
      tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional().default(0),
      tax_included: z.boolean().optional().default(true),
      gateway_provider: z.enum(PLATFORM_GATEWAY_PROVIDERS).optional().default('MERCADOPAGO'),
      trial_days: z.coerce.number().int().min(1).max(90).optional(),
    })
    .optional(),
});

export const updateTenantSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre no puede estar vacío').max(120).optional(),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2, 'El slug debe tener al menos 2 caracteres')
      .max(64, 'El slug no puede superar 64 caracteres')
      .regex(SLUG_REGEX, 'El slug solo puede contener minúsculas, números y guiones')
      .optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    suspension_reasons: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
    add_suspension_reason: z.string().trim().min(1).max(32).optional(),
    remove_suspension_reason: z.string().trim().min(1).max(32).optional(),
    branding: brandingSchema.optional(),
    locale: localeSchema.optional(),
    features: featuresSchema.optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.slug !== undefined ||
      d.status !== undefined ||
      d.suspension_reasons !== undefined ||
      d.add_suspension_reason !== undefined ||
      d.remove_suspension_reason !== undefined ||
      d.branding !== undefined ||
      d.locale !== undefined ||
      d.features !== undefined,
    { message: 'Debes enviar al menos un campo para actualizar el negocio.' },
  );

export const createTenantUserSchema = z.object({
  email: z.string().trim().email('Email inválido'),
  full_name: z.string().trim().min(1, 'El nombre completo es obligatorio').max(120),
  initial_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  temporary_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  roles: z.array(z.string().trim().min(1)).optional().default(['tenant:member']),
  must_change_password: z.boolean().optional(),
});

export const createTenantApiKeySchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio').max(100),
  scopes: z.array(z.string().trim().min(1)).optional().default([]),
  expires_at: z.string().datetime().optional().nullable(),
});

const TENANT_WEBHOOK_EVENTS = ['tenant.features.updated', 'tenant.status.updated'] as const;
const TENANT_WEBHOOK_TRIGGER_MODES = ['DEBOUNCED', 'MANUAL'] as const;

export const createTenantWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL de destino inválida'),
  events: z
    .array(z.enum(TENANT_WEBHOOK_EVENTS))
    .min(1, 'Selecciona al menos un evento')
    .default(['tenant.features.updated']),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(TENANT_WEBHOOK_TRIGGER_MODES).optional().default('DEBOUNCED'),
  cooldown_seconds: z.coerce
    .number()
    .int()
    .min(70, 'El cooldown mínimo es de 70 segundos para superar la caché de API Keys')
    .max(3600)
    .optional()
    .default(90),
});

export const updateTenantWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL de destino inválida').optional(),
  events: z.array(z.enum(TENANT_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(TENANT_WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce
    .number()
    .int()
    .min(70, 'El cooldown mínimo es de 70 segundos para superar la caché de API Keys')
    .max(3600)
    .optional(),
});

const PLATFORM_SUB_STATUSES = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELED'] as const;

const PLATFORM_BILLING_WEBHOOK_EVENTS = [
  'platform.subscription.expiring_soon',
  'platform.subscription.past_due',
  'platform.subscription.suspended',
  'platform.subscription.canceled',
  'platform.subscription.reactivated',
] as const;

export const createPlatformSubscriptionSchema = z.object({
  plan_code: z.string().trim().min(1, 'plan_code es obligatorio').max(64),
  plan_name: z.string().trim().min(1, 'plan_name es obligatorio').max(150),
  status: z.enum(PLATFORM_SUB_STATUSES).optional().default('ACTIVE'),
  billing_interval: z.enum(PLATFORM_BILLING_INTERVALS).optional().default('MONTH'),
  interval_count: z.coerce.number().int().min(1).max(365).optional().default(1),
  amount: z.coerce.number().int().min(0),
  currency: z
    .string()
    .trim()
    .length(3, 'Moneda ISO 4217 de 3 letras')
    .transform((v) => v.toUpperCase())
    .optional()
    .default('CLP'),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional().default(0),
  tax_included: z.boolean().optional().default(true),
  gateway_provider: z.enum(PLATFORM_GATEWAY_PROVIDERS).optional().default('MANUAL'),
  external_subscription_id: z.string().trim().max(255).optional().nullable(),
  current_period_start: z.string().datetime().optional(),
  current_period_end: z.string().datetime().optional(),
  grace_period_ends_at: z.string().datetime().optional().nullable(),
  entitlements_snapshot: z.record(z.string(), z.unknown()).optional().default({}),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

export const updatePlatformSubscriptionSchema = z.object({
  plan_code: z.string().trim().min(1).max(64).optional(),
  plan_name: z.string().trim().min(1).max(150).optional(),
  status: z.enum(PLATFORM_SUB_STATUSES).optional(),
  amount: z.coerce.number().int().min(0).optional(),
  currency: z
    .string()
    .trim()
    .length(3)
    .transform((v) => v.toUpperCase())
    .optional(),
  tax_rate_bps: z.coerce.number().int().min(0).max(10000).optional(),
  tax_included: z.boolean().optional(),
  external_subscription_id: z.string().trim().max(255).optional().nullable(),
  current_period_start: z.string().datetime().optional(),
  current_period_end: z.string().datetime().optional(),
  grace_period_ends_at: z.string().datetime().optional().nullable(),
  entitlements_snapshot: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const checkoutPlatformSubscriptionSchema = z.object({
  provider: z.enum(PLATFORM_GATEWAY_PROVIDERS).optional(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']).optional(),
  payer_email: z.string().trim().email('Correo del pagador inválido').optional().or(z.literal('')),
  notification_url: z.string().url('notification_url inválida').optional(),
  success_url: z.string().url('success_url inválida').optional(),
  failure_url: z.string().url('failure_url inválida').optional(),
  pending_url: z.string().url('pending_url inválida').optional(),
  payment_method_type: z.string().trim().max(64).optional(),
  discount_amount_snapshot: z.coerce.number().int().min(0).optional().default(0),
  applied_offer_id: z
    .string()
    .uuid('applied_offer_id debe ser un UUID válido')
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional(),
});

const ONLINE_PLATFORM_GATEWAY_PROVIDERS = [
  'MERCADOPAGO',
  'TRANSBANK',
  'KHIPU',
  'PAYPAL',
  'STRIPE',
] as const;

export const setupPlatformRecurringSchema = z.object({
  provider: z.enum(ONLINE_PLATFORM_GATEWAY_PROVIDERS).optional(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']).optional(),
  payer_email: z.string().trim().email('Correo del pagador inválido').optional().or(z.literal('')),
  back_url: z.string().url('back_url inválida').optional(),
});

export const createPlatformBillingWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL de destino inválida'),
  signing_secret: z.string().trim().max(255).optional(),
  events: z
    .array(z.enum(PLATFORM_BILLING_WEBHOOK_EVENTS))
    .min(1, 'Selecciona al menos un evento')
    .default([
      'platform.subscription.past_due',
      'platform.subscription.suspended',
      'platform.subscription.reactivated',
    ]),
  is_active: z.boolean().optional().default(true),
});

export const updatePlatformBillingWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL de destino inválida').optional(),
  signing_secret: z.string().trim().max(255).optional(),
  events: z.array(z.enum(PLATFORM_BILLING_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
});

export function buildInitialTenantConfig(input: {
  name: string;
  branding?: z.infer<typeof brandingSchema>;
  locale?: z.infer<typeof localeSchema>;
  features?: z.infer<typeof featuresSchema>;
}): Record<string, unknown> {
  return {
    branding: {
      ...DEFAULT_TENANT_SETTINGS.branding,
      displayName: input.branding?.displayName?.trim() || input.name.trim(),
      ...(input.branding ?? {}),
    },
    locale: {
      ...DEFAULT_TENANT_SETTINGS.locale,
      ...(input.locale ?? {}),
    },
    features: {
      ...DEFAULT_TENANT_SETTINGS.features,
      ...(input.features ?? {}),
    },
  };
}

export function formatStepError(err: unknown): string {
  if (err instanceof UpstreamApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Error inesperado al ejecutar el paso';
}

export function mapPlatformStatusToNotificationEvent(status: string): string | null {
  switch (status) {
    case 'PAST_DUE':
      return 'platform.subscription.past_due';
    case 'SUSPENDED':
      return 'platform.subscription.suspended';
    case 'CANCELED':
      return 'platform.subscription.canceled';
    case 'ACTIVE':
      return 'platform.subscription.reactivated';
    default:
      return null;
  }
}
