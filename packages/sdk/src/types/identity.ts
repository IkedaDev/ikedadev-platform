import type { RequestOptions } from './core.js';

export type TenantStatus = 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' | (string & {});

export type ThemeMode = 'light' | 'dark' | 'system';

/**
 * White-label branding configuration stored inside `Tenant.config.branding`.
 */
export interface TenantBrandingConfig {
  displayName?: string;
  logoUrl?: string;
  primaryColor?: string;
  accentColor?: string;
  themeMode?: ThemeMode;
  [key: string]: unknown;
}

/**
 * Locale configuration stored inside `Tenant.config.locale`.
 */
export interface TenantLocaleConfig {
  currency?: string;
  timezone?: string;
  language?: string;
  [key: string]: unknown;
}

/**
 * Module feature flags stored inside `Tenant.config.features`.
 */
export interface TenantFeaturesConfig {
  crm?: boolean;
  catalog?: boolean;
  events?: boolean;
  bookings?: boolean;
  telemetry?: boolean;
  blog?: boolean;
  site_sections?: boolean;
  gallery?: boolean;
  media?: boolean;
  billing?: boolean;
  notifications?: boolean;
  offers?: boolean;
  inventory?: boolean;
  customer_auth?: boolean;
  /** @deprecated Legacy unified flag kept optional for backwards compatibility. */
  content?: boolean;
  [key: string]: unknown;
}

/**
 * Flexible JSONB configuration object on `Tenant.config`.
 */
export interface TenantConfig {
  branding?: TenantBrandingConfig;
  locale?: TenantLocaleConfig;
  features?: TenantFeaturesConfig;
  [key: string]: unknown;
}

/**
 * Platform tenant entity (`services/identity-api/src/domain/models/tenant.rs`).
 */
export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  suspension_reasons?: string[];
  config: TenantConfig;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Sanitized availability status returned by `GET /v1/tenants/me/status`.
 */
export interface TenantSiteStatus {
  status: TenantStatus;
  reasons: string[];
  primary_reason: string | null;
}

/**
 * Sanitized public branding subset returned by `GET /v1/tenants/by-slug/{slug}/branding`.
 *
 * Strictly omits internal tenant metadata (`tenant_id`, `status`, `features`, `billing`).
 */
export interface PublicTenantBranding {
  displayName: string;
  logoUrl: string;
  primaryColor: string;
  accentColor: string;
  themeMode: ThemeMode;
}

/**
 * Projected branding & locale view derived from `GET /v1/tenants/{id}`.
 */
export interface TenantBranding {
  tenantId: string;
  slug: string;
  name: string;
  branding: TenantBrandingConfig;
  locale: TenantLocaleConfig;
}

/**
 * High-level site availability status for Astro SSG / SSR suspension checks.
 *
 * - `'ACTIVE'`: Authenticated tenant is active and serving normally.
 * - `'SUSPENDED'`: Tenant is suspended or API key was rejected with `401 Unauthorized`.
 * - `'ERROR'`: Transient network, timeout, `5xx`, or unexpected non-`401` error (never treated as suspended).
 */
export type SiteStatusState = 'ACTIVE' | 'SUSPENDED' | 'ERROR';

export interface SiteStatusProbeConfig {
  /** Domain service to probe when `tenantId` is omitted (default: `'content'`). */
  service?: 'content' | 'catalog';
  /** Relative authenticated endpoint path (default: `'/v1/sections'` or `'/v1/categories'`). */
  path?: string;
}

export interface GetSiteStatusOptions {
  /**
   * Optional tenant UUID. When provided, probes `GET /v1/tenants/{tenantId}` on `identity-api`
   * (recommended: works regardless of commercial modules and returns `tenant` metadata).
   */
  tenantId?: string;
  /**
   * Lightweight domain probe used when `tenantId` is omitted.
   * Defaults to `{ service: 'content', path: '/v1/sections' }` with `?limit=1`.
   */
  probe?: SiteStatusProbeConfig;
  /** Per-request options (`timeoutMs`, `signal`, `requestId`, etc.). */
  requestOptions?: RequestOptions;
}

export interface SiteStatusResult {
  suspended: boolean;
  status: SiteStatusState;
  httpStatus?: number;
  code?: string;
  message?: string;
  /** Primary suspension reason code (e.g. `'BILLING'`, `'ADMIN'`, `'MAINTENANCE'`, `'ABUSE'`, or `'UNKNOWN'` on `401`/legacy fallback). */
  reason?: string;
  /** All active independent suspension reason codes (always `[]` when `ACTIVE`). */
  reasons?: string[];
  /** Populated only when falling back to legacy `GET /v1/tenants/{id}` on older backends. */
  tenant?: Tenant;
}
