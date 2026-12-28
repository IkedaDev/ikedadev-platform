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
    inventory?: { ok: boolean; status: number };
  };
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
