import type { Criteria, RequestOptions } from './core.js';

export type MovementType =
  | 'IN'
  | 'OUT'
  | 'ADJUSTMENT'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT'
  | 'RESERVE'
  | 'RELEASE'
  | 'COMMIT';

export type ReservationStatus = 'ACTIVE' | 'COMMITTED' | 'RELEASED' | 'EXPIRED';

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

export interface StockBatchItemQuery {
  catalog_item_id: string;
  variant_id?: string | null;
}

export interface GetStockBatchInput {
  warehouse_id?: string | null;
  items: StockBatchItemQuery[];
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

export interface GetStockBatchOptions extends RequestOptions {
  /**
   * Controls behavior when `inventory` module is disabled (`403 MODULE_DISABLED`):
   * - `'throw'` (default): throws `IkedaApiError`.
   * - `'return-empty'`: degrades gracefully returning `[]`.
   */
  onModuleDisabled?: 'throw' | 'return-empty';
}

export interface StockSummary {
  tracked_items: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_reserved_units: number;
}

export interface ListStockParams {
  warehouse_id?: string;
  catalog_item_id?: string;
  variant_id?: string;
  low_stock_only?: boolean;
  out_of_stock_only?: boolean;
  page?: number;
  limit?: number;
}

export interface SearchStockInput extends Criteria {
  warehouse_id?: string;
  catalog_item_id?: string;
  variant_id?: string;
  low_stock_only?: boolean;
  out_of_stock_only?: boolean;
}

export interface GetStockSummaryParams {
  warehouse_id?: string;
}

export interface StockMovement {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  catalog_item_id: string;
  variant_id: string | null;
  movement_type: MovementType;
  quantity_delta: number;
  balance_after: number;
  reason: string | null;
  reference_type: string | null;
  reference_id: string | null;
  actor_id: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface CreateMovementInput {
  warehouse_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT';
  quantity: number;
  reason?: string | null;
  reference_type?: string | null;
  reference_id?: string | null;
}

export interface CreateTransferInput {
  from_warehouse_id: string;
  to_warehouse_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  quantity: number;
  reason?: string | null;
  reference_type?: string | null;
  reference_id?: string | null;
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
  status: ReservationStatus;
  reference_type: string | null;
  reference_id: string | null;
  idempotency_key: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface CreateReservationInput {
  warehouse_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  quantity: number;
  expires_at?: string;
  ttl_seconds?: number;
  reference_type?: string | null;
  reference_id?: string | null;
}

export interface ReleaseReservationInput {
  reason?: string | null;
}

export interface IdempotentInventoryOptions extends RequestOptions {
  /** Mandatory idempotency key (`1..=255` chars; max `250` for transfers) sent via `Idempotency-Key`. */
  idempotencyKey: string;
}
