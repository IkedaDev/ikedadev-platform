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
  metadata?: Record<string, unknown>;
}

export interface BulkImportClientsCommand {
  duplicate_mode: DuplicateMode;
  items: BulkClientInput[];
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
  gallery_urls?: string[];
  base_price: number;
  currency?: string;
  tax_rate_bps?: number;
  tax_included?: boolean;
  duration_minutes?: number | null;
  buffer_minutes?: number | null;
  unit_of_measure?: string | null;
  track_inventory?: boolean;
  items?: Array<{ item_id: string; quantity: number }>;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface BulkImportCatalogItemsCommand {
  duplicate_mode: DuplicateMode;
  items: BulkCatalogItemInput[];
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

export interface CatalogOptionAxis {
  key: string;
  label: string;
  values: string[];
}

export interface CatalogVariant {
  id: string;
  tenant_id: string;
  item_id: string;
  name: string;
  sku: string | null;
  price_override: number | null;
  duration_override: number | null;
  attributes: Record<string, string>;
  image_url: string | null;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type CatalogItemVariant = CatalogVariant;

export interface CreateCatalogVariantCommand {
  name: string;
  sku?: string | null;
  price_override?: number | null;
  duration_override?: number | null;
  attributes?: Record<string, string>;
  image_url?: string | null;
  display_order?: number;
  is_active?: boolean;
}

export interface UpdateCatalogVariantCommand {
  name?: string;
  sku?: string | null;
  price_override?: number | null;
  duration_override?: number | null;
  attributes?: Record<string, string>;
  image_url?: string | null;
  display_order?: number;
  is_active?: boolean;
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
  option_schema?: CatalogOptionAxis[];
  variants?: CatalogVariant[];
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
  option_schema?: CatalogOptionAxis[];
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
  option_schema?: CatalogOptionAxis[];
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
  owner_user_id: string | null;
  is_web_default: boolean;
  public_label: string | null;
  contact_phone: string | null;
  display_order: number;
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
  owner_user_id?: string | null;
  is_web_default?: boolean;
  public_label?: string | null;
  contact_phone?: string | null;
  display_order?: number;
  working_hours?: Record<string, unknown> | null;
}

export interface UpdateCalendarCommand {
  name?: string;
  timezone?: string;
  allow_overlaps?: boolean;
  is_public?: boolean;
  owner_user_id?: string | null;
  is_web_default?: boolean;
  public_label?: string | null;
  contact_phone?: string | null;
  display_order?: number;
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
  suspension_reasons?: string[];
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
  add_suspension_reason?: string;
  remove_suspension_reason?: string;
  suspension_reasons?: string[];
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
  initialSubscription?: PlatformSubscription;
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
  deleted_at: string | null;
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
  mode?: SectionImportMode;
  include_content?: boolean;
  overwrite_existing_content?: boolean;
  skip_webhooks?: boolean;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint | null;
}

export interface ImportSectionsResult {
  created: number;
  updated: number;
  skipped: number;
  section_keys: string[];
}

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
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'VOID'
  | 'UNCOLLECTIBLE'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type PaymentSource = 'GATEWAY' | 'MANUAL' | 'VOUCHER' | 'GIFTCARD' | 'CREDIT';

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
  payment_source?: PaymentSource;
  external_payment_id: string | null;
  external_preference_id: string | null;
  checkout_url: string | null;
  status: PaymentTransactionStatus;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  payment_method_type: string | null;
  reference?: string | null;
  failure_code: string | null;
  failure_message: string | null;
  raw_provider_payload: Record<string, unknown>;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CurrencyBillingSummary {
  currency: string;
  minor_unit_decimals: number;
  collected_in_period: number;
  pending_amount: number;
  overdue_amount: number;
  open_invoices_count: number;
  partially_paid_invoices_count: number;
  paid_invoices_count: number;
  overdue_invoices_count: number;
  active_subscriptions_count: number;
  past_due_subscriptions_count: number;
}

export interface BillingSummary {
  period: string;
  period_start: string;
  period_end: string;
  currencies: CurrencyBillingSummary[];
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
// Notifications API (notifications-api)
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
}

export interface EmailProviderConfigPublicView {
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

export type TemplateEditorMode = 'SIMPLE' | 'BLOCKS';

export interface EmailTemplate {
  id: string;
  tenant_id: string;
  scope: 'PLATFORM' | 'TENANT';
  channel: string;
  key: string;
  name: string;
  subject: string;
  html_body: string;
  text_body: string | null;
  is_active: boolean;
  editor_mode: TemplateEditorMode;
  design_json: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ResolvedEmailTemplate {
  id: string | null;
  key: string;
  channel: string;
  name: string;
  description: string | null;
  subject: string;
  html_body: string;
  text_body: string | null;
  is_system: boolean;
  is_customized: boolean;
  is_active: boolean;
  editor_mode: TemplateEditorMode;
  design_json: Record<string, unknown> | null;
  required_variables: string[];
  optional_variables: string[];
  sample_variables: Record<string, string>;
  metadata: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

export interface TemplatePreviewResult {
  subject: string;
  body_html: string;
  body_text: string;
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

// ============================================================================
// Offers API (offers-api)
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

export interface PublicActiveOffer {
  id: string;
  name: string;
  description: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  currency: string;
  starts_at: string;
  ends_at: string | null;
  min_subtotal_amount: number;
  conditions_version: number;
  conditions: OfferConditionsV1;
  priority: number;
  is_stackable: boolean;
  targets: OfferTarget[];
  updated_at: string;
}

export interface CreateOfferCommand {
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

export interface UpdateOfferCommand {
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

export interface EvaluationLineInput {
  item_id: string;
  variant_id?: string | null;
  category_id?: string | null;
  unit_price: number;
  quantity: number;
  currency: string;
}

export interface EvaluateOffersUpstreamCommand {
  lines: EvaluationLineInput[];
  coupon_code?: string;
  client_id?: string;
  at?: string;
  schedule_at?: string;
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

export interface RedeemOffersUpstreamCommand {
  lines: EvaluationLineInput[];
  coupon_code?: string;
  client_id?: string;
  reference_type: RedemptionReferenceType;
  reference_id?: string;
  schedule_at?: string;
  expected_discount_total?: number;
  expected_final_total?: number;
  metadata?: Record<string, unknown>;
}

export interface RedeemOffersUpstreamResponse {
  replayed: boolean;
  redemptions: OfferRedemption[];
}

export type OfferWebhook = PublishWebhook;

// ============================================================================
// Customer Auth B2C Admin (identity-api `/v1/customer-auth/admin/*`)
// ============================================================================

export type CustomerOAuthProviderKey = 'google' | 'facebook';

export interface CustomerAuthConfig {
  tenant_id: string;
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  allowed_redirect_origins: string[];
  access_token_ttl_seconds: number;
  refresh_token_ttl_days: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerAuthConfigCommand {
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  allowed_redirect_origins: string[];
  access_token_ttl_seconds: number;
  refresh_token_ttl_days: number;
}

export interface CustomerOAuthProviderAdminView {
  id: string;
  tenant_id: string;
  provider: string;
  is_enabled: boolean;
  client_id: string;
  has_client_secret: boolean;
  scopes: string[];
  extra_config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerOAuthProviderCommand {
  is_enabled: boolean;
  client_id: string;
  client_secret?: string;
  scopes?: string[];
  extra_config?: Record<string, unknown>;
}

export interface CustomerIdentity {
  id: string;
  tenant_id: string;
  customer_account_id: string;
  provider: string;
  provider_subject: string;
  provider_email: string | null;
  email_verified: boolean;
  linked_at: string;
}

export interface CustomerAccountView {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  email_verified_at: string | null;
  is_active: boolean;
  crm_client_id: string | null;
  has_password: boolean;
  metadata: Record<string, unknown>;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  identities: CustomerIdentity[];
}

export interface AdminListCustomerAccountsQuery {
  q?: string;
  is_active?: boolean;
  crm_client_id?: string;
  page?: number;
  limit?: number;
}

export interface AdminUpdateCustomerAccountCommand {
  is_active?: boolean;
  crm_client_id?: string | null;
  full_name?: string;
  metadata?: Record<string, unknown>;
}

export interface AdminCreateCustomerAccountCommand {
  email: string;
  full_name?: string;
  crm_client_id?: string;
  mark_email_verified?: boolean;
  issue_activation_token?: boolean;
}

export interface AdminActivationTokenPayload {
  token: string;
  expires_at: string;
}

export interface AdminCreatedCustomerAccountResponse {
  account: CustomerAccountView;
  activation?: AdminActivationTokenPayload;
}

export interface AdminIssuedActivationTokenResponse {
  token: string;
  expires_at: string;
  email: string;
  full_name: string | null;
}

export interface RevokeCustomerSessionsResult {
  revoked_sessions: number;
}

// ============================================================================
// Inventory API (inventory-api)
// ============================================================================

export type InventoryMovementType =
  | 'IN'
  | 'OUT'
  | 'ADJUSTMENT'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT'
  | 'RESERVE'
  | 'RELEASE'
  | 'COMMIT';

export type InventoryReservationStatus = 'ACTIVE' | 'COMMITTED' | 'RELEASED' | 'EXPIRED';

export interface Warehouse {
  id: string;
  tenant_id: string;
  name: string;
  code: string;
  is_default: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateWarehouseCommand {
  name: string;
  code: string;
  is_default?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpdateWarehouseCommand {
  name?: string;
  code?: string;
  is_default?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface StockLevel {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  catalog_item_id: string;
  variant_id: string | null;
  on_hand: number;
  reserved: number;
  available: number;
  reorder_point: number;
  allow_backorder: boolean;
  in_stock: boolean;
  updated_at: string;
}

export interface StockSummary {
  tracked_items: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_reserved_units: number;
}

export interface StockBatchItemQuery {
  catalog_item_id: string;
  variant_id?: string | null;
}

export interface StockBatchItemResult {
  catalog_item_id: string;
  variant_id: string | null;
  warehouse_id: string | null;
  on_hand: number;
  reserved: number;
  available: number;
  allow_backorder: boolean;
  in_stock: boolean;
}

export interface StockMovement {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  catalog_item_id: string;
  variant_id: string | null;
  movement_type: InventoryMovementType;
  quantity_delta: number;
  balance_after: number;
  reason: string | null;
  reference_type: string | null;
  reference_id: string | null;
  actor_id: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface TransferMovementsResult {
  out_movement: StockMovement;
  in_movement: StockMovement;
}

export interface StockReservation {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  catalog_item_id: string;
  variant_id: string | null;
  quantity: number;
  status: InventoryReservationStatus;
  reference_type: string | null;
  reference_id: string | null;
  idempotency_key: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface ExpireReservationsResult {
  expired_count: number;
  released_units: number;
}

export interface InventoryCatalogItemSnapshot {
  name: string;
  sku: string | null;
  image_url: string | null;
  variant_name: string | null;
  variant_sku: string | null;
  variant_image_url: string | null;
}

export interface EnrichedStockLevel extends StockLevel {
  catalog_item?: InventoryCatalogItemSnapshot | null;
}

export interface EnrichedStockMovement extends StockMovement {
  catalog_item?: InventoryCatalogItemSnapshot | null;
}

export interface EnrichedStockReservation extends StockReservation {
  catalog_item?: InventoryCatalogItemSnapshot | null;
}
