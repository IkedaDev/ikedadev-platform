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
  media?: boolean;
  billing?: boolean;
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
  config: TenantConfig;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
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
