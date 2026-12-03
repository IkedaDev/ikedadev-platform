import type { OnboardTenantResult, PlatformTenant, TenantFeatures } from '../../types/api';

export type FeatureKey = keyof TenantFeatures;

export interface ModuleOption {
  key: FeatureKey;
  label: string;
  shortLabel: string;
  description: string;
}

export const MODULE_OPTIONS: ModuleOption[] = [
  { key: 'crm', label: 'Clientes (CRM)', shortLabel: 'CRM', description: 'Directorio de clientes y fichas' },
  { key: 'catalog', label: 'Catálogo', shortLabel: 'Catálogo', description: 'Servicios, productos y bundles' },
  { key: 'events', label: 'Agenda', shortLabel: 'Agenda', description: 'Calendarios y disponibilidad' },
  { key: 'bookings', label: 'Reservas', shortLabel: 'Reservas', description: 'Gestión de citas y estados' },
  { key: 'content', label: 'Contenido / Blog', shortLabel: 'CMS', description: 'Artículos, taxonomías y webhooks' },
  { key: 'media', label: 'Biblioteca de Medios', shortLabel: 'Medios', description: 'Imágenes y activos digitales' },
  { key: 'telemetry', label: 'Actividad y Métricas', shortLabel: 'Actividad', description: 'Auditoría y analítica' },
];

export interface PlanPreset {
  id: string;
  label: string;
  description: string;
  features: Required<TenantFeatures>;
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
      content: false,
      media: false,
      telemetry: false,
    },
  },
  {
    id: 'cms',
    label: 'Contenido y Marca',
    description: 'CRM + CMS + Medios',
    features: {
      crm: true,
      catalog: false,
      events: false,
      bookings: false,
      content: true,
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
      content: true,
      media: true,
      telemetry: true,
    },
  },
];

export const CURRENCY_OPTIONS = [
  { value: 'CLP', label: 'CLP — Peso chileno' },
  { value: 'USD', label: 'USD — Dólar estadounidense' },
  { value: 'EUR', label: 'EUR — Euro' },
  { value: 'MXN', label: 'MXN — Peso mexicano' },
  { value: 'ARS', label: 'ARS — Peso argentino' },
  { value: 'COP', label: 'COP — Peso colombiano' },
  { value: 'PEN', label: 'PEN — Sol peruano' },
];

export const TIMEZONE_OPTIONS = [
  { value: 'America/Santiago', label: 'America/Santiago (Chile)' },
  { value: 'America/Argentina/Buenos_Aires', label: 'America/Buenos_Aires (Argentina)' },
  { value: 'America/Bogota', label: 'America/Bogota (Colombia)' },
  { value: 'America/Lima', label: 'America/Lima (Perú)' },
  { value: 'America/Mexico_City', label: 'America/Mexico_City (México)' },
  { value: 'Europe/Madrid', label: 'Europe/Madrid (España)' },
  { value: 'UTC', label: 'UTC' },
];

export const LANGUAGE_OPTIONS = [
  { value: 'es', label: 'Español (es)' },
  { value: 'en', label: 'English (en)' },
];

export const API_KEY_SCOPE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'crm:write', label: 'CRM (escritura)' },
  { id: 'catalog:write', label: 'Catálogo (escritura)' },
  { id: 'events:write', label: 'Agenda (escritura)' },
  { id: 'bookings:write', label: 'Reservas (escritura)' },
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

export function getTenantFeatures(tenant: PlatformTenant): Required<TenantFeatures> {
  const f = tenant.config?.features;
  return {
    crm: f?.crm !== false,
    catalog: f?.catalog !== false,
    events: f?.events !== false,
    bookings: f?.bookings !== false,
    content: f?.content !== false,
    media: f?.media !== false,
    telemetry: f?.telemetry !== false,
  };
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
