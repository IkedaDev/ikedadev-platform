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

export interface InventoryCatalogItemSnapshot {
  name: string;
  sku: string | null;
  image_url: string | null;
  variant_name: string | null;
  variant_sku: string | null;
  variant_image_url: string | null;
}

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

export interface CreateWarehousePayload {
  name: string;
  code: string;
  is_default?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpdateWarehousePayload {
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
  catalog_item?: InventoryCatalogItemSnapshot | null;
}

export interface StockSummary {
  tracked_items: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_reserved_units: number;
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
  catalog_item?: InventoryCatalogItemSnapshot | null;
}

export interface RecordMovementPayload {
  warehouse_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT';
  quantity: number;
  reason?: string | null;
  reference_type?: string | null;
  reference_id?: string | null;
}

export interface RecordTransferPayload {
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
  status: InventoryReservationStatus;
  reference_type: string | null;
  reference_id: string | null;
  idempotency_key: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
  catalog_item?: InventoryCatalogItemSnapshot | null;
}

export interface CreateReservationPayload {
  warehouse_id: string;
  catalog_item_id: string;
  variant_id?: string | null;
  quantity: number;
  ttl_seconds?: number;
  expires_at?: string;
  reference_type?: string | null;
  reference_id?: string | null;
}

export interface UpdateStockSettingsPayload {
  reorder_point?: number;
  allow_backorder?: boolean;
}
