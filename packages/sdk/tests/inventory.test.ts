import { describe, expect, it, vi } from 'vitest';
import {
  createIkedaClient,
  criteria,
  IkedaApiError,
  IkedaValidationError,
  isModuleDisabledError,
} from '../src/index.js';

const WH_ID = '11111111-1111-4111-8111-111111111111';
const WH_TO_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const RES_ID = '44444444-4444-4444-8444-444444444444';

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
}

describe('InventoryModule', () => {
  it('supports getStockBatch in monolith mode with graceful MODULE_DISABLED fallback', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [
            {
              catalog_item_id: ITEM_ID,
              variant_id: null,
              warehouse_id: WH_ID,
              on_hand: 10,
              reserved: 2,
              available: 8,
              allow_backorder: false,
              in_stock: true,
            },
          ],
          timestamp: '2026-12-28T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            code: 'MODULE_DISABLED',
            message: "Module 'inventory' is disabled for this tenant",
            data: null,
            timestamp: '2026-12-28T00:00:00Z',
          },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            code: 'MODULE_DISABLED',
            message: "Module 'inventory' is disabled for this tenant",
            data: null,
            timestamp: '2026-12-28T00:00:00Z',
          },
          { status: 403 },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.kropy.cl' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test_inventory_key' },
      retry: false,
      fetch: fetchMock,
    });

    const batch = await client.inventory.getStockBatch({
      warehouse_id: WH_ID,
      items: [{ catalog_item_id: ITEM_ID }],
    });
    expect(batch).toHaveLength(1);
    expect(batch[0]?.available).toBe(8);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.kropy.cl/inventory/v1/stock/batch');

    // Default throws IkedaApiError recognized by isModuleDisabledError
    await expect(
      client.inventory.getStockBatch({ items: [{ catalog_item_id: ITEM_ID }] }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof IkedaApiError && isModuleDisabledError(err),
    );

    // Graceful degradation returns empty array
    const degraded = await client.inventory.getStockBatch(
      { items: [{ catalog_item_id: ITEM_ID }] },
      { onModuleDisabled: 'return-empty' },
    );
    expect(degraded).toEqual([]);
  });

  it('validates batch size limits and mandatory Idempotency-Key', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.kropy.cl' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test_inventory_key' },
      retry: false,
      fetch: fetchMock,
    });

    await expect(client.inventory.getStockBatch({ items: [] })).rejects.toBeInstanceOf(
      IkedaValidationError,
    );

    const tooMany = Array.from({ length: 201 }, () => ({ catalog_item_id: ITEM_ID }));
    await expect(client.inventory.getStockBatch({ items: tooMany })).rejects.toBeInstanceOf(
      IkedaValidationError,
    );

    await expect(
      client.inventory.createMovement(
        {
          warehouse_id: WH_ID,
          catalog_item_id: ITEM_ID,
          movement_type: 'IN',
          quantity: 5,
        },
        { idempotencyKey: '   ' },
      ),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    await expect(
      client.inventory.createReservation(
        {
          warehouse_id: WH_ID,
          catalog_item_id: ITEM_ID,
          quantity: 2,
          ttl_seconds: 600,
        },
        { idempotencyKey: '' },
      ),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports listStock, searchStock, getSummary, listWarehouses, movements, transfer, and reservations', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: 20,
            total_items: 0,
            total_pages: 0,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: '2026-12-28T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: 10,
            total_items: 0,
            total_pages: 0,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: '2026-12-28T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            tracked_items: 12,
            low_stock_count: 3,
            out_of_stock_count: 1,
            total_reserved_units: 7,
          },
          timestamp: '2026-12-28T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [
            {
              id: WH_ID,
              tenant_id: WH_ID,
              name: 'Principal',
              code: 'MAIN',
              is_default: true,
              is_active: true,
              metadata: {},
              created_at: '2026-12-28T00:00:00Z',
              updated_at: '2026-12-28T00:00:00Z',
              deleted_at: null,
            },
          ],
          timestamp: '2026-12-28T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: true,
            data: {
              id: ITEM_ID,
              tenant_id: WH_ID,
              warehouse_id: WH_ID,
              catalog_item_id: ITEM_ID,
              variant_id: null,
              movement_type: 'IN',
              quantity_delta: 10,
              balance_after: 10,
              reason: 'Restock',
              reference_type: null,
              reference_id: null,
              actor_id: null,
              idempotency_key: 'mov-key-1',
              created_at: '2026-12-28T00:00:00Z',
            },
            timestamp: '2026-12-28T00:00:00Z',
          },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: true,
            data: {
              out_movement: {
                id: ITEM_ID,
                tenant_id: WH_ID,
                warehouse_id: WH_ID,
                catalog_item_id: ITEM_ID,
                variant_id: null,
                movement_type: 'TRANSFER_OUT',
                quantity_delta: -3,
                balance_after: 7,
                reason: 'Rebalance',
                reference_type: null,
                reference_id: null,
                actor_id: null,
                idempotency_key: 'tr-key-1:out',
                created_at: '2026-12-28T00:00:00Z',
              },
              in_movement: {
                id: RES_ID,
                tenant_id: WH_ID,
                warehouse_id: WH_TO_ID,
                catalog_item_id: ITEM_ID,
                variant_id: null,
                movement_type: 'TRANSFER_IN',
                quantity_delta: 3,
                balance_after: 3,
                reason: 'Rebalance',
                reference_type: null,
                reference_id: null,
                actor_id: null,
                idempotency_key: 'tr-key-1:in',
                created_at: '2026-12-28T00:00:00Z',
              },
            },
            timestamp: '2026-12-28T00:00:00Z',
          },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: true,
            data: {
              id: RES_ID,
              tenant_id: WH_ID,
              warehouse_id: WH_ID,
              catalog_item_id: ITEM_ID,
              variant_id: null,
              quantity: 2,
              status: 'ACTIVE',
              reference_type: 'CART',
              reference_id: null,
              idempotency_key: 'res-key-1',
              expires_at: '2026-12-28T00:15:00Z',
              created_at: '2026-12-28T00:00:00Z',
              updated_at: '2026-12-28T00:00:00Z',
            },
            timestamp: '2026-12-28T00:00:00Z',
          },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            id: RES_ID,
            tenant_id: WH_ID,
            warehouse_id: WH_ID,
            catalog_item_id: ITEM_ID,
            variant_id: null,
            quantity: 2,
            status: 'COMMITTED',
            reference_type: 'CART',
            reference_id: null,
            idempotency_key: 'res-key-1',
            expires_at: '2026-12-28T00:15:00Z',
            created_at: '2026-12-28T00:00:00Z',
            updated_at: '2026-12-28T00:01:00Z',
          },
          timestamp: '2026-12-28T00:01:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            id: RES_ID,
            tenant_id: WH_ID,
            warehouse_id: WH_ID,
            catalog_item_id: ITEM_ID,
            variant_id: null,
            quantity: 2,
            status: 'RELEASED',
            reference_type: 'CART',
            reference_id: null,
            idempotency_key: 'res-key-1',
            expires_at: '2026-12-28T00:15:00Z',
            created_at: '2026-12-28T00:00:00Z',
            updated_at: '2026-12-28T00:02:00Z',
          },
          timestamp: '2026-12-28T00:02:00Z',
        }),
      );

    const client = createIkedaClient({
      routing: {
        mode: 'microservices',
        urls: { inventory: 'https://inventory.internal' },
      },
      auth: { type: 'apiKey', apiKey: 'ik_live_test_inventory_key' },
      retry: false,
      fetch: fetchMock,
    });

    await client.inventory.listStock({ warehouse_id: WH_ID, low_stock_only: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://inventory.internal/v1/stock?warehouse_id=${WH_ID}&low_stock_only=true`,
    );

    await client.inventory.searchStock(criteria().eq('warehouse_id', WH_ID).paginate(1, 10));
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://inventory.internal/v1/stock/search');

    const summary = await client.inventory.getSummary({ warehouse_id: WH_ID });
    expect(summary.tracked_items).toBe(12);

    const warehouses = await client.inventory.listWarehouses();
    expect(warehouses[0]?.code).toBe('MAIN');

    const mov = await client.inventory.createMovement(
      {
        warehouse_id: WH_ID,
        catalog_item_id: ITEM_ID,
        movement_type: 'IN',
        quantity: 10,
        reason: 'Restock',
      },
      { idempotencyKey: 'mov-key-1' },
    );
    expect(mov.balance_after).toBe(10);
    expect((fetchMock.mock.calls[4]?.[1]?.headers as Headers).get('Idempotency-Key')).toBe(
      'mov-key-1',
    );

    const tr = await client.inventory.createTransfer(
      {
        from_warehouse_id: WH_ID,
        to_warehouse_id: WH_TO_ID,
        catalog_item_id: ITEM_ID,
        quantity: 3,
        reason: 'Rebalance',
      },
      { idempotencyKey: 'tr-key-1' },
    );
    expect(tr.in_movement.balance_after).toBe(3);
    expect((fetchMock.mock.calls[5]?.[1]?.headers as Headers).get('Idempotency-Key')).toBe(
      'tr-key-1',
    );

    const res = await client.inventory.createReservation(
      {
        warehouse_id: WH_ID,
        catalog_item_id: ITEM_ID,
        quantity: 2,
        ttl_seconds: 900,
        reference_type: 'CART',
      },
      { idempotencyKey: 'res-key-1' },
    );
    expect(res.status).toBe('ACTIVE');
    expect((fetchMock.mock.calls[6]?.[1]?.headers as Headers).get('Idempotency-Key')).toBe(
      'res-key-1',
    );

    const committed = await client.inventory.commitReservation(RES_ID);
    expect(committed.status).toBe('COMMITTED');

    const released = await client.inventory.releaseReservation(RES_ID, { reason: 'Cancelled' });
    expect(released.status).toBe('RELEASED');
  });
});
