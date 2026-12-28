import type {
  CreateReservationPayload,
  CreateWarehousePayload,
  InventoryMovementType,
  InventoryReservationStatus,
  PaginatedResponse,
  RecordMovementPayload,
  RecordTransferPayload,
  StockLevel,
  StockMovement,
  StockReservation,
  StockSummary,
  TransferMovementsResult,
  UpdateStockSettingsPayload,
  UpdateWarehousePayload,
  Warehouse,
} from '../../types/api';
import { request } from '../http';

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const inventoryApi = {
  // Warehouses
  listWarehouses: async () => {
    const res = await request<{ success: boolean; data: Warehouse[] }>('GET', '/api/inventory/warehouses');
    return res.data;
  },

  createWarehouse: async (payload: CreateWarehousePayload) => {
    const res = await request<{ success: boolean; data: Warehouse }>(
      'POST',
      '/api/inventory/warehouses',
      { body: payload },
    );
    return res.data;
  },

  updateWarehouse: async (id: string, payload: UpdateWarehousePayload) => {
    const res = await request<{ success: boolean; data: Warehouse }>(
      'PATCH',
      `/api/inventory/warehouses/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteWarehouse: (id: string) =>
    request<void>('DELETE', `/api/inventory/warehouses/${encodeURIComponent(id)}`),

  // Stock
  listStock: (params?: {
    warehouse_id?: string;
    catalog_item_id?: string;
    variant_id?: string;
    low_stock_only?: boolean;
    out_of_stock_only?: boolean;
    page?: number;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.warehouse_id) sp.set('warehouse_id', params.warehouse_id);
    if (params?.catalog_item_id) sp.set('catalog_item_id', params.catalog_item_id);
    if (params?.variant_id) sp.set('variant_id', params.variant_id);
    if (params?.low_stock_only) sp.set('low_stock_only', 'true');
    if (params?.out_of_stock_only) sp.set('out_of_stock_only', 'true');
    if (params?.page) sp.set('page', String(params.page));
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<PaginatedResponse<StockLevel>>(
      'GET',
      `/api/inventory/stock${qs ? `?${qs}` : ''}`,
    );
  },

  getStockSummary: async (warehouseId?: string) => {
    const qs = warehouseId ? `?warehouse_id=${encodeURIComponent(warehouseId)}` : '';
    const res = await request<{ success: boolean; data: StockSummary }>(
      'GET',
      `/api/inventory/stock/summary${qs}`,
    );
    return res.data;
  },

  updateStockSettings: async (id: string, payload: UpdateStockSettingsPayload) => {
    const res = await request<{ success: boolean; data: StockLevel }>(
      'PATCH',
      `/api/inventory/stock/${encodeURIComponent(id)}/settings`,
      { body: payload },
    );
    return res.data;
  },

  // Movements (Kardex) & Transfers
  listMovements: (params?: {
    warehouse_id?: string;
    catalog_item_id?: string;
    variant_id?: string;
    movement_type?: InventoryMovementType;
    page?: number;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.warehouse_id) sp.set('warehouse_id', params.warehouse_id);
    if (params?.catalog_item_id) sp.set('catalog_item_id', params.catalog_item_id);
    if (params?.variant_id) sp.set('variant_id', params.variant_id);
    if (params?.movement_type) sp.set('movement_type', params.movement_type);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<PaginatedResponse<StockMovement>>(
      'GET',
      `/api/inventory/movements${qs ? `?${qs}` : ''}`,
    );
  },

  recordMovement: async (payload: RecordMovementPayload, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: StockMovement }>(
      'POST',
      '/api/inventory/movements',
      {
        body: payload,
        headers: { 'Idempotency-Key': idempotencyKey ?? newIdempotencyKey() },
      },
    );
    return res.data;
  },

  recordTransfer: async (payload: RecordTransferPayload, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: TransferMovementsResult }>(
      'POST',
      '/api/inventory/movements/transfer',
      {
        body: payload,
        headers: { 'Idempotency-Key': idempotencyKey ?? newIdempotencyKey() },
      },
    );
    return res.data;
  },

  // Reservations
  listReservations: (params?: {
    warehouse_id?: string;
    catalog_item_id?: string;
    variant_id?: string;
    status?: InventoryReservationStatus;
    page?: number;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.warehouse_id) sp.set('warehouse_id', params.warehouse_id);
    if (params?.catalog_item_id) sp.set('catalog_item_id', params.catalog_item_id);
    if (params?.variant_id) sp.set('variant_id', params.variant_id);
    if (params?.status) sp.set('status', params.status);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<PaginatedResponse<StockReservation>>(
      'GET',
      `/api/inventory/reservations${qs ? `?${qs}` : ''}`,
    );
  },

  createReservation: async (payload: CreateReservationPayload, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: StockReservation }>(
      'POST',
      '/api/inventory/reservations',
      {
        body: payload,
        headers: { 'Idempotency-Key': idempotencyKey ?? newIdempotencyKey() },
      },
    );
    return res.data;
  },

  commitReservation: async (id: string) => {
    const res = await request<{ success: boolean; data: StockReservation }>(
      'POST',
      `/api/inventory/reservations/${encodeURIComponent(id)}/commit`,
    );
    return res.data;
  },

  releaseReservation: async (id: string, reason?: string) => {
    const res = await request<{ success: boolean; data: StockReservation }>(
      'POST',
      `/api/inventory/reservations/${encodeURIComponent(id)}/release`,
      { body: reason ? { reason } : {} },
    );
    return res.data;
  },
};
