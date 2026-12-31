import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { isPlatformAdmin, isTenantAdmin } from '../auth/permissions.js';
import { forceRefreshSessionById, markTenantSessionsForRefresh } from '../auth/sessionStore.js';
import { UpstreamApiError } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { config } from '../config.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import { createIpRateLimiter } from '../middleware/rateLimit.js';
import type {
  PublicBrandingPayload,
  TenantBrandingSettings,
  TenantFeatureFlags,
  TenantLocaleSettings,
  TenantSettings,
  TenantSettingsPayload,
  ThemeMode,
} from '../types/platform.js';

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const PUBLIC_SLUG_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const SLUG_BRANDING_CACHE_TTL_MS = 120 * 1000; // 120 seconds
export const SLUG_BRANDING_CACHE_MAX_SIZE = 1_000;

const publicSlugParamSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(PUBLIC_SLUG_REGEX, 'Slug inválido');

const publicBrandingRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  maxEntries: 5_000,
});

export function resetPublicBrandingRateLimitForTest(): void {
  publicBrandingRateLimiter.reset();
}

export function isSafeLogoUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true;
  if (/^https?:\/\/.+/.test(trimmed)) return true;
  if (/^\/(?!\/)/.test(trimmed)) return true;
  return false;
}

/**
 * Strict validator for public pre-auth branding `logoUrl`:
 * accepts ONLY `https://` URLs with a valid hostname (rejects `http://`, `javascript:`, `data:`,
 * relative paths, and control/whitespace characters).
 */
export function isStrictHttpsLogoUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return false;
  if (trimmed.length > 2048 || /[\u0000-\u001F\u007F\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Extracts and strictly sanitizes ONLY the 5 allowed public branding fields.
 * Never leaks `tenant_id`, `status`, `features`, `billing`, or any other field.
 */
export function sanitizePublicBranding(raw: unknown): TenantBrandingSettings {
  const obj = isPlainObject(raw) ? raw : {};
  const rawName = typeof obj.displayName === 'string' ? obj.displayName.trim() : '';
  const rawLogo = typeof obj.logoUrl === 'string' ? obj.logoUrl.trim() : '';
  const rawPrimary = typeof obj.primaryColor === 'string' ? obj.primaryColor.trim() : '';
  const rawAccent = typeof obj.accentColor === 'string' ? obj.accentColor.trim() : '';

  return {
    displayName: rawName ? rawName.slice(0, 80) : DEFAULT_TENANT_SETTINGS.branding.displayName,
    logoUrl: isStrictHttpsLogoUrl(rawLogo) ? new URL(rawLogo).toString() : '',
    primaryColor: HEX_COLOR_REGEX.test(rawPrimary)
      ? rawPrimary
      : DEFAULT_TENANT_SETTINGS.branding.primaryColor,
    accentColor: HEX_COLOR_REGEX.test(rawAccent)
      ? rawAccent
      : DEFAULT_TENANT_SETTINGS.branding.accentColor,
    themeMode: isThemeMode(obj.themeMode)
      ? obj.themeMode
      : DEFAULT_TENANT_SETTINGS.branding.themeMode,
  };
}

function isValidTenantUuid(value: string | undefined): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value) && value !== NIL_UUID;
}

export const DEFAULT_TENANT_SETTINGS: TenantSettings = {
  branding: {
    displayName: 'Kropy',
    logoUrl: '',
    primaryColor: '#059669',
    accentColor: '#0f172a',
    themeMode: 'light',
  },
  locale: {
    currency: 'CLP',
    timezone: 'America/Santiago',
    language: 'es',
  },
  features: {
    crm: true,
    catalog: true,
    events: true,
    bookings: true,
    telemetry: true,
    blog: true,
    site_sections: true,
    gallery: false,
    media: true,
    billing: false,
    notifications: false,
    offers: false,
    inventory: false,
    customer_auth: false,
  },
};

const brandingPatchSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'El nombre visible no puede estar vacío')
    .max(80, 'El nombre visible no puede superar 80 caracteres')
    .optional(),
  logoUrl: z
    .string()
    .trim()
    .max(500, 'La URL del logo es demasiado larga')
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

const localePatchSchema = z.object({
  currency: z
    .string()
    .trim()
    .min(3, 'Moneda inválida')
    .max(5, 'Moneda inválida')
    .transform((v) => v.toUpperCase())
    .optional(),
  timezone: z.string().trim().min(1, 'Zona horaria inválida').max(64).optional(),
  language: z.enum(['es', 'en']).optional(),
});

const featuresPatchSchema = z.object({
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

const patchSettingsSchema = z
  .object({
    branding: brandingPatchSchema.optional(),
    locale: localePatchSchema.optional(),
    features: featuresPatchSchema.optional(),
  })
  .refine(
    (data) =>
      data.branding !== undefined || data.locale !== undefined || data.features !== undefined,
    {
      message: 'Debes enviar al menos una sección (branding, locale o features) para actualizar.',
    },
  );

interface CachedBrandingEntry {
  branding: TenantBrandingSettings;
  expiresAt: number;
}

// In-memory public branding cache keyed by normalized tenant slug (bounded + TTL)
const slugBrandingCache = new Map<string, CachedBrandingEntry>();

export function clearSlugBrandingCacheForTest(): void {
  slugBrandingCache.clear();
}

export function invalidateTenantBrandingCache(slug: string): void {
  const normalized = normalizeSlug(slug);
  if (normalized) {
    slugBrandingCache.delete(normalized);
  }
}

export function getSlugBrandingCacheSize(): number {
  return slugBrandingCache.size;
}

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function mergeTenantConfigWithDefaults(rawConfig: unknown): TenantSettings {
  const cfg = isPlainObject(rawConfig) ? rawConfig : {};
  const rawBranding = isPlainObject(cfg.branding) ? cfg.branding : {};
  const rawLocale = isPlainObject(cfg.locale) ? cfg.locale : {};
  const rawFeatures = isPlainObject(cfg.features) ? cfg.features : {};

  const branding: TenantBrandingSettings = {
    displayName:
      typeof rawBranding.displayName === 'string' && rawBranding.displayName.trim()
        ? rawBranding.displayName.trim()
        : DEFAULT_TENANT_SETTINGS.branding.displayName,
    logoUrl:
      typeof rawBranding.logoUrl === 'string' && isSafeLogoUrl(rawBranding.logoUrl)
        ? rawBranding.logoUrl.trim()
        : DEFAULT_TENANT_SETTINGS.branding.logoUrl,
    primaryColor:
      typeof rawBranding.primaryColor === 'string' &&
      HEX_COLOR_REGEX.test(rawBranding.primaryColor)
        ? rawBranding.primaryColor
        : DEFAULT_TENANT_SETTINGS.branding.primaryColor,
    accentColor:
      typeof rawBranding.accentColor === 'string' && HEX_COLOR_REGEX.test(rawBranding.accentColor)
        ? rawBranding.accentColor
        : DEFAULT_TENANT_SETTINGS.branding.accentColor,
    themeMode: isThemeMode(rawBranding.themeMode)
      ? rawBranding.themeMode
      : DEFAULT_TENANT_SETTINGS.branding.themeMode,
  };

  const locale: TenantLocaleSettings = {
    currency:
      typeof rawLocale.currency === 'string' && rawLocale.currency.trim()
        ? rawLocale.currency.trim().toUpperCase()
        : DEFAULT_TENANT_SETTINGS.locale.currency,
    timezone:
      typeof rawLocale.timezone === 'string' && rawLocale.timezone.trim()
        ? rawLocale.timezone.trim()
        : DEFAULT_TENANT_SETTINGS.locale.timezone,
    language:
      rawLocale.language === 'es' || rawLocale.language === 'en'
        ? rawLocale.language
        : DEFAULT_TENANT_SETTINGS.locale.language,
  };

  const legacyContent = typeof rawFeatures.content === 'boolean' ? rawFeatures.content : undefined;

  const features: TenantFeatureFlags = {
    crm:
      typeof rawFeatures.crm === 'boolean'
        ? rawFeatures.crm
        : DEFAULT_TENANT_SETTINGS.features.crm,
    catalog:
      typeof rawFeatures.catalog === 'boolean'
        ? rawFeatures.catalog
        : DEFAULT_TENANT_SETTINGS.features.catalog,
    events:
      typeof rawFeatures.events === 'boolean'
        ? rawFeatures.events
        : DEFAULT_TENANT_SETTINGS.features.events,
    bookings:
      typeof rawFeatures.bookings === 'boolean'
        ? rawFeatures.bookings
        : DEFAULT_TENANT_SETTINGS.features.bookings,
    telemetry:
      typeof rawFeatures.telemetry === 'boolean'
        ? rawFeatures.telemetry
        : DEFAULT_TENANT_SETTINGS.features.telemetry,
    blog:
      typeof rawFeatures.blog === 'boolean'
        ? rawFeatures.blog
        : (legacyContent ?? DEFAULT_TENANT_SETTINGS.features.blog),
    site_sections:
      typeof rawFeatures.site_sections === 'boolean'
        ? rawFeatures.site_sections
        : (legacyContent ?? DEFAULT_TENANT_SETTINGS.features.site_sections),
    gallery:
      typeof rawFeatures.gallery === 'boolean'
        ? rawFeatures.gallery
        : (DEFAULT_TENANT_SETTINGS.features.gallery ?? false),
    media:
      typeof rawFeatures.media === 'boolean'
        ? rawFeatures.media
        : (DEFAULT_TENANT_SETTINGS.features.media ?? true),
    billing:
      typeof rawFeatures.billing === 'boolean'
        ? rawFeatures.billing
        : (DEFAULT_TENANT_SETTINGS.features.billing ?? false),
    notifications:
      typeof rawFeatures.notifications === 'boolean'
        ? rawFeatures.notifications
        : (DEFAULT_TENANT_SETTINGS.features.notifications ?? false),
    offers:
      typeof rawFeatures.offers === 'boolean'
        ? rawFeatures.offers
        : (DEFAULT_TENANT_SETTINGS.features.offers ?? false),
    inventory:
      typeof rawFeatures.inventory === 'boolean'
        ? rawFeatures.inventory
        : (DEFAULT_TENANT_SETTINGS.features.inventory ?? false),
    customer_auth:
      typeof rawFeatures.customer_auth === 'boolean'
        ? rawFeatures.customer_auth
        : (DEFAULT_TENANT_SETTINGS.features.customer_auth ?? false),
  };

  return { branding, locale, features };
}

function hasSettingsAdminRole(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles);
}

export function cacheTenantBranding(
  slug: string,
  branding: TenantBrandingSettings,
  options?: { now?: number; ttlMs?: number; maxSize?: number },
): void {
  const normalized = normalizeSlug(slug);
  if (!normalized) return;

  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? SLUG_BRANDING_CACHE_TTL_MS;
  const maxSize = options?.maxSize ?? SLUG_BRANDING_CACHE_MAX_SIZE;

  // Refresh insertion order if updating existing key
  slugBrandingCache.delete(normalized);

  if (slugBrandingCache.size >= maxSize) {
    for (const [k, entry] of slugBrandingCache.entries()) {
      if (now >= entry.expiresAt) {
        slugBrandingCache.delete(k);
      }
    }
  }
  while (slugBrandingCache.size >= maxSize) {
    const oldestKey = slugBrandingCache.keys().next().value;
    if (oldestKey === undefined) break;
    slugBrandingCache.delete(oldestKey);
  }

  slugBrandingCache.set(normalized, {
    branding: sanitizePublicBranding(branding),
    expiresAt: now + ttlMs,
  });
}

export const settingsRoutes = new Hono();

// GET /api/settings — Authenticated tenant settings (strictly scoped to session tenantId)
settingsRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  if (!isValidTenantUuid(ctx.tenantId)) {
    return c.json(
      {
        success: false,
        code: 'MISSING_TENANT_ID',
        message: 'La sesión autenticada no contiene un tenant_id válido.',
      },
      400,
    );
  }

  const canEdit = hasSettingsAdminRole(ctx.roles);
  const canEditFeatures = isPlatformAdmin(ctx.roles);

  const tenant = await identityClient.getTenant(ctx.tenantId, { ctx });
  const settings = mergeTenantConfigWithDefaults(tenant.config);
  cacheTenantBranding(tenant.slug, settings.branding);

  const payload: TenantSettingsPayload = {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    canEdit,
    canEditFeatures,
    settings,
  };

  return c.json({ success: true, data: payload });
});

// PATCH /api/settings — Authenticated tenant settings update (requires tenant:admin or platform:admin)
settingsRoutes.patch('/', async (c) => {
  const ctx = getCtx(c);
  if (!isValidTenantUuid(ctx.tenantId)) {
    return c.json(
      {
        success: false,
        code: 'MISSING_TENANT_ID',
        message: 'La sesión autenticada no contiene un tenant_id válido.',
      },
      400,
    );
  }

  if (!hasSettingsAdminRole(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin o platform:admin para actualizar la configuración.',
      },
      403,
    );
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = patchSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Configuración de negocio inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const patch = parsed.data;
  const canEditFeatures = isPlatformAdmin(ctx.roles);

  if (!canEditFeatures && patch.features !== undefined) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Solo un administrador de plataforma puede modificar los módulos activos del negocio.',
      },
      403,
    );
  }

  // Read existing tenant config first so we deep-merge without clobbering unrelated keys
  const currentTenant = await identityClient.getTenant(ctx.tenantId, { ctx });

  const existingConfig = isPlainObject(currentTenant.config) ? currentTenant.config : {};
  const currentSettings = mergeTenantConfigWithDefaults(existingConfig);

  const mergedBranding: TenantBrandingSettings = {
    ...currentSettings.branding,
    ...(patch.branding ?? {}),
  };
  const mergedLocale: TenantLocaleSettings = {
    ...currentSettings.locale,
    ...(patch.locale ?? {}),
  };

  let configToSend: Record<string, unknown>;
  if (canEditFeatures) {
    const existingFeatures = isPlainObject(existingConfig.features)
      ? { ...existingConfig.features }
      : {};
    delete existingFeatures.content;

    const mergedFeatures: TenantFeatureFlags = {
      ...currentSettings.features,
      ...(patch.features ?? {}),
    };
    configToSend = {
      ...existingConfig,
      branding: {
        ...(isPlainObject(existingConfig.branding) ? existingConfig.branding : {}),
        ...mergedBranding,
      },
      locale: {
        ...(isPlainObject(existingConfig.locale) ? existingConfig.locale : {}),
        ...mergedLocale,
      },
      features: {
        ...existingFeatures,
        ...mergedFeatures,
      },
    };
  } else {
    // tenant:admin self-service patch: never send `features` to identity-api;
    // identity-api safely merges branding/locale while preserving DB `config.features`.
    configToSend = {
      branding: {
        ...(isPlainObject(existingConfig.branding) ? existingConfig.branding : {}),
        ...mergedBranding,
      },
      locale: {
        ...(isPlainObject(existingConfig.locale) ? existingConfig.locale : {}),
        ...mergedLocale,
      },
    };
  }

  const updatedTenant = await identityClient.patchTenant(
    ctx.tenantId,
    { config: configToSend },
    { ctx },
  );

  const finalSettings = mergeTenantConfigWithDefaults(updatedTenant.config);
  if (currentTenant.slug && currentTenant.slug !== updatedTenant.slug) {
    invalidateTenantBrandingCache(currentTenant.slug);
  }
  cacheTenantBranding(updatedTenant.slug, finalSettings.branding);

  // Mark all active sessions of this tenant for immediate token refresh when platform:admin
  // updates commercial `features`, and proactively refresh the caller's own session cookie.
  if (canEditFeatures && patch.features !== undefined) {
    await markTenantSessionsForRefresh(ctx.tenantId);
    if (ctx.authMethod === 'session') {
      const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
      await forceRefreshSessionById(sessionId);
    }
  }

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'settings.updated',
      resource_type: 'tenant',
      resource_id: updatedTenant.id,
      properties: {
        slug: updatedTenant.slug,
        updated_sections: Object.entries(patch)
          .filter(([, value]) => value !== undefined)
          .map(([key]) => key),
        branding: finalSettings.branding,
        locale: finalSettings.locale,
        features: finalSettings.features,
      },
    },
    ctx,
  );

  const payload: TenantSettingsPayload = {
    tenantId: updatedTenant.id,
    slug: updatedTenant.slug,
    name: updatedTenant.name,
    canEdit: true,
    canEditFeatures,
    settings: finalSettings,
  };

  return c.json({ success: true, data: payload });
});

export const publicBrandingRoutes = new Hono();

const PUBLIC_BRANDING_NOT_FOUND = {
  success: false,
  code: 'NOT_FOUND',
  message: 'Organización no encontrada.',
} as const;

// GET /api/branding/:slug — PUBLIC route (no authentication required) for white-label login branding
// Protected by per-IP rate limiting, strict slug Zod validation, bounded 120s TTL cache,
// and anti-enumeration generic 404 responses.
publicBrandingRoutes.get('/:slug', publicBrandingRateLimiter.middleware, async (c) => {
  const parsedSlug = publicSlugParamSchema.safeParse(c.req.param('slug'));
  if (!parsedSlug.success) {
    return c.json(PUBLIC_BRANDING_NOT_FOUND, 404);
  }

  const slug = parsedSlug.data;
  const entry = slugBrandingCache.get(slug);
  if (entry) {
    if (Date.now() < entry.expiresAt) {
      const payload: PublicBrandingPayload = {
        slug,
        branding: { ...entry.branding },
      };
      return c.json({ success: true, data: payload });
    }
    slugBrandingCache.delete(slug);
  }

  try {
    const upstream = await identityClient.getPublicTenantBranding(slug);
    const sanitized = sanitizePublicBranding(upstream);
    cacheTenantBranding(slug, sanitized);

    const payload: PublicBrandingPayload = {
      slug,
      branding: sanitized,
    };
    return c.json({ success: true, data: payload });
  } catch (err) {
    if (err instanceof UpstreamApiError && err.status === 404) {
      return c.json(PUBLIC_BRANDING_NOT_FOUND, 404);
    }
    return c.json(
      {
        success: false,
        code: 'SERVICE_UNAVAILABLE',
        message: 'No se pudo obtener el branding en este momento.',
      },
      503,
    );
  }
});
