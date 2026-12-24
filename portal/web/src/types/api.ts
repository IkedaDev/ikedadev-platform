export interface PaginationMeta {
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
  has_next_page: boolean;
  has_prev_page: boolean;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  pagination: PaginationMeta;
  timestamp?: string;
}

export interface Criteria {
  filter?:
    | { and: Array<{ field: string; operator: string; value?: unknown } | Record<string, unknown>> }
    | { or: Array<{ field: string; operator: string; value?: unknown } | Record<string, unknown>> };
  orderBy?: Array<{ field: string; direction: 'asc' | 'desc' }>;
  pagination?: { page?: number; limit?: number };
}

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

export type DuplicateMode = 'SKIP' | 'UPSERT';

export interface BulkRowError {
  row: number;
  field?: string;
  message: string;
}

export interface BulkImportResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: BulkRowError[];
}

export interface BulkClientInput {
  row_number?: number;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  tax_id?: string | null;
  address?: string | null;
  notes?: string | null;
  is_active?: boolean;
  tags?: string[];
  custom_fields?: Record<string, unknown>;
}

export interface BulkCatalogItemInput {
  row_number?: number;
  item_type: string;
  name: string;
  sku?: string | null;
  category_id?: string | null;
  category_name?: string | null;
  description?: string | null;
  image_url?: string | null;
  base_price: number;
  currency?: string;
  tax_rate_bps?: number;
  tax_included?: boolean;
  duration_minutes?: number | null;
  buffer_minutes?: number | null;
  unit_of_measure?: string | null;
  track_inventory?: boolean;
  is_active?: boolean;
}

export interface ExportResponse<T> {
  success: boolean;
  data: T[];
  total_available: number;
  truncated: boolean;
  max_rows: number;
}

export interface BffHealth {
  status: 'healthy' | 'degraded';
  service: string;
  timestamp: string;
  upstreams: {
    events: { ok: boolean; status: number };
    crm: { ok: boolean; status: number };
    identity: { ok: boolean; status: number };
    catalog: { ok: boolean; status: number };
    bookings?: { ok: boolean; status: number };
    telemetry?: { ok: boolean; status: number };
    content?: { ok: boolean; status: number };
    media?: { ok: boolean; status: number };
    billing?: { ok: boolean; status: number };
    notifications?: { ok: boolean; status: number };
    offers?: { ok: boolean; status: number };
  };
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

export type CustomFieldType = 'text' | 'number' | 'date' | 'boolean' | 'select';

export type TagTone = 'blue' | 'green' | 'amber' | 'red' | 'gray';

export interface ClientTag {
  id: string;
  tenant_id: string;
  name: string;
  tone: TagTone;
  created_at: string;
  updated_at: string;
}

export interface ClientCustomField {
  id: string;
  tenant_id: string;
  key: string;
  label: string;
  field_type: CustomFieldType;
  options: string[];
  placeholder: string | null;
  is_required: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ClientBookingCompactItem {
  id: string;
  booking_code: string;
  calendar_id: string | null;
  calendar_name: string | null;
  starts_at: string;
  ends_at: string;
  status: BookingStatus;
  total_price: number;
  currency: string;
  items: Array<{ name_snapshot: string; quantity: number }>;
}

export interface ClientBookingsHistory {
  summary: {
    total: number;
    completed: number;
    no_show: number;
    cancelled: number;
    upcoming: number;
  };
  upcoming: ClientBookingCompactItem[];
  recent: ClientBookingCompactItem[];
}

export interface Client {
  id: string;
  tenant_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  tax_id: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
  tags?: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  parent_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  is_active: boolean;
}

export type CatalogItemType = 'SERVICE' | 'PRODUCT' | 'BUNDLE';

export interface CatalogOptionAxis {
  key: string;
  label: string;
  values: string[];
}

export interface CatalogVariant {
  id: string;
  tenant_id?: string;
  item_id: string;
  name: string;
  sku: string | null;
  price_override: number | null;
  duration_override: number | null;
  attributes: Record<string, string>;
  image_url: string | null;
  display_order: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
}

export interface CatalogVariantMutationPayload {
  name?: string;
  sku?: string | null;
  price_override?: number | null;
  duration_override?: number | null;
  attributes?: Record<string, string>;
  image_url?: string | null;
  display_order?: number;
  is_active?: boolean;
}

export interface CatalogItem {
  id: string;
  category_id: string | null;
  sku: string | null;
  name: string;
  description: string | null;
  image_url: string | null;
  gallery_urls: string[];
  base_price: number;
  currency: string;
  tax_rate_bps: number;
  tax_included: boolean;
  item_type: CatalogItemType;
  duration_minutes?: number;
  buffer_minutes?: number;
  unit_of_measure?: string | null;
  track_inventory?: boolean;
  items?: Array<{ item_id: string; quantity: number }>;
  is_active: boolean;
  metadata: Record<string, unknown>;
  option_schema?: CatalogOptionAxis[];
  variants?: CatalogVariant[];
  created_at: string;
}

export interface CatalogItemMutationPayload {
  category_id?: string | null;
  sku?: string | null;
  name?: string;
  description?: string | null;
  image_url?: string | null;
  gallery_urls?: string[];
  base_price?: number;
  currency?: string;
  tax_rate_bps?: number;
  tax_included?: boolean;
  item_type?: CatalogItemType;
  duration_minutes?: number;
  buffer_minutes?: number;
  unit_of_measure?: string | null;
  track_inventory?: boolean;
  items?: Array<{ item_id: string; quantity: number }>;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
  option_schema?: CatalogOptionAxis[];
}

export type WorkingDayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface WorkingHoursInterval {
  start: string;
  end: string;
}

export type WorkingHoursMap = Partial<Record<WorkingDayKey, WorkingHoursInterval[]>>;

export interface Calendar {
  id: string;
  name: string;
  timezone: string;
  allow_overlaps: boolean;
  is_public: boolean;
  owner_user_id: string | null;
  is_web_default: boolean;
  public_label: string | null;
  contact_phone: string | null;
  display_order: number;
  working_hours: WorkingHoursMap | Record<string, unknown> | null;
  created_at: string;
}

export interface TimeRange {
  starts_at: string;
  ends_at: string;
}

export type CalendarEventStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

export interface CalendarEventInstance {
  event_id: string;
  calendar_id: string;
  title: string;
  time_range: TimeRange;
  status: CalendarEventStatus;
  is_recurring: boolean;
  is_exception: boolean;
}

export interface CalendarEventRecord {
  id: string;
  calendar_id: string;
  title: string;
  description: string | null;
  time_range: TimeRange;
  timezone: string;
  rrule: string | null;
  status: CalendarEventStatus;
  metadata: Record<string, unknown>;
}

export interface AvailabilityResult {
  calendar_id: string;
  query_range: TimeRange;
  available_slots: TimeRange[];
  busy_slots: TimeRange[];
}

export type BookingStatus =
  | 'PENDING'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';

export interface BookingItemSnapshot {
  id: string;
  tenant_id: string;
  booking_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  name_snapshot: string;
  sku_snapshot?: string | null;
  quantity: number;
  unit_price_snapshot: number;
  tax_rate_bps: number;
  tax_included: boolean;
  line_subtotal: number;
  line_tax: number;
  line_total: number;
  duration_minutes_snapshot: number;
  buffer_minutes_snapshot: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface EnrichedBooking {
  id: string;
  booking_code: string;
  calendar_id: string | null;
  calendar_name: string | null;
  event_id: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  status: BookingStatus;
  client: {
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
  } | null;
  items: BookingItemSnapshot[];
  subtotal: number;
  tax_total: number;
  total_price: number;
  total_duration_minutes: number;
  currency: string;
  notes: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  completed_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface DashboardSummary {
  kpis: {
    totalClients: number;
    activeCatalogItems: number;
    upcomingBookingsCount: number;
    upcomingRevenue: number;
    currency: string;
  };
  modules?: {
    crm: boolean;
    catalog: boolean;
    bookings: boolean;
  };
  recentClients: Client[];
  recentCatalogItems: CatalogItem[];
  upcomingBookings: EnrichedBooking[];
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

export type ArticleStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';

export interface ArticleSeo {
  meta_title?: string | null;
  meta_description?: string | null;
  canonical_url?: string | null;
  og_image_url?: string | null;
  noindex?: boolean;
}

export interface ContentCategory {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface ContentTag {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  created_at: string;
}

export interface Article {
  id: string;
  tenant_id: string;
  category_id: string | null;
  category?: ContentCategory | null;
  tags: ContentTag[];
  slug: string;
  title: string;
  excerpt: string | null;
  content_json: Record<string, unknown>;
  content_html: string;
  cover_image_url: string | null;
  status: ArticleStatus;
  published_at: string | null;
  scheduled_for: string | null;
  author_id: string | null;
  author_name_snapshot: string | null;
  word_count: number;
  reading_time_minutes: number;
  seo: ArticleSeo;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ArticleRevision {
  id: string;
  article_id: string;
  version_number: number;
  title: string;
  content_json: Record<string, unknown>;
  content_html: string;
  edited_by: string | null;
  created_at: string;
}

export interface PreviewTokenResponse {
  token: string;
  expires_at: string;
  preview_path: string;
}

export type MediaContext = 'general' | 'branding' | 'catalog' | 'content' | 'avatars';
export type MediaStatus = 'PENDING' | 'READY';
export type MediaAssetKind = 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'VIDEO';
export type MediaVisibility = 'PUBLIC' | 'PRIVATE';

export interface MediaAsset {
  id: string;
  tenant_id: string;
  storage_provider: string;
  context: MediaContext;
  asset_kind: MediaAssetKind;
  visibility: MediaVisibility;
  status: MediaStatus;
  file_name: string;
  storage_key: string;
  public_url: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string | null;
  metadata: Record<string, unknown>;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PresignedUpload {
  asset_id: string;
  storage_provider: string;
  context: MediaContext;
  asset_kind: MediaAssetKind;
  visibility: MediaVisibility;
  storage_key: string;
  upload_url: string;
  public_url: string;
  expires_in_secs: number;
}

export interface MediaQuotaUsage {
  used_bytes: number;
  max_bytes: number;
  available_bytes: number;
  max_file_size_bytes: number;
  asset_count: number;
  usage_percent: number;
}

export type WebhookTriggerMode = 'IMMEDIATE' | 'DEBOUNCED' | 'MANUAL';

export interface PublishWebhook {
  id: string;
  tenant_id: string;
  name: string;
  target_url: string;
  events: string[];
  is_active: boolean;
  trigger_mode: WebhookTriggerMode;
  cooldown_seconds: number;
  pending_since: string | null;
  pending_changes_count: number;
  last_triggered_at: string | null;
  last_status_code: number | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookTestResult {
  webhook_id: string;
  status_code: number;
  ok: boolean;
}

export interface WebhookFlushItemResult {
  webhook_id: string;
  status_code: number;
  ok: boolean;
  flushed_changes: number;
}

export interface WebhookFlushSummary {
  flushed_count: number;
  results: WebhookFlushItemResult[];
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

export type SectionStatus = 'DRAFT' | 'PUBLISHED';

export type GalleryStatus = 'DRAFT' | 'PUBLISHED';

export type GallerySeo = ArticleSeo;

export interface GalleryItemMetadata {
  credit?: string;
  location?: string;
  [key: string]: unknown;
}

export interface GalleryItem {
  id: string;
  tenant_id: string;
  gallery_id: string;
  title: string | null;
  caption: string | null;
  image_url: string;
  alt_text: string | null;
  display_order: number;
  metadata: GalleryItemMetadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Gallery {
  id: string;
  tenant_id: string;
  slug: string;
  title: string;
  description: string | null;
  cover_image_url: string | null;
  status: GalleryStatus;
  display_order: number;
  event_date: string | null;
  category: string | null;
  tags: string[];
  location: string | null;
  credit: string | null;
  is_featured: boolean;
  seo: GallerySeo;
  metadata: Record<string, unknown>;
  published_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  items_count: number;
  items?: GalleryItem[];
}

export type SectionFieldType =
  | 'text'
  | 'textarea'
  | 'richtext'
  | 'image'
  | 'url'
  | 'email'
  | 'phone'
  | 'boolean'
  | 'number'
  | 'repeater';

export interface SectionFieldDefinition {
  key: string;
  label: string;
  type: SectionFieldType;
  required?: boolean;
  placeholder?: string | null;
  help_text?: string | null;
  fields?: SectionFieldDefinition[] | null;
}

export interface SiteSection {
  id: string;
  tenant_id: string;
  section_key: string;
  title: string;
  description: string | null;
  display_order: number;
  fields_schema: SectionFieldDefinition[];
  content: Record<string, unknown>;
  status: SectionStatus;
  is_structure_locked: boolean;
  published_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type SectionImportMode = 'CREATE_ONLY' | 'SYNC_SCHEMA';

export interface SiteSectionBlueprintItem {
  section_key: string;
  title: string;
  description?: string | null;
  display_order?: number;
  fields_schema: SectionFieldDefinition[];
  content?: Record<string, unknown> | null;
  status?: SectionStatus;
  is_structure_locked?: boolean;
}

export type SiteSettingFieldType =
  | 'color'
  | 'select'
  | 'boolean'
  | 'text'
  | 'textarea'
  | 'number'
  | 'image'
  | 'url';

export type SiteSettingMediaContext = 'branding' | 'content' | 'general';

export interface SiteSettingOption {
  value: string;
  label: string;
}

export interface SiteSettingFieldDefinition {
  key: string;
  label: string;
  type: SiteSettingFieldType;
  group?: string;
  default?: unknown;
  placeholder?: string;
  help_text?: string;
  options?: SiteSettingOption[];
  min?: number;
  max?: number;
  max_length?: number;
  media_context?: SiteSettingMediaContext;
}

export interface SiteSettings {
  tenant_id: string;
  template_id: string | null;
  schema_version: number;
  settings_schema: SiteSettingFieldDefinition[];
  values: Record<string, unknown>;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface SiteSettingsBlueprint {
  template_id: string;
  schema_version?: number;
  schema: SiteSettingFieldDefinition[];
  values?: Record<string, unknown> | null;
}

export interface SiteSectionBlueprint {
  schema_version: 1;
  template?: string;
  exported_at: string;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint | null;
}

export interface ImportSectionsPayload {
  schema_version: number;
  template?: string;
  mode: SectionImportMode;
  include_content: boolean;
  overwrite_existing_content: boolean;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint | null;
}

export interface ImportSectionsResult {
  created: number;
  updated: number;
  skipped: number;
  section_keys: string[];
}


// ============================================================================
// Billing API (Cobros, Planes, Suscripciones, Plataforma y Webhooks)
// ============================================================================

export type GatewayProvider =
  | 'MERCADOPAGO'
  | 'TRANSBANK'
  | 'KHIPU'
  | 'PAYPAL'
  | 'STRIPE'
  | 'MANUAL';

export type GatewayEnvironment = 'SANDBOX' | 'PRODUCTION';
export type BillingInterval = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'PAUSED'
  | 'CANCELED'
  | 'EXPIRED';

export type PlatformSubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'SUSPENDED'
  | 'CANCELED';

export type InvoiceStatus =
  | 'DRAFT'
  | 'OPEN'
  | 'PAID'
  | 'VOID'
  | 'UNCOLLECTIBLE'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type PaymentTransactionStatus =
  | 'PENDING'
  | 'AUTHORIZED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELED'
  | 'REFUNDED'
  | 'CHARGEBACK';

export type RefundStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type PlatformBillingWebhookEvent =
  | 'platform.subscription.expiring_soon'
  | 'platform.subscription.past_due'
  | 'platform.subscription.suspended'
  | 'platform.subscription.canceled'
  | 'platform.subscription.reactivated';

export interface PaymentGatewayPublicView {
  id: string;
  tenant_id: string;
  provider: GatewayProvider;
  display_name: string;
  environment: GatewayEnvironment;
  supported_currencies: string[];
  has_credentials: boolean;
  has_webhook_secret: boolean;
  is_active: boolean;
  is_default: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionPlan {
  id: string;
  tenant_id: string;
  catalog_item_id: string | null;
  code: string;
  name: string;
  description: string | null;
  billing_interval: BillingInterval;
  interval_count: number;
  trial_days: number;
  grace_period_days: number;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CustomerSubscription {
  id: string;
  tenant_id: string;
  subscription_code: string;
  plan_id: string;
  client_id: string;
  gateway_provider: GatewayProvider;
  external_subscription_id: string | null;
  status: SubscriptionStatus;
  amount_snapshot: number;
  discount_amount_snapshot: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  applied_offer_id: string | null;
  current_period_start: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
  paused_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SubscriptionLifecycleEvent {
  event_type: string;
  tenant_id: string;
  subscription_id: string;
  client_id: string | null;
  status: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
}

export interface ProcessDueResult {
  evaluated: number;
  moved_to_past_due: number;
  moved_to_expired: number;
  moved_to_canceled: number;
  notifications: SubscriptionLifecycleEvent[];
}

export type PlatformBillingMode = 'INVOICE' | 'AUTO_RECURRING';

export interface PlatformSubscription {
  id: string;
  tenant_id: string;
  plan_code: string;
  plan_name: string;
  status: PlatformSubscriptionStatus;
  billing_mode: PlatformBillingMode;
  billing_interval: BillingInterval;
  interval_count: number;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  gateway_provider: GatewayProvider;
  external_subscription_id: string | null;
  external_subscription_status: string | null;
  current_period_start: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  entitlements_snapshot: Record<string, unknown>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface PlatformCheckoutGatewayOption {
  provider: GatewayProvider;
  display_name: string;
  environment: GatewayEnvironment | null;
  supported_currencies: string[];
  is_default: boolean;
  requires_checkout_url: boolean;
  supports_auto_recurring: boolean;
}

export interface PlatformSubscriptionCheckoutResult {
  subscription: PlatformSubscription;
  invoice: Invoice;
  transaction: PaymentTransaction;
}

export interface PlatformRecurringSetupResult {
  subscription: PlatformSubscription;
  external_subscription_id: string;
  checkout_url: string | null;
  status: string;
}

export interface PlatformBillingOverviewItem {
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  tenant_status: 'ACTIVE' | 'SUSPENDED' | string;
  subscription: PlatformSubscription | null;
  is_expiring_soon: boolean;
}

export interface PlatformBillingInvoiceItem extends Invoice {
  target_tenant_id: string | null;
  target_tenant_name: string | null;
  target_tenant_slug: string | null;
}

export interface PlatformBillingOverview {
  summary: {
    total_tenants: number;
    active: number;
    trialing: number;
    expiring_soon: number;
    past_due: number;
    suspended: number;
    canceled: number;
    unassigned: number;
    auto_recurring?: number;
  };
  items: PlatformBillingOverviewItem[];
  invoices: PlatformBillingInvoiceItem[];
}

export interface MyPlanResponse {
  subscription: PlatformSubscription | null;
  invoices: Invoice[];
  gateways: PlatformCheckoutGatewayOption[];
}

export interface PlatformBillingWebhook {
  id: string;
  tenant_id: string;
  name: string;
  target_url: string;
  has_signing_secret: boolean;
  events: string[];
  is_active: boolean;
  last_triggered_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlatformBillingWebhookTestResult {
  ok: boolean;
  status_code: number;
  event: string;
  error: string | null;
}

export interface InvoiceItem {
  id: string;
  tenant_id: string;
  invoice_id: string;
  source_item_id: string | null;
  source_variant_id: string | null;
  applied_offer_id: string | null;
  description_snapshot: string;
  sku_snapshot: string | null;
  quantity: number;
  unit_price_snapshot: number;
  discount_amount_snapshot: number;
  tax_rate_bps: number;
  tax_included: boolean;
  line_subtotal: number;
  line_tax: number;
  line_total: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Invoice {
  id: string;
  tenant_id: string;
  invoice_number: string;
  client_id: string | null;
  subscription_id: string | null;
  platform_subscription_id: string | null;
  booking_id: string | null;
  status: InvoiceStatus;
  currency: string;
  minor_unit_decimals: number;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total_amount: number;
  amount_paid: number;
  amount_refunded: number;
  due_at: string | null;
  paid_at: string | null;
  voided_at: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  items: InvoiceItem[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PaymentTransaction {
  id: string;
  tenant_id: string;
  invoice_id: string;
  gateway_provider: GatewayProvider;
  external_payment_id: string | null;
  external_preference_id: string | null;
  checkout_url: string | null;
  status: PaymentTransactionStatus;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  payment_method_type: string | null;
  failure_code: string | null;
  failure_message: string | null;
  raw_provider_payload: Record<string, unknown>;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRefund {
  id: string;
  tenant_id: string;
  payment_transaction_id: string;
  external_refund_id: string | null;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  reason: string | null;
  status: RefundStatus;
  created_at: string;
}


// ============================================================================
// Notifications API (Email v1)
// ============================================================================

export type EmailProviderType = 'RESEND' | 'POSTMARK' | 'SMTP';
export type SmtpTlsMode = 'STARTTLS' | 'TLS' | 'NONE';
export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export interface EmailProviderPublicSettings {
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_tls_mode?: SmtpTlsMode | null;
  smtp_username?: string | null;
  postmark_message_stream?: string | null;
  api_base_url?: string | null;
}

export interface EmailProviderConfig {
  id: string;
  tenant_id: string;
  scope: 'PLATFORM' | 'TENANT';
  channel: 'EMAIL';
  provider: EmailProviderType;
  from_email: string;
  from_name: string | null;
  reply_to: string | null;
  config_public: EmailProviderPublicSettings;
  has_credentials: boolean;
  credentials_hint: string | null;
  is_active: boolean;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertEmailProviderConfigPayload {
  provider: EmailProviderType;
  from_email: string;
  from_name?: string | null;
  reply_to?: string | null;
  is_active?: boolean;
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_tls_mode?: SmtpTlsMode | null;
  smtp_username?: string | null;
  postmark_message_stream?: string | null;
  api_key?: string | null;
  server_token?: string | null;
  smtp_password?: string | null;
}

export interface SendEmailPayload {
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string | null;
  subject: string;
  html?: string;
  text?: string;
  target_tenant_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface EmailDelivery {
  id: string;
  tenant_id: string;
  scope: 'PLATFORM' | 'TENANT';
  channel: 'EMAIL';
  target_tenant_id: string | null;
  provider: EmailProviderType;
  from_email: string;
  to_emails: string[];
  cc_emails: string[];
  bcc_emails: string[];
  reply_to: string | null;
  subject: string;
  template_key: string | null;
  status: DeliveryStatus;
  provider_message_id: string | null;
  error_message: string | null;
  idempotency_key: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  sent_at: string | null;
}

export interface NotifyExpiringPlatformResult {
  days_ahead: number;
  evaluated: number;
  matched: number;
  notified: number;
}

// ============================================================================
// Offers & Coupons API (offers-api)
// ============================================================================

export type OfferType = 'PROMOTION' | 'COUPON';
export type DiscountType = 'PERCENTAGE_BPS' | 'FIXED_AMOUNT';
export type TargetScopeType = 'ALL' | 'CATEGORY' | 'ITEM' | 'VARIANT';
export type RedemptionStatus = 'APPLIED' | 'REVERSED';
export type RedemptionReferenceType = 'INVOICE' | 'BOOKING' | 'SUBSCRIPTION' | 'ORDER';

export type CouponStatus =
  | 'APPLIED'
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'EXPIRED'
  | 'NOT_STARTED'
  | 'SCHEDULE_MISMATCH'
  | 'MIN_SUBTOTAL_NOT_MET'
  | 'LIMIT_REACHED'
  | 'CLIENT_REQUIRED'
  | 'NO_ELIGIBLE_ITEMS'
  | 'CURRENCY_MISMATCH'
  | 'NOT_SELECTED';

export interface ScheduleWindow {
  days: number[];
  start: string;
  end: string;
}

export interface OfferSchedule {
  timezone: string;
  windows: ScheduleWindow[];
}

export interface OfferConditionsV1 {
  schedule?: OfferSchedule;
}

export interface OfferTarget {
  id: string;
  scope_type: TargetScopeType;
  target_id: string | null;
}

export interface OfferTargetInput {
  scope_type: TargetScopeType;
  target_id?: string | null;
}

export interface Offer {
  id: string;
  tenant_id: string;
  offer_type: OfferType;
  code: string | null;
  name: string;
  description: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  currency: string;
  starts_at: string;
  ends_at: string | null;
  min_subtotal_amount: number;
  max_redemptions: number | null;
  max_redemptions_per_client: number | null;
  conditions_version: number;
  conditions: OfferConditionsV1;
  priority: number;
  is_stackable: boolean;
  is_public: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  targets: OfferTarget[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateOfferPayload {
  offer_type: OfferType;
  code?: string | null;
  name: string;
  description?: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount?: number | null;
  currency?: string;
  starts_at: string;
  ends_at?: string | null;
  min_subtotal_amount?: number;
  max_redemptions?: number | null;
  max_redemptions_per_client?: number | null;
  conditions_version?: number;
  conditions?: OfferConditionsV1;
  priority?: number;
  is_stackable?: boolean;
  is_public?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
  targets: OfferTargetInput[];
}

export interface UpdateOfferPayload {
  name?: string;
  description?: string | null;
  discount_type?: DiscountType;
  discount_value?: number;
  max_discount_amount?: number | null;
  currency?: string;
  starts_at?: string;
  ends_at?: string | null;
  min_subtotal_amount?: number;
  max_redemptions?: number | null;
  max_redemptions_per_client?: number | null;
  conditions_version?: number;
  conditions?: OfferConditionsV1;
  priority?: number;
  is_stackable?: boolean;
  is_public?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
  targets?: OfferTargetInput[];
}

export interface AppliedOfferLineBreakdown {
  offer_id: string;
  offer_type: OfferType;
  name: string;
  code: string | null;
  discount_amount: number;
}

export interface EvaluatedLine {
  line_index: number;
  item_id: string;
  variant_id: string | null;
  category_id: string | null;
  unit_price: number;
  quantity: number;
  line_subtotal: number;
  discount_amount: number;
  applied_offer_id: string | null;
  final_line_total: number;
  applied_offers: AppliedOfferLineBreakdown[];
}

export interface AppliedOfferSummary {
  offer_id: string;
  offer_type: OfferType;
  name: string;
  code: string | null;
  discount_type: DiscountType;
  discount_value: number;
  discount_amount: number;
  priority: number;
  is_stackable: boolean;
}

export interface OfferEvaluationResult {
  currency: string;
  subtotal: number;
  discount_total: number;
  final_total: number;
  evaluated_at: string;
  schedule_at: string;
  coupon_status: CouponStatus | null;
  applied_offers: AppliedOfferSummary[];
  lines: EvaluatedLine[];
}

export interface EvaluateOffersPayload {
  items?: Array<{ item_id: string; variant_id?: string | null; quantity: number }>;
  manual_lines?: Array<{ unit_price: number; quantity: number; currency: string }>;
  coupon_code?: string | null;
  client_id?: string | null;
  at?: string | null;
  schedule_at?: string | null;
}

export interface OfferRedemption {
  id: string;
  tenant_id: string;
  offer_id: string;
  idempotency_key: string;
  client_id: string | null;
  reference_type: RedemptionReferenceType;
  reference_id: string | null;
  currency: string;
  discount_amount_snapshot: number;
  subtotal_snapshot: number;
  coupon_code_snapshot: string | null;
  evaluated_at: string;
  schedule_at: string | null;
  conditions_snapshot: Record<string, unknown>;
  status: RedemptionStatus;
  reversed_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export type PublishHookModule = 'content' | 'catalog' | 'offers';

export interface ModulePublishSummary {
  module: PublishHookModule;
  enabled: boolean;
  canRead: boolean;
  canWrite: boolean;
  canFlush: boolean;
  available_events: string[];
  hooks: PublishWebhook[];
  pending_changes_count: number;
  error?: string;
}

export interface PublishHooksSummaryResponse {
  total_pending_changes: number;
  earliest_pending_since: string | null;
  modules: Record<PublishHookModule, ModulePublishSummary>;
}

export interface SyncPublishHooksPayload {
  name: string;
  target_url: string;
  trigger_mode: 'DEBOUNCED' | 'MANUAL';
  cooldown_seconds: number;
  is_active: boolean;
  modules: Array<{
    module: PublishHookModule;
    events: string[];
  }>;
}

export interface SyncPublishHooksResult {
  results: Array<{
    module: PublishHookModule;
    ok: boolean;
    action?: 'created' | 'updated';
    webhook?: PublishWebhook;
    error?: string;
  }>;
}

export interface FlushPublishHooksResult {
  total_flushed: number;
  results: Array<{
    module: PublishHookModule;
    ok: boolean;
    skipped: boolean;
    summary?: WebhookFlushSummary;
    error?: string;
  }>;
}
