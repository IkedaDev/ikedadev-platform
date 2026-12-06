// Shared types aligned 1:1 with ikeda-core and the 6 Rust microservices.

export interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data?: T;
  timestamp: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
  has_next_page: boolean;
  has_prev_page: boolean;
}

export interface PaginatedApiResponse<T> {
  success: boolean;
  message?: string;
  data: T[];
  pagination: PaginationMeta;
  timestamp: string;
}

// ============================================================================
// Criteria (ikeda-core)
// ============================================================================

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'in'
  | 'notIn'
  | 'isNull'
  | 'isNotNull';

export interface FilterCondition {
  field: string;
  operator: FilterOperator;
  value?: unknown;
}

export type FilterGroup =
  | { and: FilterRule[] }
  | { or: FilterRule[] };

export type FilterRule = FilterCondition | FilterGroup;

export interface OrderBy {
  field: string;
  direction: 'asc' | 'desc';
}

export interface Pagination {
  page?: number;
  limit?: number;
}

export interface Criteria {
  filter?: FilterGroup;
  orderBy?: OrderBy[];
  pagination?: Pagination;
}

// ============================================================================
// CRM API (crm-api)
// ============================================================================

export interface Client {
  id: string;
  tenant_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  tax_id: string | null;
  address: string | null;
  notes: string | null;
  external_user_id: string | null;
  is_active: boolean;
  tags?: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateClientCommand {
  full_name: string;
  email?: string | null;
  phone?: string | null;
  tax_id?: string | null;
  address?: string | null;
  notes?: string | null;
  external_user_id?: string | null;
  is_active?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface UpdateClientCommand {
  full_name?: string;
  email?: string | null;
  phone?: string | null;
  tax_id?: string | null;
  address?: string | null;
  notes?: string | null;
  external_user_id?: string | null;
  is_active?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export type CustomFieldType = 'text' | 'number' | 'date' | 'boolean' | 'select';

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

export interface CreateCustomFieldCommand {
  label: string;
  key?: string;
  field_type: CustomFieldType;
  options?: string[];
  placeholder?: string | null;
  is_required?: boolean;
  sort_order?: number;
}

export interface UpdateCustomFieldCommand {
  label?: string;
  field_type?: CustomFieldType;
  options?: string[];
  placeholder?: string | null;
  is_required?: boolean;
  sort_order?: number;
}

export type TagTone = 'blue' | 'green' | 'amber' | 'red' | 'gray';

export interface ClientTag {
  id: string;
  tenant_id: string;
  name: string;
  tone: TagTone;
  created_at: string;
  updated_at: string;
}

export interface CreateClientTagCommand {
  name: string;
  tone?: TagTone;
}

export interface UpdateClientTagCommand {
  name?: string;
  tone?: TagTone;
}

// ============================================================================
// Catalog API (catalog-api)
// ============================================================================

export interface Category {
  id: string;
  tenant_id: string;
  parent_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateCategoryCommand {
  parent_id?: string | null;
  name: string;
  slug: string;
  description?: string | null;
  display_order?: number;
  is_active?: boolean;
}

export interface UpdateCategoryCommand {
  parent_id?: string | null;
  name?: string;
  slug?: string;
  description?: string | null;
  display_order?: number;
  is_active?: boolean;
}

export interface BundleComponent {
  item_id: string;
  quantity: number;
}

export type ItemDetails =
  | {
      item_type: 'SERVICE';
      duration_minutes: number;
      buffer_minutes?: number;
    }
  | {
      item_type: 'PRODUCT';
      unit_of_measure?: string | null;
      track_inventory?: boolean;
    }
  | {
      item_type: 'BUNDLE';
      items?: BundleComponent[];
    };

export interface CatalogItemVariant {
  id: string;
  item_id: string;
  name: string;
  sku: string | null;
  price_override: number | null;
  duration_override_minutes: number | null;
  is_active: boolean;
}

export interface CatalogItemBase {
  id: string;
  tenant_id: string;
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
  is_active: boolean;
  metadata: Record<string, unknown>;
  variants?: CatalogItemVariant[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type CatalogItem = CatalogItemBase & ItemDetails;

export type CreateCatalogItemCommand = {
  category_id?: string | null;
  sku?: string | null;
  name: string;
  description?: string | null;
  image_url?: string | null;
  gallery_urls?: string[];
  base_price: number;
  currency?: string;
  tax_rate_bps?: number;
  tax_included?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
} & ItemDetails;

export interface UpdateCatalogItemCommand {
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
  details?: ItemDetails;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

// ============================================================================
// Events API (events-api)
// ============================================================================

export type EventStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

export interface TimeRange {
  starts_at: string;
  ends_at: string;
}

export interface Calendar {
  id: string;
  tenant_id: string;
  name: string;
  timezone: string;
  allow_overlaps: boolean;
  is_public: boolean;
  working_hours: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateCalendarCommand {
  name: string;
  timezone?: string;
  allow_overlaps?: boolean;
  is_public?: boolean;
  working_hours?: Record<string, unknown> | null;
}

export interface UpdateCalendarCommand {
  name?: string;
  timezone?: string;
  allow_overlaps?: boolean;
  is_public?: boolean;
  working_hours?: Record<string, unknown> | null;
}

export interface EventRecord {
  id: string;
  tenant_id: string;
  calendar_id: string;
  title: string;
  description: string | null;
  time_range: TimeRange;
  timezone: string;
  rrule: string | null;
  status: EventStatus;
  external_resource_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventInstance {
  event_id: string;
  calendar_id: string;
  title: string;
  time_range: TimeRange;
  status: EventStatus;
  is_recurring: boolean;
  is_exception: boolean;
}

export interface CreateEventCommand {
  calendar_id: string;
  title: string;
  description?: string | null;
  starts_at: string;
  ends_at: string;
  timezone?: string;
  rrule?: string | null;
  status?: EventStatus;
  external_resource_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateEventCommand {
  title?: string;
  description?: string | null;
  starts_at?: string;
  ends_at?: string;
  timezone?: string;
  rrule?: string | null;
  status?: EventStatus;
  metadata?: Record<string, unknown>;
}

export interface AvailabilityResult {
  calendar_id: string;
  query_range: TimeRange;
  available_slots: TimeRange[];
  busy_slots: TimeRange[];
}

// ============================================================================
// Identity API (identity-api)
// ============================================================================

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateTenantCommand {
  slug: string;
  name: string;
  config?: Record<string, unknown>;
}

export interface UpdateTenantCommand {
  slug?: string;
  name?: string;
  status?: string;
  config?: Record<string, unknown>;
}

export interface PlatformTenantsSummary {
  total: number;
  active: number;
  suspended: number;
  recent_30d: number;
}

export interface CreatedTenantUser {
  user: TenantUser;
  generated_password?: string | null;
}

export interface PlatformTenantOnboardingResult {
  tenant: Tenant;
  initialAdmin?: CreatedTenantUser;
  initialApiKey?: CreatedApiKey;
  warnings?: string[];
}

export type ThemeMode = 'light' | 'dark' | 'system';

export interface TenantBrandingSettings {
  displayName: string;
  logoUrl: string;
  primaryColor: string;
  accentColor: string;
  themeMode: ThemeMode;
}

export interface TenantLocaleSettings {
  currency: string;
  timezone: string;
  language: string;
}

export interface TenantFeatureFlags {
  crm: boolean;
  catalog: boolean;
  events: boolean;
  bookings: boolean;
  telemetry: boolean;
  blog: boolean;
  site_sections: boolean;
  media?: boolean;
  /** @deprecated Legacy unified flag kept optional for backwards-compatible reads only. */
  content?: boolean;
}

export interface TenantSettings {
  branding: TenantBrandingSettings;
  locale: TenantLocaleSettings;
  features: TenantFeatureFlags;
}

export interface TenantSettingsPayload {
  tenantId: string;
  slug: string;
  name: string;
  canEdit: boolean;
  canEditFeatures: boolean;
  settings: TenantSettings;
}

export interface PublicBrandingPayload {
  slug: string;
  branding: TenantBrandingSettings;
}

export interface TenantUser {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string;
  roles: string[];
  is_active: boolean;
  must_change_password?: boolean;
  last_login_at?: string | null;
  generated_password?: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateTenantUserCommand {
  email: string;
  full_name: string;
  initial_password?: string;
  temporary_password?: string;
  roles?: string[];
  must_change_password?: boolean;
}

export interface ApiKeySummary {
  id: string;
  tenant_id: string;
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

export interface CreateApiKeyCommand {
  name: string;
  scopes: string[];
  expires_at?: string | null;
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

// ============================================================================
// Bookings API (bookings-api)
// ============================================================================

export type BookingStatus =
  | 'PENDING'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';

export interface BookingItemRecord {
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

export interface BookingRecord {
  id: string;
  tenant_id: string;
  booking_code: string;
  client_id: string;
  calendar_id?: string | null;
  event_id?: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  status: BookingStatus;
  subtotal: number;
  tax_total: number;
  total_price: number;
  total_duration_minutes: number;
  currency: string;
  notes?: string | null;
  cancellation_reason?: string | null;
  cancelled_at?: string | null;
  completed_at?: string | null;
  metadata: Record<string, unknown>;
  created_by?: string | null;
  updated_by?: string | null;
  items: BookingItemRecord[];
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface BookingItemSnapshotInput {
  catalog_item_id: string;
  variant_id?: string | null;
  name_snapshot: string;
  sku_snapshot?: string | null;
  quantity: number;
  unit_price_snapshot: number;
  tax_rate_bps: number;
  tax_included: boolean;
  duration_minutes_snapshot: number;
  buffer_minutes_snapshot: number;
  metadata?: Record<string, unknown>;
}

export interface CreateBookingPayload {
  client_id: string;
  calendar_id?: string | null;
  event_id?: string | null;
  starts_at: string;
  ends_at: string;
  timezone?: string;
  status?: 'PENDING' | 'SCHEDULED';
  currency?: string;
  notes?: string | null;
  metadata?: Record<string, unknown>;
  items: BookingItemSnapshotInput[];
}

export interface TransitionBookingStatusPayload {
  status: BookingStatus;
  cancellation_reason?: string | null;
  metadata?: Record<string, unknown>;
}

// ============================================================================
// BFF Enriched Models
// ============================================================================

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
  items: BookingItemRecord[];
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

// ============================================================================
// Telemetry API (telemetry-api)
// ============================================================================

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

export interface IngestTelemetryEventPayload {
  kind: TelemetryEventKind;
  event_name: string;
  source?: string;
  client_id?: string | null;
  actor_id?: string | null;
  anonymous_id?: string | null;
  session_id?: string | null;
  resource_type?: string | null;
  resource_id?: string | null;
  request_id?: string | null;
  properties?: Record<string, unknown>;
  context?: Record<string, unknown>;
  occurred_at?: string;
}

export interface IngestBatchResponse {
  accepted: number;
}

export interface TelemetryMetricsQuery {
  from: string;
  to: string;
  kind?: TelemetryEventKind;
  source?: string;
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

// ============================================================================
// Content API (content-api — Headless CMS)
// ============================================================================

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
  deleted_at: string | null;
}

export interface ContentTag {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  created_at: string;
  deleted_at: string | null;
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
  deleted_at: string | null;
}

export interface ArticleRevision {
  id: string;
  tenant_id: string;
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

export interface MediaAsset {
  id: string;
  tenant_id: string;
  storage_provider: string;
  context: MediaContext;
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
  deleted_at: string | null;
}

export interface PresignedUpload {
  asset_id: string;
  storage_provider: string;
  context: MediaContext;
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
  deleted_at: string | null;
}

export type CatalogWebhook = PublishWebhook;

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

export type SectionStatus = 'DRAFT' | 'PUBLISHED';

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
