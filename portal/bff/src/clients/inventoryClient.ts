import { config } from '../config.js';
import type {
  CreateWarehouseCommand,
  Criteria,
  ExpireReservationsResult,
  InventoryMovementType,
  InventoryReservationStatus,
  PaginatedApiResponse,
  StockBatchItemQuery,
  StockBatchItemResult,
  StockLevel,
  StockMovement,
  StockReservation,
  StockSummary,
  TransferMovementsResult,
  UpdateWarehouseCommand,
  Warehouse,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'inventory-api',
  baseUrl: config.INVENTORY_API_URL,
});

export const inventoryClient = {
  health: () => http.health(),

  // Warehouses
  listWarehouses(ctx?: RequestContext): Promise<Warehouse[]> {
    return http.requestData<Warehouse[]>('GET', '/v1/warehouses', { ctx });
  },

  createWarehouse(cmd: CreateWarehouseCommand, ctx?: RequestContext): Promise<Warehouse> {
    return http.requestData<Warehouse>('POST', '/v1/warehouses', { body: cmd, ctx });
  },

  updateWarehouse(
    id: string,
    cmd: UpdateWarehouseCommand,
    ctx?: RequestContext,
  ): Promise<Warehouse> {
    return http.requestData<Warehouse>('PATCH', `/v1/warehouses/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteWarehouse(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/warehouses/${encodeURIComponent(id)}`, { ctx });
  },

  // Stock
  listStock(
    query: {
      warehouse_id?: string;
      catalog_item_id?: string;
      variant_id?: string;
      low_stock_only?: boolean;
      out_of_stock_only?: boolean;
      page?: number;
      limit?: number;
    },
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<StockLevel>> {
    return http.request<PaginatedApiResponse<StockLevel>>('GET', '/v1/stock', {
      query,
      ctx,
    });
  },

  searchStock(
    body: Criteria & {
      warehouse_id?: string;
      catalog_item_id?: string;
      variant_id?: string;
      low_stock_only?: boolean;
      out_of_stock_only?: boolean;
    },
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<StockLevel>> {
    return http.request<PaginatedApiResponse<StockLevel>>('POST', '/v1/stock/search', {
      body,
      ctx,
    });
  },

  updateStockSettings(
    id: string,
    body: { reorder_point?: number; allow_backorder?: boolean },
    ctx?: RequestContext,
  ): Promise<StockLevel> {
    return http.requestData<StockLevel>(
      'PATCH',
      `/v1/stock/${encodeURIComponent(id)}/settings`,
      { body, ctx },
    );
  },

  batchStock(
    body: { warehouse_id?: string | null; items: StockBatchItemQuery[] },
    ctx?: RequestContext,
  ): Promise<StockBatchItemResult[]> {
    return http.requestData<StockBatchItemResult[]>('POST', '/v1/stock/batch', { body, ctx });
  },

  getStockSummary(warehouseId?: string, ctx?: RequestContext): Promise<StockSummary> {
    return http.requestData<StockSummary>('GET', '/v1/stock/summary', {
      query: warehouseId ? { warehouse_id: warehouseId } : undefined,
      ctx,
    });
  },

  // Movements (Append-Only Kardex + Transfers)
  recordMovement(
    body: {
      warehouse_id: string;
      catalog_item_id: string;
      variant_id?: string | null;
      movement_type: 'IN' | 'OUT' | 'ADJUSTMENT';
      quantity: number;
      reason?: string | null;
      reference_type?: string | null;
      reference_id?: string | null;
    },
    idempotencyKey: string,
    ctx?: RequestContext,
  ): Promise<StockMovement> {
    return http.requestData<StockMovement>('POST', '/v1/movements', {
      body,
      ctx,
      extraHeaders: { 'Idempotency-Key': idempotencyKey },
    });
  },

  recordTransfer(
    body: {
      from_warehouse_id: string;
      to_warehouse_id: string;
      catalog_item_id: string;
      variant_id?: string | null;
      quantity: number;
      reason?: string | null;
      reference_type?: string | null;
      reference_id?: string | null;
    },
    idempotencyKey: string,
    ctx?: RequestContext,
  ): Promise<TransferMovementsResult> {
    return http.requestData<TransferMovementsResult>('POST', '/v1/movements/transfer', {
      body,
      ctx,
      extraHeaders: { 'Idempotency-Key': idempotencyKey },
    });
  },

  listMovements(
    query: {
      warehouse_id?: string;
      catalog_item_id?: string;
      variant_id?: string;
      movement_type?: InventoryMovementType;
      page?: number;
      limit?: number;
    },
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<StockMovement>> {
    return http.request<PaginatedApiResponse<StockMovement>>('GET', '/v1/movements', {
      query,
      ctx,
    });
  },

  searchMovements(
    body: Criteria,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<StockMovement>> {
    return http.request<PaginatedApiResponse<StockMovement>>('POST', '/v1/movements/search', {
      body,
      ctx,
    });
  },

  // Reservations
  listReservations(
    query: {
      warehouse_id?: string;
      catalog_item_id?: string;
      variant_id?: string;
      status?: InventoryReservationStatus;
      page?: number;
      limit?: number;
    },
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<StockReservation>> {
    return http.request<PaginatedApiResponse<StockReservation>>('GET', '/v1/reservations', {
      query,
      ctx,
    });
  },

  createReservation(
    body: {
      warehouse_id: string;
      catalog_item_id: string;
      variant_id?: string | null;
      quantity: number;
      expires_at?: string;
      ttl_seconds?: number;
      reference_type?: string | null;
      reference_id?: string | null;
    },
    idempotencyKey: string,
    ctx?: RequestContext,
  ): Promise<StockReservation> {
    return http.requestData<StockReservation>('POST', '/v1/reservations', {
      body,
      ctx,
      extraHeaders: { 'Idempotency-Key': idempotencyKey },
    });
  },

  commitReservation(id: string, ctx?: RequestContext): Promise<StockReservation> {
    return http.requestData<StockReservation>(
      'POST',
      `/v1/reservations/${encodeURIComponent(id)}/commit`,
      { ctx },
    );
  },

  releaseReservation(
    id: string,
    reason?: string | null,
    ctx?: RequestContext,
  ): Promise<StockReservation> {
    return http.requestData<StockReservation>(
      'POST',
      `/v1/reservations/${encodeURIComponent(id)}/release`,
      { body: reason ? { reason } : {}, ctx },
    );
  },

  expireReservations(ctx?: RequestContext): Promise<ExpireReservationsResult> {
    return http.requestData<ExpireReservationsResult>('POST', '/v1/reservations/expire', { ctx });
  },
};
