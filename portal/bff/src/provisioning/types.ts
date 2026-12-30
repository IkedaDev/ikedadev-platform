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
  'kropy-templates',
  'edge',
  'static',
  'assets',
]);

const DNS_LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function isValidDnsLabel(label: string): boolean {
  return DNS_LABEL_REGEX.test(label);
}

export function isReservedSubdomain(label: string): boolean {
  return RESERVED_SUBDOMAINS.has(label.trim().toLowerCase());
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

export const siteManifestItemSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'id must be lowercase alphanumeric with hyphens/underscores'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional().default(''),
  tier: z.enum(['template', 'semi-custom', 'enterprise']).default('template'),
  package_path: safePackagePathSchema,
  build_command: z.string().trim().min(1).max(300).optional(),
  deploy_command_template: z.string().trim().min(1).max(300).optional(),
  runtime: z
    .object({
      mode: z.enum(['static-only', 'hybrid-worker']).default('static-only'),
      hybrid_features: z.array(z.string().trim().min(1)).optional().default([]),
    })
    .default({ mode: 'static-only', hybrid_features: [] }),
  supported_modules: z.array(z.string().trim().min(1)).optional().default([]),
  themes: z.array(z.string().trim().min(1).max(64)).min(1).optional().default(['default']),
  default_theme: z.string().trim().min(1).max(64).optional().default('default'),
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
});

export type SiteManifestItem = z.infer<typeof siteManifestItemSchema>;

export const siteCatalogManifestSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().optional(),
  sites: z.array(siteManifestItemSchema),
});

export type SiteCatalogManifest = z.infer<typeof siteCatalogManifestSchema>;

export const siteBlueprintSchema = z.object({
  schema_version: z.literal(1),
  template: z.string().trim().min(1).max(100).optional(),
  sections: z.array(z.record(z.unknown())).max(50),
  settings: z.record(z.unknown()).optional(),
});

export type SiteBlueprint = z.infer<typeof siteBlueprintSchema>;
