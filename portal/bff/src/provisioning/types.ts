import { z } from 'zod';

export type DeploymentMode = 'DEDICATED_WORKER' | 'SHARED_EDGE_ENGINE';
export type SiteTier = 'template' | 'semi-custom' | 'enterprise';
export type RuntimeMode = 'static-only' | 'hybrid-worker';
export type CustomDomainStatus = 'NONE' | 'PENDING_DNS' | 'ACTIVE' | 'ERROR';
export type ProvisioningStatus = 'PENDING' | 'PROVISIONING' | 'ACTIVE' | 'FAILED' | 'DEPROVISIONED';

export interface TenantDeployment {
  id: string;
  tenant_id: string;
  deployment_mode: DeploymentMode;
  template_id: string;
  site_tier: SiteTier;
  runtime_mode: RuntimeMode;
  worker_name: string;
  site_theme: string;
  default_domain: string;
  custom_domain: string | null;
  custom_domain_status: CustomDomainStatus;
  custom_hostname_id: string | null;
  custom_domain_verification: Record<string, unknown> | null;
  cloudflare_trigger_uuid: string | null;
  provisioned_api_key_id: string | null;
  provisioning_status: ProvisioningStatus;
  last_provisioned_at: string | null;
  last_error: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface UpsertTenantDeploymentCommand {
  deployment_mode?: DeploymentMode;
  template_id: string;
  site_tier?: SiteTier;
  runtime_mode?: RuntimeMode;
  worker_name: string;
  site_theme?: string;
  default_domain: string;
  custom_domain?: string | null;
  custom_domain_status?: CustomDomainStatus;
  custom_hostname_id?: string | null;
  custom_domain_verification?: Record<string, unknown> | null;
  cloudflare_trigger_uuid?: string | null;
  provisioned_api_key_id?: string | null;
  provisioning_status?: ProvisioningStatus;
  last_provisioned_at?: string | null;
  last_error?: string | null;
  metadata?: Record<string, unknown>;
}

export interface PatchTenantDeploymentCommand {
  deployment_mode?: DeploymentMode;
  template_id?: string;
  site_tier?: SiteTier;
  runtime_mode?: RuntimeMode;
  worker_name?: string;
  site_theme?: string;
  default_domain?: string;
  custom_domain?: string | null;
  custom_domain_status?: CustomDomainStatus;
  custom_hostname_id?: string | null;
  custom_domain_verification?: Record<string, unknown> | null;
  cloudflare_trigger_uuid?: string | null;
  provisioned_api_key_id?: string | null;
  provisioning_status?: ProvisioningStatus;
  last_provisioned_at?: string | null;
  last_error?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Platform-reserved subdomains and Worker names that tenants must never claim.
 * Mirrors `RESERVED_SUBDOMAINS` in `services/identity-api`.
 */
export const RESERVED_SUBDOMAINS = new Set<string>([
  'portal',
  'portal-qa',
  'api',
  'api-qa',
  'bff',
  'bff-qa',
  'www',
  'mail',
  'admin',
  'auth',
  'cdn',
  'media',
  'edge',
  'static',
  'assets',
  'kropy',
  'kropy-platform',
  'kropy-bff',
  'kropy-portal',
  'kropy-templates',
  'kropy-bootstrap',
  'kropy-tenants',
  'kropy-qa',
  'kropy-prod',
  'platform-bff-qa',
  'ikeda',
]);

/**
 * Platform-reserved subdomain and Worker name prefixes that tenants must never claim.
 * Mirrors `RESERVED_SUBDOMAIN_PREFIXES` in `services/identity-api`.
 */
export const RESERVED_SUBDOMAIN_PREFIXES: readonly string[] = [
  'api-',
  'bff-',
  'portal-',
  'platform-',
];

/**
 * Critical platform Workers that the deprovisioning flow must NEVER delete.
 */
export const PROTECTED_WORKER_NAMES = new Set<string>([
  'kropy-templates',
  'kropy-bootstrap',
  'kropy-tenants',
  'ikedadev-platform',
  'anami-web',
]);

const DNS_LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function isValidDnsLabel(label: string): boolean {
  return DNS_LABEL_REGEX.test(label);
}

export function isReservedSubdomain(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return (
    RESERVED_SUBDOMAINS.has(normalized) ||
    RESERVED_SUBDOMAIN_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

export function isProtectedWorkerName(workerName: string): boolean {
  return PROTECTED_WORKER_NAMES.has(workerName.trim().toLowerCase());
}

/**
 * Builds a deterministic, collision-safe single-level DNS label / Worker name from a tenant's
 * slug, UUID, and optional environment suffix (e.g. `""` in Prod, `"-qa"` in QA).
 *
 * When `<slug><suffix>` is reserved or invalid, appends the first 4 hex characters of `tenantId`
 * (and prefixes `site-` if it starts with a reserved prefix like `api-` or `platform-`), keeping
 * retries 100% idempotent.
 */
export function suggestSafeSubdomain(slug: string, tenantId: string, domainSuffix = ''): string {
  const suffix = domainSuffix.trim().toLowerCase();
  const shortId = tenantId.replace(/[^a-f0-9]/gi, '').slice(0, 4).toLowerCase() || '0000';
  const cleanBase = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  const maxBaseLen = Math.max(1, 63 - suffix.length);
  const baseWithSuffix = `${cleanBase.slice(0, maxBaseLen).replace(/-+$/g, '')}${suffix}`;

  if (
    cleanBase &&
    isValidDnsLabel(baseWithSuffix) &&
    !isReservedSubdomain(cleanBase) &&
    !isProtectedWorkerName(cleanBase) &&
    !isReservedSubdomain(baseWithSuffix) &&
    !isProtectedWorkerName(baseWithSuffix)
  ) {
    return baseWithSuffix;
  }

  // Needs deterministic disambiguation
  const startsWithReservedPrefix = RESERVED_SUBDOMAIN_PREFIXES.some((p) =>
    cleanBase.startsWith(p),
  );
  const safePrefix = !cleanBase
    ? 'site'
    : startsWithReservedPrefix
      ? `site-${cleanBase}`
      : cleanBase;
  const tail = `-${shortId}${suffix}`;
  const maxPrefixLen = Math.max(1, 63 - tail.length);
  const disambiguated = `${safePrefix.slice(0, maxPrefixLen).replace(/-+$/g, '')}${tail}`;
  return disambiguated;
}

export function validateWorkerName(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!isValidDnsLabel(normalized)) {
    throw new ProvisioningError(
      422,
      'INVALID_WORKER_NAME',
      'worker_name debe tener entre 1 y 63 caracteres alfanuméricos en minúscula o guiones.',
    );
  }
  if (isReservedSubdomain(normalized)) {
    throw new ProvisioningError(
      422,
      'RESERVED_SUBDOMAIN',
      `El nombre de Worker "${normalized}" está reservado por la plataforma.`,
    );
  }
  return normalized;
}

export function validateDomainHostname(
  raw: string,
  fieldName: string,
  rejectReservedFirstLabel: boolean,
): string {
  const normalized = raw.trim().toLowerCase();
  if (
    !normalized ||
    normalized.length > 253 ||
    normalized.includes('://') ||
    normalized.includes('/') ||
    normalized.includes(':') ||
    /\s/.test(normalized) ||
    normalized.startsWith('.') ||
    normalized.endsWith('.')
  ) {
    throw new ProvisioningError(
      422,
      'INVALID_HOSTNAME',
      `${fieldName} debe ser un nombre de dominio válido sin protocolo, puerto ni ruta.`,
    );
  }
  const labels = normalized.split('.');
  if (labels.length < 2) {
    throw new ProvisioningError(
      422,
      'INVALID_HOSTNAME',
      `${fieldName} debe ser un dominio FQDN con al menos dos segmentos.`,
    );
  }
  for (const label of labels) {
    if (!isValidDnsLabel(label)) {
      throw new ProvisioningError(
        422,
        'INVALID_HOSTNAME',
        `${fieldName} contiene un segmento DNS inválido: "${label}".`,
      );
    }
  }
  const tld = labels[labels.length - 1] ?? '';
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    throw new ProvisioningError(
      422,
      'INVALID_HOSTNAME',
      `${fieldName} tiene un TLD inválido.`,
    );
  }
  if (rejectReservedFirstLabel && isReservedSubdomain(labels[0] ?? '')) {
    throw new ProvisioningError(
      422,
      'RESERVED_SUBDOMAIN',
      `El subdominio "${labels[0]}" en ${fieldName} está reservado por la plataforma.`,
    );
  }
  return normalized;
}

/**
 * Controlled domain error for site provisioning flows.
 */
export class ProvisioningError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ProvisioningError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Redacts any known secret values from strings before logging or persisting in `last_error`.
 */
export function sanitizeSecrets(text: string, secrets: ReadonlyArray<string | undefined | null>): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.trim().length >= 6) {
      result = result.split(secret).join('[REDACTED]');
    }
  }
  // Defensive redaction for common bearer/api-key patterns
  result = result.replace(/ik_(?:live|test)_[A-Za-z0-9_-]{8,}/g, '[REDACTED_API_KEY]');
  result = result.replace(/Bearer\s+[A-Za-z0-9._-]{16,}/gi, 'Bearer [REDACTED]');
  return result;
}

// ============================================================================
// Canonical Module Normalization (Single Source of Truth at Catalog Boundary)
// ============================================================================

/**
 * Normalizes manifest module identifiers (including singular/plural, hyphenated,
 * and legacy aliases) into deduplicated canonical `TenantFeatures` keys used by
 * `ikeda-core`, `identity-api`, `siteOrchestrator`, and `portal/web`.
 *
 * Legacy `"content"` expands to `["site_sections", "blog"]`, which are then
 * evaluated independently for UI display and read-only scope derivation.
 */
export function normalizeCanonicalModules(rawModules: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const push = (canonical: string) => {
    if (!seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
    }
  };

  for (const raw of rawModules) {
    const key = raw.trim().toLowerCase().replace(/-/g, '_');
    if (!key) continue;

    if (key === 'content') {
      push('site_sections');
      push('blog');
    } else if (
      key === 'sections' ||
      key === 'section' ||
      key === 'site_sections' ||
      key === 'site_settings'
    ) {
      push('site_sections');
    } else if (key === 'articles' || key === 'article' || key === 'blog') {
      push('blog');
    } else if (key === 'galleries' || key === 'gallery') {
      push('gallery');
    } else if (key === 'booking' || key === 'bookings') {
      push('bookings');
    } else if (key === 'event' || key === 'events') {
      push('events');
    } else if (key === 'offer' || key === 'offers') {
      push('offers');
    } else if (key === 'notification' || key === 'notifications') {
      push('notifications');
    } else {
      push(key);
    }
  }

  return result;
}

// ============================================================================
// Zod Schemas — `kropy-tenants` Site Catalog Manifest (`schema_version: 1`)
// ============================================================================

const safePackagePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((val) => !val.startsWith('/') && !val.includes('..') && !val.includes('\\'), {
    message: 'package_path must be a safe relative POSIX path',
  })
  .refine((val) => !val.includes('pnpm-lock.yaml'), {
    message: 'package_path must never reference pnpm-lock.yaml',
  });

function formatDisplayNameFromSlug(slug: string): string {
  return slug
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

const themesObjectSchema = z.object({
  default: z.string().trim().min(1).max(64),
  available: z.array(z.string().trim().min(1).max(64)).min(1),
  supports_color_mode_toggle: z.boolean().optional(),
});

const rawSiteManifestItemSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'id must be lowercase alphanumeric with hyphens/underscores'),
    name: z.string().trim().min(1).max(120).optional(),
    package_name: z.string().trim().min(1).max(160).optional(),
    worker_name_default: z.string().trim().min(1).max(63).optional(),
    description: z.string().trim().max(500).optional().default(''),
    tier: z.enum(['template', 'semi-custom', 'enterprise']).default('template'),
    package_path: safePackagePathSchema.optional(),
    rel_dir: safePackagePathSchema.optional(),
    build_command: z.string().trim().min(1).max(300).optional(),
    deploy_command_template: z.string().trim().min(1).max(300).optional(),
    runtime: z
      .object({
        mode: z.enum(['static-only', 'hybrid-worker']).default('static-only'),
        hybrid_features: z.array(z.string().trim().min(1)).optional().default([]),
      })
      .default({ mode: 'static-only', hybrid_features: [] }),
    supported_modules: z.array(z.string().trim().min(1)).optional(),
    modules: z
      .object({
        supported: z.array(z.string().trim().min(1)).optional().default([]),
        required: z.array(z.string().trim().min(1)).optional(),
        optional: z.array(z.string().trim().min(1)).optional(),
      })
      .optional(),
    themes: z.union([z.array(z.string().trim().min(1).max(64)).min(1), themesObjectSchema]).optional(),
    default_theme: z.string().trim().min(1).max(64).optional(),
    blueprint_file: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((val) => !val.includes('..') && !val.startsWith('/') && !val.includes('\\'), {
        message: 'blueprint_file must be a safe relative filename',
      })
      .nullable()
      .optional(),
    preview_url: z.string().url().nullable().optional(),
  })
  .refine((item) => Boolean(item.package_path ?? item.rel_dir), {
    path: ['package_path'],
    message: 'Either package_path or rel_dir is required',
  });

export const siteManifestItemSchema = rawSiteManifestItemSchema.transform((raw) => {
  const packagePath = (raw.package_path ?? raw.rel_dir) as string;
  const resolvedName =
    raw.name ?? formatDisplayNameFromSlug(raw.worker_name_default ?? raw.id);

  let themesList: string[];
  let defaultTheme: string;
  let supportsColorModeToggle: boolean | undefined;

  if (Array.isArray(raw.themes)) {
    themesList = raw.themes;
    defaultTheme = raw.default_theme ?? raw.themes[0] ?? 'default';
  } else if (raw.themes && typeof raw.themes === 'object') {
    themesList = raw.themes.available;
    defaultTheme = raw.themes.default;
    supportsColorModeToggle = raw.themes.supports_color_mode_toggle;
  } else {
    defaultTheme = raw.default_theme ?? 'default';
    themesList = [defaultTheme];
  }

  const rawModules = raw.supported_modules
    ? raw.supported_modules
    : [
        ...(raw.modules?.supported ?? []),
        ...(raw.modules?.required ?? []),
        ...(raw.modules?.optional ?? []),
      ];
  const mergedModules = normalizeCanonicalModules(rawModules);

  return {
    id: raw.id,
    name: resolvedName,
    description: raw.description,
    tier: raw.tier,
    package_path: packagePath,
    ...(raw.package_name ? { package_name: raw.package_name } : {}),
    ...(raw.worker_name_default ? { worker_name_default: raw.worker_name_default } : {}),
    ...(raw.build_command ? { build_command: raw.build_command } : {}),
    ...(raw.deploy_command_template
      ? { deploy_command_template: raw.deploy_command_template }
      : {}),
    runtime: {
      mode: raw.runtime.mode,
      hybrid_features: normalizeCanonicalModules(raw.runtime.hybrid_features),
    },
    supported_modules: mergedModules,
    themes: themesList,
    default_theme: defaultTheme,
    ...(supportsColorModeToggle !== undefined
      ? { supports_color_mode_toggle: supportsColorModeToggle }
      : {}),
    ...(raw.blueprint_file !== undefined ? { blueprint_file: raw.blueprint_file } : {}),
    ...(raw.preview_url !== undefined ? { preview_url: raw.preview_url } : {}),
  };
});

export type SiteManifestItem = z.output<typeof siteManifestItemSchema>;

export const siteCatalogManifestSchema = z
  .object({
    schema_version: z.literal(1),
    generated_at: z.string().optional(),
    exported_at: z.string().optional(),
    sites: z.array(siteManifestItemSchema),
  })
  .transform((raw) => ({
    schema_version: raw.schema_version,
    ...(raw.generated_at ?? raw.exported_at
      ? { generated_at: raw.generated_at ?? raw.exported_at }
      : {}),
    sites: raw.sites,
  }));

export type SiteCatalogManifest = z.output<typeof siteCatalogManifestSchema>;

export const siteBlueprintSchema = z.object({
  schema_version: z.literal(1),
  template: z.string().trim().min(1).max(100).optional(),
  sections: z.array(z.record(z.unknown())).max(50),
  settings: z.record(z.unknown()).optional(),
});

export type SiteBlueprint = z.infer<typeof siteBlueprintSchema>;
