import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import { IkedaValidationError, isModuleDisabledError } from '../errors.js';
import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';
import type { PaginatedResult, RequestOptions } from '../types/core.js';
import type {
  CreateMovementInput,
  CreateReservationInput,
  CreateTransferInput,
  GetStockBatchInput,
  GetStockBatchOptions,
  GetStockSummaryParams,
  IdempotentInventoryOptions,
  ListStockParams,
  ReleaseReservationInput,
  SearchStockInput,
  StockBatchItemResult,
  StockLevel,
  StockMovement,
  StockReservation,
  StockSummary,
  TransferMovementsResult,
  Warehouse,
} from '../types/inventory.js';

const MAX_BATCH_STOCK_ITEMS = 200;
const MAX_IDEMPOTENCY_KEY_LEN = 255;
const MAX_TRANSFER_IDEMPOTENCY_KEY_LEN = 250;

function assertIdempotencyKey(raw: string | undefined, maxLen: number): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new IkedaValidationError(
      `options.idempotencyKey is required and must be between 1 and ${maxLen} characters`,
      {
        field: 'idempotencyKey',
        code: 'INVALID_IDEMPOTENCY_KEY',
      },
    );
  }
  return trimmed;
}

export class InventoryModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Batch stock availability lookup for live storefronts (`POST /v1/stock/batch`, max 200 items).
   *
   * Supports optional graceful degradation (`onModuleDisabled: 'return-empty'`) when the
   * tenant's `inventory` module is disabled (`403 MODULE_DISABLED`).
   */
  public async getStockBatch(
    input: GetStockBatchInput,
    options?: GetStockBatchOptions,
  ): Promise<StockBatchItemResult[]> {
    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > MAX_BATCH_STOCK_ITEMS) {
      throw new IkedaValidationError(
        `input.items must contain between 1 and ${MAX_BATCH_STOCK_ITEMS} entries`,
        {
          field: 'items',
          code: 'INVALID_BATCH_SIZE',
        },
      );
    }

    const warehouseId =
      input.warehouse_id !== undefined && input.warehouse_id !== null
        ? assertUuid(input.warehouse_id, 'warehouse_id')
        : undefined;

    const normalizedItems = input.items.map((item, idx) => ({
      catalog_item_id: assertUuid(item.catalog_item_id, `items[${idx}].catalog_item_id`),
      variant_id:
        item.variant_id !== undefined && item.variant_id !== null
          ? assertUuid(item.variant_id, `items[${idx}].variant_id`)
          : null,
    }));

    try {
      const result = await this.http.requestData<StockBatchItemResult[]>({
        service: 'inventory',
        method: 'POST',
        path: '/v1/stock/batch',
        body: {
          ...(warehouseId !== undefined ? { warehouse_id: warehouseId } : {}),
          items: normalizedItems,
        },
        options,
      });
      return result.data;
    } catch (err) {
      if (options?.onModuleDisabled === 'return-empty' && isModuleDisabledError(err)) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Lists paginated stock levels (`GET /v1/stock`).
   */
  public async listStock(
    params?: ListStockParams,
    options?: RequestOptions,
  ): Promise<PaginatedResult<StockLevel>> {
    const warehouseId =
      params?.warehouse_id !== undefined
        ? assertUuid(params.warehouse_id, 'warehouse_id')
        : undefined;
    const catalogItemId =
      params?.catalog_item_id !== undefined
        ? assertUuid(params.catalog_item_id, 'catalog_item_id')
        : undefined;
    const variantId =
      params?.variant_id !== undefined ? assertUuid(params.variant_id, 'variant_id') : undefined;

    return this.http.requestPaginated<StockLevel>({
      service: 'inventory',
      method: 'GET',
      path: '/v1/stock',
      query: {
        warehouse_id: warehouseId,
        catalog_item_id: catalogItemId,
        variant_id: variantId,
        low_stock_only: params?.low_stock_only,
        out_of_stock_only: params?.out_of_stock_only,
        page: params?.page,
        limit: params?.limit,
      },
      options,
    });
  }

  /**
   * Searches stock levels using `Criteria` and optional convenience filters (`POST /v1/stock/search`).
   */
  public async searchStock(
    input?: SearchStockInput | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<StockLevel>> {
    const isBuilder = input !== undefined && typeof (input as CriteriaBuilder).build === 'function';
    const body = isBuilder
      ? resolveCriteria(input as CriteriaBuilder)
      : {
          ...resolveCriteria(input as SearchStockInput | undefined),
          ...(input && 'warehouse_id' in input && input.warehouse_id
            ? { warehouse_id: assertUuid(input.warehouse_id, 'warehouse_id') }
            : {}),
          ...(input && 'catalog_item_id' in input && input.catalog_item_id
            ? { catalog_item_id: assertUuid(input.catalog_item_id, 'catalog_item_id') }
            : {}),
          ...(input && 'variant_id' in input && input.variant_id
            ? { variant_id: assertUuid(input.variant_id, 'variant_id') }
            : {}),
          ...(input && 'low_stock_only' in input && input.low_stock_only !== undefined
            ? { low_stock_only: input.low_stock_only }
            : {}),
          ...(input && 'out_of_stock_only' in input && input.out_of_stock_only !== undefined
            ? { out_of_stock_only: input.out_of_stock_only }
            : {}),
        };

    return this.http.requestPaginated<StockLevel>({
      service: 'inventory',
      method: 'POST',
      path: '/v1/stock/search',
      body,
      options,
    });
  }

  /**
   * Retrieves aggregated KPI metrics (`GET /v1/stock/summary`).
   */
  public async getSummary(
    params?: GetStockSummaryParams,
    options?: RequestOptions,
  ): Promise<StockSummary> {
    const warehouseId =
      params?.warehouse_id !== undefined
        ? assertUuid(params.warehouse_id, 'warehouse_id')
        : undefined;

    const result = await this.http.requestData<StockSummary>({
      service: 'inventory',
      method: 'GET',
      path: '/v1/stock/summary',
      query: { warehouse_id: warehouseId },
      options,
    });
    return result.data;
  }

  /**
   * Lists tenant warehouses (`GET /v1/warehouses`).
   */
  public async listWarehouses(options?: RequestOptions): Promise<Warehouse[]> {
    const result = await this.http.requestData<Warehouse[]>({
      service: 'inventory',
      method: 'GET',
      path: '/v1/warehouses',
      options,
    });
    return result.data;
  }

  /**
   * Records an `IN`, `OUT`, or `ADJUSTMENT` movement (`POST /v1/movements`) with mandatory `Idempotency-Key`.
   */
  public async createMovement(
    input: CreateMovementInput,
    options: IdempotentInventoryOptions,
  ): Promise<StockMovement> {
    const idempotencyKey = assertIdempotencyKey(options?.idempotencyKey, MAX_IDEMPOTENCY_KEY_LEN);
    const warehouseId = assertUuid(input.warehouse_id, 'warehouse_id');
    const catalogItemId = assertUuid(input.catalog_item_id, 'catalog_item_id');
    const variantId =
      input.variant_id !== undefined && input.variant_id !== null
        ? assertUuid(input.variant_id, 'variant_id')
        : null;

    if (!Number.isInteger(input.quantity) || input.quantity === 0) {
      throw new IkedaValidationError('input.quantity must be a non-zero integer', {
        field: 'quantity',
        code: 'INVALID_QUANTITY',
      });
    }

    const result = await this.http.requestData<StockMovement>({
      service: 'inventory',
      method: 'POST',
      path: '/v1/movements',
      body: {
        ...input,
        warehouse_id: warehouseId,
        catalog_item_id: catalogItemId,
        variant_id: variantId,
      },
      options: {
        ...options,
        idempotencyKey,
      },
    });
    return result.data;
  }

  /**
   * Atomically transfers stock between two warehouses (`POST /v1/movements/transfer`) with mandatory `Idempotency-Key`.
   */
  public async createTransfer(
    input: CreateTransferInput,
    options: IdempotentInventoryOptions,
  ): Promise<TransferMovementsResult> {
    const idempotencyKey = assertIdempotencyKey(
      options?.idempotencyKey,
      MAX_TRANSFER_IDEMPOTENCY_KEY_LEN,
    );
    const fromWarehouseId = assertUuid(input.from_warehouse_id, 'from_warehouse_id');
    const toWarehouseId = assertUuid(input.to_warehouse_id, 'to_warehouse_id');
    const catalogItemId = assertUuid(input.catalog_item_id, 'catalog_item_id');
    const variantId =
      input.variant_id !== undefined && input.variant_id !== null
        ? assertUuid(input.variant_id, 'variant_id')
        : null;

    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new IkedaValidationError('input.quantity must be a positive integer', {
        field: 'quantity',
        code: 'INVALID_QUANTITY',
      });
    }

    const result = await this.http.requestData<TransferMovementsResult>({
      service: 'inventory',
      method: 'POST',
      path: '/v1/movements/transfer',
      body: {
        ...input,
        from_warehouse_id: fromWarehouseId,
        to_warehouse_id: toWarehouseId,
        catalog_item_id: catalogItemId,
        variant_id: variantId,
      },
      options: {
        ...options,
        idempotencyKey,
      },
    });
    return result.data;
  }

  /**
   * Creates a temporary TTL stock reservation (`POST /v1/reservations`) with mandatory `Idempotency-Key`.
   */
  public async createReservation(
    input: CreateReservationInput,
    options: IdempotentInventoryOptions,
  ): Promise<StockReservation> {
    const idempotencyKey = assertIdempotencyKey(options?.idempotencyKey, MAX_IDEMPOTENCY_KEY_LEN);
    const warehouseId = assertUuid(input.warehouse_id, 'warehouse_id');
    const catalogItemId = assertUuid(input.catalog_item_id, 'catalog_item_id');
    const variantId =
      input.variant_id !== undefined && input.variant_id !== null
        ? assertUuid(input.variant_id, 'variant_id')
        : null;

    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new IkedaValidationError('input.quantity must be a positive integer', {
        field: 'quantity',
        code: 'INVALID_QUANTITY',
      });
    }

    const result = await this.http.requestData<StockReservation>({
      service: 'inventory',
      method: 'POST',
      path: '/v1/reservations',
      body: {
        ...input,
        warehouse_id: warehouseId,
        catalog_item_id: catalogItemId,
        variant_id: variantId,
      },
      options: {
        ...options,
        idempotencyKey,
      },
    });
    return result.data;
  }

  /**
   * Commits an `ACTIVE` stock reservation (`POST /v1/reservations/{id}/commit`).
   */
  public async commitReservation(
    reservationId: string,
    options?: RequestOptions,
  ): Promise<StockReservation> {
    const validId = assertUuid(reservationId, 'reservationId');
    const result = await this.http.requestData<StockReservation>({
      service: 'inventory',
      method: 'POST',
      path: `/v1/reservations/${encodePathSegment(validId, 'reservationId')}/commit`,
      options,
    });
    return result.data;
  }

  /**
   * Releases an `ACTIVE` stock reservation (`POST /v1/reservations/{id}/release`).
   */
  public async releaseReservation(
    reservationId: string,
    input?: ReleaseReservationInput,
    options?: RequestOptions,
  ): Promise<StockReservation> {
    const validId = assertUuid(reservationId, 'reservationId');
    const result = await this.http.requestData<StockReservation>({
      service: 'inventory',
      method: 'POST',
      path: `/v1/reservations/${encodePathSegment(validId, 'reservationId')}/release`,
      body: input,
      options,
    });
    return result.data;
  }
}
