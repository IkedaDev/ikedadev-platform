import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  canManageInventory,
  canReadCatalog,
  canReadInventory,
  canWriteInventory,
  forbiddenResponse,
  hasFeature,
} from '../auth/permissions.js';
import { catalogClient } from '../clients/catalogClient.js';
import type { RequestContext } from '../clients/http.js';
import { inventoryClient } from '../clients/inventoryClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type {
  CatalogItem,
  Criteria,
  InventoryCatalogItemSnapshot,
  InventoryMovementType,
  InventoryReservationStatus,
} from '../types/platform.js';
import { isValidUuid } from '../utils/validation.js';

const CATALOG_BATCH_MAX = 100;

const createWarehouseSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  code: z
    .string()
    .trim()
    .min(1, 'El código es obligatorio')
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'Solo letras, números, guiones y guion bajo'),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const updateWarehouseSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    code: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'Solo letras, números, guiones y guion bajo')
      .optional(),
    is_default: z.boolean().optional(),
    is_active: z.boolean().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.code !== undefined ||
      d.is_default !== undefined ||
      d.is_active !== undefined ||
      d.metadata !== undefined,
    { message: 'Debes indicar al menos un campo para actualizar la bodega.' },
  );

const updateStockSettingsSchema = z
  .object({
    reorder_point: z.coerce.number().int().min(0, 'El punto de reposición debe ser >= 0').optional(),
    allow_backorder: z.boolean().optional(),
  })
  .refine((d) => d.reorder_point !== undefined || d.allow_backorder !== undefined, {
    message: 'Debes indicar reorder_point o allow_backorder.',
  });

const batchStockSchema = z.object({
  warehouse_id: z.string().uuid('warehouse_id debe ser un UUID válido').optional().nullable(),
  items: z
    .array(
      z.object({
        catalog_item_id: z.string().uuid('catalog_item_id debe ser un UUID válido'),
        variant_id: z.string().uuid('variant_id debe ser un UUID válido').optional().nullable(),
      }),
    )
    .min(1, 'Debes enviar al menos 1 ítem')
    .max(200, 'Máximo 200 ítems por consulta batch'),
});

const recordMovementSchema = z
  .object({
    warehouse_id: z.string().uuid('warehouse_id inválido'),
    catalog_item_id: z.string().uuid('catalog_item_id inválido'),
    variant_id: z.string().uuid('variant_id inválido').optional().nullable(),
    movement_type: z.enum(['IN', 'OUT', 'ADJUSTMENT']),
    quantity: z.coerce.number().int('La cantidad debe ser un número entero'),
    reason: z.string().trim().max(255).optional().nullable(),
    reference_type: z.string().trim().max(64).optional().nullable(),
    reference_id: z.string().uuid('reference_id inválido').optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if ((data.movement_type === 'IN' || data.movement_type === 'OUT') && data.quantity <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: 'La cantidad para entradas y salidas debe ser mayor a 0',
      });
    }
    if (data.movement_type === 'ADJUSTMENT' && data.quantity === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: 'El ajuste no puede ser 0',
      });
    }
  });

const recordTransferSchema = z
  .object({
    from_warehouse_id: z.string().uuid('from_warehouse_id inválido'),
    to_warehouse_id: z.string().uuid('to_warehouse_id inválido'),
    catalog_item_id: z.string().uuid('catalog_item_id inválido'),
    variant_id: z.string().uuid('variant_id inválido').optional().nullable(),
    quantity: z.coerce.number().int('La cantidad debe ser un número entero').positive('La cantidad debe ser mayor a 0'),
    reason: z.string().trim().max(255).optional().nullable(),
    reference_type: z.string().trim().max(64).optional().nullable(),
    reference_id: z.string().uuid('reference_id inválido').optional().nullable(),
  })
  .refine((d) => d.from_warehouse_id !== d.to_warehouse_id, {
    path: ['to_warehouse_id'],
    message: 'La bodega de origen y destino deben ser distintas',
  });

const createReservationSchema = z.object({
  warehouse_id: z.string().uuid('warehouse_id inválido'),
  catalog_item_id: z.string().uuid('catalog_item_id inválido'),
  variant_id: z.string().uuid('variant_id inválido').optional().nullable(),
  quantity: z.coerce.number().int().positive('La cantidad debe ser mayor a 0'),
  expires_at: z.string().datetime().optional(),
  ttl_seconds: z.coerce.number().int().min(1).max(30 * 24 * 60 * 60).optional(),
  reference_type: z.string().trim().max(64).optional().nullable(),
  reference_id: z.string().uuid('reference_id inválido').optional().nullable(),
});

const releaseReservationSchema = z.object({
  reason: z.string().trim().max(255).optional().nullable(),
});

const VALID_MOVEMENT_TYPES = new Set<InventoryMovementType>([
  'IN',
  'OUT',
  'ADJUSTMENT',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'RESERVE',
  'RELEASE',
  'COMMIT',
]);

const VALID_RESERVATION_STATUSES = new Set<InventoryReservationStatus>([
  'ACTIVE',
  'COMMITTED',
  'RELEASED',
  'EXPIRED',
]);

function invalidUuidResponse(c: Context, field: string) {
  return c.json(
    {
      success: false,
      code: 'VALIDATION_ERROR',
      message: `El identificador '${field}' no es un UUID válido.`,
    },
    422,
  );
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  return undefined;
}

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function resolveIdempotencyKey(c: Context, maxLen: number): string | null {
  const header = c.req.header('Idempotency-Key')?.trim();
  if (header === undefined) {
    return randomUUID();
  }
  if (header.length === 0 || header.length > maxLen) {
    return null;
  }
  return header;
}

/**
 * Enriches inventory records (stock levels, Kardex movements, reservations) with
 * product/variant metadata from `catalog-api` via `POST /v1/items/batch` (chunked at 100 max).
 * Degrades cleanly without failing whenever `features.catalog` is disabled, caller lacks
 * `catalog:read`, or `catalog-api` returns an error.
 */
async function enrichWithCatalog<T extends { catalog_item_id: string; variant_id: string | null }>(
  records: T[],
  ctx: RequestContext,
): Promise<Array<T & { catalog_item: InventoryCatalogItemSnapshot | null }>> {
  if (records.length === 0) {
    return [];
  }

  const catalogAllowed = hasFeature(ctx.features, 'catalog') && canReadCatalog(ctx.roles);
  if (!catalogAllowed) {
    return records.map((r) => ({ ...r, catalog_item: null }));
  }

  const uniqueIds = Array.from(new Set(records.map((r) => r.catalog_item_id).filter(Boolean)));
  const itemMap = new Map<string, CatalogItem>();

  try {
    for (let offset = 0; offset < uniqueIds.length; offset += CATALOG_BATCH_MAX) {
      const chunk = uniqueIds.slice(offset, offset + CATALOG_BATCH_MAX);
      const batch = await catalogClient.batchGetItems(chunk, ctx);
      for (const item of batch) {
        itemMap.set(item.id, item);
      }
    }
  } catch {
    // Graceful degradation: never break inventory views if catalog-api is temporarily unavailable
    return records.map((r) => ({ ...r, catalog_item: null }));
  }

  return records.map((record) => {
    const item = itemMap.get(record.catalog_item_id);
    if (!item) {
      return { ...record, catalog_item: null };
    }
    const variant =
      record.variant_id && Array.isArray(item.variants)
        ? item.variants.find((v) => v.id === record.variant_id) ?? null
        : null;

    return {
      ...record,
      catalog_item: {
        name: item.name,
        sku: item.sku ?? null,
        image_url: item.image_url ?? null,
        variant_name: variant?.name ?? null,
        variant_sku: variant?.sku ?? null,
        variant_image_url: variant?.image_url ?? null,
      },
    };
  });
}

export const inventoryRoutes = new Hono();

// ============================================================================
// Warehouses
// ============================================================================

inventoryRoutes.get('/warehouses', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar bodegas.');
  }
  const warehouses = await inventoryClient.listWarehouses(ctx);
  return c.json({ success: true, data: warehouses });
});

inventoryRoutes.post('/warehouses', async (c) => {
  const ctx = getCtx(c);
  if (!canManageInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador puede crear bodegas (permiso inventory:manage requerido).',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createWarehouseSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de bodega inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const created = await inventoryClient.createWarehouse(parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'inventory.warehouse.created',
      resource_type: 'warehouse',
      resource_id: created.id,
      properties: { code: created.code, name: created.name, is_default: created.is_default },
    },
    ctx,
  );
  return c.json({ success: true, data: created }, 201);
});

inventoryRoutes.patch('/warehouses/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador puede editar bodegas (permiso inventory:manage requerido).',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) return invalidUuidResponse(c, 'id');

  const raw = await c.req.json().catch(() => null);
  const parsed = updateWarehouseSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de bodega inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const updated = await inventoryClient.updateWarehouse(id, parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'inventory.warehouse.updated',
      resource_type: 'warehouse',
      resource_id: updated.id,
      properties: { code: updated.code, name: updated.name, is_active: updated.is_active },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

inventoryRoutes.delete('/warehouses/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canManageInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador puede eliminar bodegas (permiso inventory:manage requerido).',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) return invalidUuidResponse(c, 'id');

  await inventoryClient.deleteWarehouse(id, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'inventory.warehouse.deleted',
      resource_type: 'warehouse',
      resource_id: id,
    },
    ctx,
  );
  return c.body(null, 204);
});

// ============================================================================
// Stock Levels, Search, Summary, Batch & Settings
// ============================================================================

inventoryRoutes.get('/stock', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar el stock.');
  }

  const warehouseId = c.req.query('warehouse_id')?.trim() || undefined;
  const catalogItemId = c.req.query('catalog_item_id')?.trim() || undefined;
  const variantId = c.req.query('variant_id')?.trim() || undefined;
  if (warehouseId && !isValidUuid(warehouseId)) return invalidUuidResponse(c, 'warehouse_id');
  if (catalogItemId && !isValidUuid(catalogItemId)) return invalidUuidResponse(c, 'catalog_item_id');
  if (variantId && !isValidUuid(variantId)) return invalidUuidResponse(c, 'variant_id');

  const page = parsePositiveInt(c.req.query('page'), 1, 10_000);
  const limit = parsePositiveInt(c.req.query('limit'), 20, 100);
  const lowStockOnly = parseOptionalBool(c.req.query('low_stock_only'));
  const outOfStockOnly = parseOptionalBool(c.req.query('out_of_stock_only'));

  const result = await inventoryClient.listStock(
    {
      warehouse_id: warehouseId,
      catalog_item_id: catalogItemId,
      variant_id: variantId,
      low_stock_only: lowStockOnly,
      out_of_stock_only: outOfStockOnly,
      page,
      limit,
    },
    ctx,
  );
  const enriched = await enrichWithCatalog(result.data, ctx);
  return c.json({ ...result, data: enriched });
});

inventoryRoutes.post('/stock/search', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para buscar stock.');
  }
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (raw.warehouse_id && !isValidUuid(String(raw.warehouse_id))) {
    return invalidUuidResponse(c, 'warehouse_id');
  }
  if (raw.catalog_item_id && !isValidUuid(String(raw.catalog_item_id))) {
    return invalidUuidResponse(c, 'catalog_item_id');
  }
  if (raw.variant_id && !isValidUuid(String(raw.variant_id))) {
    return invalidUuidResponse(c, 'variant_id');
  }

  const result = await inventoryClient.searchStock(
    raw as Criteria & {
      warehouse_id?: string;
      catalog_item_id?: string;
      variant_id?: string;
      low_stock_only?: boolean;
      out_of_stock_only?: boolean;
    },
    ctx,
  );
  const enriched = await enrichWithCatalog(result.data, ctx);
  return c.json({ ...result, data: enriched });
});

inventoryRoutes.post('/stock/batch', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar disponibilidad.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = batchStockSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Consulta batch de stock inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await inventoryClient.batchStock(parsed.data, ctx);
  return c.json({ success: true, data });
});

inventoryRoutes.get('/stock/summary', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar el resumen.');
  }
  const warehouseId = c.req.query('warehouse_id')?.trim() || undefined;
  if (warehouseId && !isValidUuid(warehouseId)) return invalidUuidResponse(c, 'warehouse_id');

  const summary = await inventoryClient.getStockSummary(warehouseId, ctx);
  return c.json({ success: true, data: summary });
});

inventoryRoutes.patch('/stock/:id/settings', async (c) => {
  const ctx = getCtx(c);
  if (!canManageInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador puede configurar umbrales y backorder (inventory:manage requerido).',
    );
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) return invalidUuidResponse(c, 'id');

  const raw = await c.req.json().catch(() => null);
  const parsed = updateStockSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Configuración de stock inválida',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const updated = await inventoryClient.updateStockSettings(id, parsed.data, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'inventory.stock.settings_updated',
      resource_type: 'stock_level',
      resource_id: updated.id,
      properties: {
        warehouse_id: updated.warehouse_id,
        catalog_item_id: updated.catalog_item_id,
        reorder_point: updated.reorder_point,
        allow_backorder: updated.allow_backorder,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: updated });
});

// ============================================================================
// Movements (Append-Only Kardex) & Atomic Transfers
// ============================================================================

inventoryRoutes.get('/movements', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar el Kardex.');
  }
  const warehouseId = c.req.query('warehouse_id')?.trim() || undefined;
  const catalogItemId = c.req.query('catalog_item_id')?.trim() || undefined;
  const variantId = c.req.query('variant_id')?.trim() || undefined;
  const rawType = c.req.query('movement_type')?.trim().toUpperCase() || undefined;
  if (warehouseId && !isValidUuid(warehouseId)) return invalidUuidResponse(c, 'warehouse_id');
  if (catalogItemId && !isValidUuid(catalogItemId)) return invalidUuidResponse(c, 'catalog_item_id');
  if (variantId && !isValidUuid(variantId)) return invalidUuidResponse(c, 'variant_id');
  if (rawType && !VALID_MOVEMENT_TYPES.has(rawType as InventoryMovementType)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: `Tipo de movimiento inválido: '${rawType}'.`,
      },
      422,
    );
  }

  const page = parsePositiveInt(c.req.query('page'), 1, 10_000);
  const limit = parsePositiveInt(c.req.query('limit'), 25, 100);

  const result = await inventoryClient.listMovements(
    {
      warehouse_id: warehouseId,
      catalog_item_id: catalogItemId,
      variant_id: variantId,
      movement_type: rawType as InventoryMovementType | undefined,
      page,
      limit,
    },
    ctx,
  );
  const enriched = await enrichWithCatalog(result.data, ctx);
  return c.json({ ...result, data: enriched });
});

inventoryRoutes.post('/movements/search', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para buscar movimientos.');
  }
  const raw = (await c.req.json().catch(() => ({}))) as Criteria;
  const result = await inventoryClient.searchMovements(raw, ctx);
  const enriched = await enrichWithCatalog(result.data, ctx);
  return c.json({ ...result, data: enriched });
});

inventoryRoutes.post('/movements', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = recordMovementSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos del movimiento inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  if (parsed.data.movement_type === 'ADJUSTMENT') {
    if (!canManageInventory(ctx.roles)) {
      return forbiddenResponse(
        c,
        'Solo un administrador puede registrar ajustes manuales (inventory:manage requerido).',
      );
    }
  } else if (!canWriteInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere permiso inventory:write para registrar entradas o salidas de stock.',
    );
  }

  const idempotencyKey = resolveIdempotencyKey(c, 255);
  if (!idempotencyKey) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Header Idempotency-Key inválido (1..=255 caracteres).',
      },
      422,
    );
  }

  const movement = await inventoryClient.recordMovement(parsed.data, idempotencyKey, ctx);
  if (parsed.data.movement_type === 'ADJUSTMENT') {
    telemetryClient.emitAuditEventAsync(
      {
        event_name: 'inventory.movement.adjusted',
        resource_type: 'stock_movement',
        resource_id: movement.id,
        properties: {
          warehouse_id: movement.warehouse_id,
          catalog_item_id: movement.catalog_item_id,
          variant_id: movement.variant_id,
          quantity_delta: movement.quantity_delta,
          balance_after: movement.balance_after,
          reason: movement.reason,
        },
      },
      ctx,
    );
  }

  return c.json({ success: true, data: movement }, 201);
});

inventoryRoutes.post('/movements/transfer', async (c) => {
  const ctx = getCtx(c);
  if (!canManageInventory(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador puede realizar transferencias entre bodegas (inventory:manage requerido).',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = recordTransferSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de transferencia inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const idempotencyKey = resolveIdempotencyKey(c, 250);
  if (!idempotencyKey) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Header Idempotency-Key inválido (1..=250 caracteres).',
      },
      422,
    );
  }

  const result = await inventoryClient.recordTransfer(parsed.data, idempotencyKey, ctx);
  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'inventory.movement.transferred',
      resource_type: 'stock_movement',
      resource_id: result.out_movement.id,
      properties: {
        from_warehouse_id: parsed.data.from_warehouse_id,
        to_warehouse_id: parsed.data.to_warehouse_id,
        catalog_item_id: parsed.data.catalog_item_id,
        variant_id: parsed.data.variant_id ?? null,
        quantity: parsed.data.quantity,
        reason: parsed.data.reason ?? null,
      },
    },
    ctx,
  );
  return c.json({ success: true, data: result }, 201);
});

// ============================================================================
// Reservations
// ============================================================================

inventoryRoutes.get('/reservations', async (c) => {
  const ctx = getCtx(c);
  if (!canReadInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:read para consultar reservas.');
  }
  const warehouseId = c.req.query('warehouse_id')?.trim() || undefined;
  const catalogItemId = c.req.query('catalog_item_id')?.trim() || undefined;
  const variantId = c.req.query('variant_id')?.trim() || undefined;
  const rawStatus = c.req.query('status')?.trim().toUpperCase() || undefined;
  if (warehouseId && !isValidUuid(warehouseId)) return invalidUuidResponse(c, 'warehouse_id');
  if (catalogItemId && !isValidUuid(catalogItemId)) return invalidUuidResponse(c, 'catalog_item_id');
  if (variantId && !isValidUuid(variantId)) return invalidUuidResponse(c, 'variant_id');
  if (rawStatus && !VALID_RESERVATION_STATUSES.has(rawStatus as InventoryReservationStatus)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: `Estado de reserva inválido: '${rawStatus}'.`,
      },
      422,
    );
  }

  const page = parsePositiveInt(c.req.query('page'), 1, 10_000);
  const limit = parsePositiveInt(c.req.query('limit'), 25, 100);

  const result = await inventoryClient.listReservations(
    {
      warehouse_id: warehouseId,
      catalog_item_id: catalogItemId,
      variant_id: variantId,
      status: rawStatus as InventoryReservationStatus | undefined,
      page,
      limit,
    },
    ctx,
  );
  const enriched = await enrichWithCatalog(result.data, ctx);
  return c.json({ ...result, data: enriched });
});

inventoryRoutes.post('/reservations', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:write para crear reservas de stock.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createReservationSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de reserva de stock inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const idempotencyKey = resolveIdempotencyKey(c, 255);
  if (!idempotencyKey) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Header Idempotency-Key inválido (1..=255 caracteres).',
      },
      422,
    );
  }

  const reservation = await inventoryClient.createReservation(parsed.data, idempotencyKey, ctx);
  return c.json({ success: true, data: reservation }, 201);
});

inventoryRoutes.post('/reservations/expire', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:write para expirar reservas.');
  }
  const result = await inventoryClient.expireReservations(ctx);
  return c.json({ success: true, data: result });
});

inventoryRoutes.post('/reservations/:id/commit', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:write para confirmar reservas.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) return invalidUuidResponse(c, 'id');

  const committed = await inventoryClient.commitReservation(id, ctx);
  return c.json({ success: true, data: committed });
});

inventoryRoutes.post('/reservations/:id/release', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteInventory(ctx.roles)) {
    return forbiddenResponse(c, 'Se requiere permiso inventory:write para liberar reservas.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) return invalidUuidResponse(c, 'id');

  const raw = await c.req.json().catch(() => ({}));
  const parsed = releaseReservationSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Motivo de liberación inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const released = await inventoryClient.releaseReservation(id, parsed.data.reason, ctx);
  return c.json({ success: true, data: released });
});
