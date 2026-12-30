import type { OnboardTenantResult, PlatformTenant, TenantFeatures } from '../../types/api';

export type FeatureKey = keyof Omit<TenantFeatures, 'content'>;

export interface ModuleOption {
  key: FeatureKey;
  label: string;
  shortLabel: string;
  description: string;
}

export const MODULE_OPTIONS: ModuleOption[] = [
  { key: 'crm', label: 'Clientes (CRM)', shortLabel: 'CRM', description: 'Directorio de clientes y fichas' },
  { key: 'catalog', label: 'Catálogo', shortLabel: 'Catálogo', description: 'Servicios, productos y bundles' },
  { key: 'inventory', label: 'Inventario', shortLabel: 'Inventario', description: 'Stock multi-bodega, Kardex inmutable y reservas con TTL' },
  { key: 'events', label: 'Agenda', shortLabel: 'Agenda', description: 'Calendarios y disponibilidad' },
  { key: 'bookings', label: 'Reservas', shortLabel: 'Reservas', description: 'Gestión de citas y estados' },
  { key: 'billing', label: 'Cobros y Suscripciones', shortLabel: 'Cobros', description: 'Planes recurrentes, facturas y pagos' },
  { key: 'offers', label: 'Ofertas y Cupones', shortLabel: 'Ofertas', description: 'Promociones automáticas, cupones y horarios Happy Hour' },
  { key: 'notifications', label: 'Correo y Notificaciones', shortLabel: 'Correo', description: 'Proveedor de correo (Resend, Postmark, SMTP) y avisos' },
  {
    key: 'customer_auth',
    label: 'Acceso de Clientes (B2C)',
    shortLabel: 'Acceso B2C',
    description:
      'Registro, login por contraseña/OTP y OAuth social para clientes finales (desactivar oculta el acceso sin eliminar cuentas).',
  },
  { key: 'blog', label: 'Blog', shortLabel: 'Blog', description: 'Artículos, revisiones y taxonomías' },
  { key: 'site_sections', label: 'Mi Sitio Web', shortLabel: 'Sitio Web', description: 'Secciones dinámicas y variables estáticas' },
  { key: 'gallery', label: 'Galería', shortLabel: 'Galería', description: 'Álbumes fotográficos e imágenes públicas' },
  { key: 'media', label: 'Biblioteca de Medios', shortLabel: 'Medios', description: 'Imágenes y activos digitales' },
  { key: 'telemetry', label: 'Actividad y Métricas', shortLabel: 'Actividad', description: 'Auditoría y analítica' },
];

export type ExplicitTenantFeatures = Required<Omit<TenantFeatures, 'content'>>;

export interface PlanPreset {
  id: string;
  label: string;
  description: string;
  features: ExplicitTenantFeatures;
}

export const PLAN_PRESETS: PlanPreset[] = [
  {
    id: 'basic',
    label: 'Básico',
    description: 'CRM + Agenda + Reservas',
    features: {
      crm: true,
      catalog: true,
      events: true,
      bookings: true,
      billing: false,
      notifications: false,
      offers: false,
      inventory: false,
      customer_auth: false,
      blog: false,
      site_sections: false,
      gallery: false,
      media: false,
      telemetry: false,
    },
  },
  {
    id: 'cms',
    label: 'Contenido y Marca',
    description: 'CRM + Blog + Sitio Web + Medios',
    features: {
      crm: true,
      catalog: false,
      events: false,
      bookings: false,
      billing: false,
      notifications: false,
      offers: false,
      inventory: false,
      customer_auth: false,
      blog: true,
      site_sections: true,
      gallery: true,
      media: true,
      telemetry: true,
    },
  },
  {
    id: 'full',
    label: 'Completo',
    description: 'Todos los módulos activos',
    features: {
      crm: true,
      catalog: true,
      events: true,
      bookings: true,
      billing: true,
      notifications: true,
      offers: true,
      inventory: false,
      customer_auth: false,
      blog: true,
      site_sections: true,
      gallery: true,
      media: true,
      telemetry: true,
    },
  },
];

export const CURRENCY_OPTIONS = [
  { value: 'CLP', label: 'CLP — Peso chileno' },
  { value: 'USD', label: 'USD — Dólar estadounidense' },
  { value: 'ARS', label: 'ARS — Peso argentino' },
];

export const TIMEZONE_OPTIONS = [
  { value: 'America/Santiago', label: 'America/Santiago (Chile)' },
  { value: 'America/Argentina/Buenos_Aires', label: 'America/Argentina/Buenos_Aires (Argentina)' },
];

export const LANGUAGE_OPTIONS = [
  { value: 'es', label: 'Español (es)' },
];

export const API_KEY_SCOPE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'crm:write', label: 'CRM (escritura)' },
  { id: 'catalog:write', label: 'Catálogo (escritura)' },
  { id: 'events:write', label: 'Agenda (escritura)' },
  { id: 'bookings:write', label: 'Reservas (escritura)' },
  { id: 'billing:read', label: 'Cobros (lectura)' },
  { id: 'billing:write', label: 'Cobros (escritura)' },
  { id: 'billing:refund', label: 'Cobros (reembolsos)' },
  { id: 'notifications:read', label: 'Notificaciones (lectura)' },
  { id: 'notifications:send', label: 'Notificaciones (envío)' },
  { id: 'notifications:config:write', label: 'Notificaciones (configuración)' },
  { id: 'offers:read', label: 'Ofertas (lectura y simulación)' },
  { id: 'offers:redeem', label: 'Ofertas (canje y reversión)' },
  { id: 'offers:write', label: 'Ofertas (gestión)' },
  { id: 'inventory:read', label: 'Inventario (lectura)' },
  { id: 'inventory:write', label: 'Inventario (entradas, salidas y reservas)' },
  { id: 'inventory:manage', label: 'Inventario (ajustes, transferencias y bodegas)' },
  { id: 'customer_auth:read', label: 'Acceso Clientes B2C (lectura)' },
  { id: 'customer_auth:write', label: 'Acceso Clientes B2C (gestión y OTP/reset)' },
  { id: 'content:read', label: 'Contenido (lectura)' },
  { id: 'content:write', label: 'Contenido (escritura)' },
  { id: 'content:publish', label: 'Contenido (publicar)' },
  { id: 'media:write', label: 'Medios (escritura)' },
  { id: 'telemetry:read', label: 'Actividad (lectura)' },
  { id: 'telemetry:write', label: 'Actividad (escritura)' },
];

export const DEFAULT_BRAND_PRIMARY = '#059669';
export const DEFAULT_BRAND_ACCENT = '#0f172a';

export function slugifyBusinessName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function generateSecurePassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?-_';
  const all = upper + lower + digits + symbols;

  const pick = (charset: string): string => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return charset[buf[0] % charset.length];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }

  // Fisher-Yates shuffle with CSPRNG
  const rand = new Uint32Array(chars.length);
  crypto.getRandomValues(rand);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = rand[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function getTenantBranding(tenant: PlatformTenant) {
  const b = tenant.config?.branding;
  return {
    displayName: (typeof b?.displayName === 'string' && b.displayName.trim()) || tenant.name,
    logoUrl: typeof b?.logoUrl === 'string' ? b.logoUrl.trim() : '',
    primaryColor:
      typeof b?.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.primaryColor)
        ? b.primaryColor
        : DEFAULT_BRAND_PRIMARY,
    accentColor:
      typeof b?.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.accentColor)
        ? b.accentColor
        : DEFAULT_BRAND_ACCENT,
  };
}

export function getTenantLocale(tenant: PlatformTenant) {
  const l = tenant.config?.locale;
  return {
    currency: (typeof l?.currency === 'string' && l.currency.trim()) || 'CLP',
    timezone: (typeof l?.timezone === 'string' && l.timezone.trim()) || 'America/Santiago',
    language: l?.language === 'en' ? 'en' : 'es',
  };
}

export function getTenantFeatures(tenant: PlatformTenant): ExplicitTenantFeatures {
  const f = tenant.config?.features;
  const legacyContent = typeof f?.content === 'boolean' ? f.content : undefined;
  return {
    crm: f?.crm !== false,
    catalog: f?.catalog !== false,
    events: f?.events !== false,
    bookings: f?.bookings !== false,
    blog: typeof f?.blog === 'boolean' ? f.blog : (legacyContent ?? true),
    site_sections: typeof f?.site_sections === 'boolean' ? f.site_sections : (legacyContent ?? true),
    gallery: f?.gallery === true,
    media: f?.media !== false,
    telemetry: f?.telemetry !== false,
    billing: f?.billing === true,
    notifications: f?.notifications === true,
    offers: f?.offers === true,
    inventory: f?.inventory === true,
    customer_auth: f?.customer_auth === true,
  };
}

/**
 * Resolves enabled commercial modules from `tenant.config.features`,
 * matching `ikeda_core::tenant::resolve_enabled_features_from_json`.
 */
export function resolveEnabledTenantFeatures(tenant: PlatformTenant): Set<string> {
  const features = getTenantFeatures(tenant);
  const enabled = new Set<string>();
  for (const [key, value] of Object.entries(features)) {
    if (value) enabled.add(key);
  }
  return enabled;
}

/**
 * Splits a template's canonical `supported_modules` (already normalized by `portal/bff`
 * in `GET /api/platform/site-catalog`) into active vs. skipped lists for a tenant.
 */
export function resolveTemplateModuleBreakdown(
  supportedModules: readonly string[],
  enabledFeatures: ReadonlySet<string>,
): { active: string[]; skipped: string[] } {
  const active: string[] = [];
  const skipped: string[] = [];
  for (const mod of supportedModules) {
    if (enabledFeatures.has(mod)) {
      active.push(mod);
    } else {
      skipped.push(mod);
    }
  }
  return { active, skipped };
}

export function buildPortalAccessUrl(slug: string): string {
  if (typeof window === 'undefined') return `https://portal.kropy.cl/?tenant=${encodeURIComponent(slug)}`;
  return `${window.location.origin}/?tenant=${encodeURIComponent(slug)}`;
}

export function buildWelcomeSummary(
  result: OnboardTenantResult,
  suppliedPassword?: string,
): string {
  const accessUrl = buildPortalAccessUrl(result.tenant.slug);
  const lines = [
    `¡Bienvenido a ${result.tenant.name}!`,
    ``,
    `Datos de tu espacio de trabajo:`,
    `- Negocio: ${result.tenant.name}`,
    `- Identificador (slug): ${result.tenant.slug}`,
    `- ID del Tenant: ${result.tenant.id}`,
    `- URL de acceso: ${accessUrl}`,
  ];

  if (result.initialAdmin) {
    const pwd = result.initialAdmin.generated_password || suppliedPassword || '(definida manualmente)';
    lines.push(
      ``,
      `Acceso de Administrador:`,
      `- Correo: ${result.initialAdmin.user.email}`,
      `- Contraseña temporal: ${pwd}`,
      `- Nota: Al iniciar sesión por primera vez deberás cambiar tu contraseña.`,
    );
  }

  if (result.initialApiKey) {
    lines.push(
      ``,
      `API Key M2M (${result.initialApiKey.key.name}):`,
      `- Secreto (guardar en lugar seguro): ${result.initialApiKey.raw_key}`,
    );
  }

  return lines.join('\n');
}
