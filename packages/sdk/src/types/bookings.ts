/**
 * Booking lifecycle status (`services/bookings-api`).
 */
export type BookingStatus =
  | 'PENDING'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';

/**
 * Line item input for `POST /v1/bookings`.
 */
export interface BookingItemInput {
  catalog_item_id: string;
  name_snapshot: string;
  unit_price_snapshot: number;
  variant_id?: string | null;
  sku_snapshot?: string | null;
  quantity?: number;
  tax_rate_bps?: number;
  tax_included?: boolean;
  duration_minutes_snapshot?: number;
  buffer_minutes_snapshot?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Persisted booking line item snapshot.
 */
export interface BookingItem extends BookingItemInput {
  id: string;
  tenant_id: string;
  booking_id: string;
  quantity: number;
  tax_rate_bps: number;
  tax_included: boolean;
  duration_minutes_snapshot: number;
  buffer_minutes_snapshot: number;
  line_subtotal: number;
  line_tax: number;
  line_total: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

/**
 * Payload for `POST /v1/bookings`.
 */
export interface CreateBookingPayload {
  client_id: string;
  starts_at: string;
  ends_at: string;
  items: BookingItemInput[];
  calendar_id?: string | null;
  event_id?: string | null;
  timezone?: string;
  status?: 'PENDING' | 'SCHEDULED';
  currency?: string;
  notes?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Multi-tenant booking entity (`services/bookings-api`).
 */
export interface Booking {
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
  items: BookingItem[];
  created_by?: string | null;
  updated_by?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}
