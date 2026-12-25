import type { BookingStatus, EnrichedBooking } from './scheduling';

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
