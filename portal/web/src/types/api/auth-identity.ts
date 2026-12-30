import type { PaginationMeta } from './common';
import type { PlatformSubscription } from './billing';

export interface ImpersonatedTenant {
  id: string;
  slug: string;
  name: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  tenant_id: string | null;
  tenant_status?: 'ACTIVE' | 'SUSPENDED' | string;
  suspension_reasons?: string[];
  home_tenant_id?: string | null;
  impersonating_tenant?: ImpersonatedTenant | null;
  roles: string[];
  must_change_password?: boolean;
}

export interface TenantSelectionOption {
  slug: string;
  name: string;
}

export interface ViewAsTargetUser {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
}

export interface ViewAsSessionState {
  active: true;
  targetUser: ViewAsTargetUser;
  startedAt: string;
}

export interface RealSessionUser {
  id: string;
  email: string;
  name: string;
  roles: string[];
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  viewAs?: ViewAsSessionState | null;
  realUser?: RealSessionUser | null;
  expiresAt?: string;
}

export type ThemeMode = 'light' | 'dark' | 'system';

export interface TenantBranding {
  displayName: string;
  logoUrl: string;
  primaryColor: string;
  accentColor: string;
  themeMode: ThemeMode;
}

export interface TenantLocale {
  currency: string;
  timezone: string;
  language: 'es' | 'en' | string;
}

export interface TenantFeatures {
  crm: boolean;
  catalog: boolean;
  events: boolean;
  bookings: boolean;
  telemetry: boolean;
  blog: boolean;
  site_sections: boolean;
  gallery?: boolean;
  media?: boolean;
  billing?: boolean;
  notifications?: boolean;
  offers?: boolean;
  inventory?: boolean;
  customer_auth?: boolean;
  /** @deprecated Legacy unified flag kept optional for backwards-compatible reads only. */
  content?: boolean;
}

export type CalendarWhatsappMode = 'GENERAL' | 'PER_CALENDAR';

export interface CalendarSettings {
  whatsapp_mode: CalendarWhatsappMode;
}

export interface TenantSettings {
  branding: TenantBranding;
  locale: TenantLocale;
  features: TenantFeatures;
}

export interface TenantSettingsUpdate {
  branding?: Partial<TenantBranding>;
  locale?: Partial<TenantLocale>;
  features?: Partial<TenantFeatures>;
}

export interface TenantSettingsResponse {
  tenantId: string;
  slug: string;
  name: string;
  canEdit: boolean;
  canEditFeatures?: boolean;
  settings: TenantSettings;
}

export interface PublicBrandingResponse {
  slug: string;
  branding: TenantBranding;
}

export interface TenantUser {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string;
  roles: string[];
  is_active: boolean;
  must_change_password?: boolean;
  generated_password?: string;
  created_at: string;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  is_active: boolean;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface CreatedApiKey {
  key: ApiKeySummary;
  raw_key: string;
}

export interface ScopeDefinition {
  scope: string;
  api: string;
  feature: string;
  action: string;
  description: string;
}

export interface ScopeFeatureGroup {
  id: string;
  label: string;
  feature_flag?: string | null;
  scopes: ScopeDefinition[];
}

export interface ScopeApiGroup {
  api: string;
  label: string;
  feature_flag?: string | null;
  features: ScopeFeatureGroup[];
}

export interface ApiKeyScopeCatalog {
  groups: ScopeApiGroup[];
  scopes: ScopeDefinition[];
}

export type TelemetryEventKind = 'TRACKING' | 'AUDIT';

export interface TelemetryEvent {
  id: string;
  tenant_id: string;
  kind: TelemetryEventKind;
  event_name: string;
  source: string;
  client_id: string | null;
  actor_id: string | null;
  anonymous_id: string | null;
  session_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  request_id: string | null;
  properties: Record<string, unknown>;
  context: Record<string, unknown>;
  occurred_at: string;
  received_at: string;
}

export interface TrackEventInput {
  kind?: TelemetryEventKind;
  event_name: string;
  source?: string;
  client_id?: string | null;
  anonymous_id?: string | null;
  session_id?: string | null;
  resource_type?: string | null;
  resource_id?: string | null;
  properties?: Record<string, unknown>;
  context?: Record<string, unknown>;
  occurred_at?: string;
}

export interface TelemetryEventCount {
  event_name: string;
  count: number;
}

export interface TelemetryMetricsSummary {
  total_events: number;
  unique_clients: number;
  unique_sessions: number;
  by_event_name: TelemetryEventCount[];
}

export type PlatformTenantStatus = 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' | string;

export interface PlatformTenant {
  id: string;
  slug: string;
  name: string;
  status: PlatformTenantStatus;
  suspension_reasons?: string[];
  config: {
    branding?: Partial<TenantBranding>;
    locale?: Partial<TenantLocale>;
    features?: Partial<TenantFeatures>;
    [key: string]: unknown;
  };
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PlatformTenantsSummary {
  total: number;
  active: number;
  suspended: number;
  recent_30d: number;
}

export interface PlatformTenantsResponse {
  success: boolean;
  data: PlatformTenant[];
  pagination: PaginationMeta;
  summary: PlatformTenantsSummary;
}

export interface CreatedTenantUserResult {
  user: TenantUser;
  generated_password?: string | null;
}

export interface OnboardTenantPayload {
  name: string;
  slug: string;
  branding?: Partial<TenantBranding>;
  locale?: Partial<TenantLocale>;
  features?: Partial<TenantFeatures>;
  initialAdmin?: {
    email: string;
    fullName: string;
    password?: string;
  };
  initialApiKey?: {
    name: string;
    scopes: string[];
  };
  initialSubscription?: {
    plan_code: string;
    plan_name: string;
    status?: 'TRIALING' | 'ACTIVE';
    billing_interval?: 'WEEK' | 'MONTH' | 'QUARTER' | 'YEAR';
    interval_count?: number;
    amount: number;
    currency?: string;
    tax_rate_bps?: number;
    tax_included?: boolean;
    gateway_provider?: 'MERCADOPAGO' | 'MANUAL';
    trial_days?: number;
  };
}

export interface OnboardTenantResult {
  tenant: PlatformTenant;
  initialAdmin?: CreatedTenantUserResult;
  initialApiKey?: CreatedApiKey;
  initialSubscription?: PlatformSubscription;
  warnings?: string[];
}

export interface UpdatePlatformTenantPayload {
  name?: string;
  slug?: string;
  status?: 'ACTIVE' | 'SUSPENDED';
  branding?: Partial<TenantBranding>;
  locale?: Partial<TenantLocale>;
  features?: Partial<TenantFeatures>;
}

// ============================================================================
// Site Provisioning & Tenant Deployments (platform:admin only)
// ============================================================================

export type DeploymentMode = 'DEDICATED_WORKER' | 'SHARED_EDGE_ENGINE';
export type SiteTier = 'template' | 'semi-custom' | 'enterprise';
export type RuntimeMode = 'static-only' | 'hybrid-worker';
export type CustomDomainStatus = 'NONE' | 'PENDING_DNS' | 'ACTIVE' | 'ERROR';
export type ProvisioningStatus = 'PENDING' | 'PROVISIONING' | 'ACTIVE' | 'FAILED' | 'DEPROVISIONED';

export interface SiteManifestItem {
  id: string;
  name: string;
  description: string;
  tier: SiteTier;
  package_path: string;
  runtime: {
    mode: RuntimeMode;
    hybrid_features?: string[];
  };
  supported_modules: string[];
  themes: string[];
  default_theme: string;
  blueprint_file?: string | null;
  preview_url?: string | null;
}

export interface SiteCatalogManifest {
  schema_version: 1;
  generated_at?: string;
  sites: SiteManifestItem[];
  provisioning_config?: {
    default_domain_base: string;
    domain_suffix: string;
  };
}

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

export interface ProvisionSitePayload {
  template_id: string;
  worker_name?: string;
  subdomain?: string;
  site_theme?: string;
  custom_domain?: string | null;
  deployment_mode?: DeploymentMode;
}

export interface ProvisionSiteResponse {
  deployment: TenantDeployment;
  warnings: string[];
  skipped_modules: string[];
}

export interface SyncSitePayload {
  site_theme?: string;
  rotate_api_key?: boolean;
  reimport_blueprint?: boolean;
}

export interface UpdateCustomDomainPayload {
  custom_domain: string | null;
  custom_domain_status?: CustomDomainStatus;
}
