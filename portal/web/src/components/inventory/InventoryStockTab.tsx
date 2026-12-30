import {
  ArrowLeftRight,
  Boxes,
  Minus,
  Plus,
  Settings2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useMemo } from 'react';
import type { CatalogItem, StockLevel, Warehouse } from '../../types/api';
import { Button, DataTable, Select, StatusBadge, type DataTableColumn } from '../../ui';
import { InventoryItemCell } from './inventoryHelpers';

export type StockQuickFilter = 'all' | 'low' | 'out';

export interface InventoryStockTabProps {
  items: StockLevel[];
  loading: boolean;
  page: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  warehouses: Warehouse[];
  selectedWarehouseId: string;
  onSelectWarehouse: (warehouseId: string) => void;
  quickFilter: StockQuickFilter;
  onQuickFilterChange: (filter: StockQuickFilter) => void;
  focusedCatalogItem: CatalogItem | null;
  onClearFocusedCatalogItem: () => void;
  canWrite: boolean;
  canManage: boolean;
  onOpenMovement: (mode: 'IN' | 'OUT' | 'ADJUSTMENT' | 'TRANSFER', stock?: StockLevel | null) => void;
  onOpenSettings: (stock: StockLevel) => void;
}

export function InventoryStockTab({
  items,
  loading,
  page,
  totalPages,
  totalItems,
  onPageChange,
  warehouses,
  selectedWarehouseId,
  onSelectWarehouse,
  quickFilter,
  onQuickFilterChange,
  focusedCatalogItem,
  onClearFocusedCatalogItem,
  canWrite,
  canManage,
  onOpenMovement,
  onOpenSettings,
}: InventoryStockTabProps) {
  const warehouseMap = useMemo(
    () => new Map(warehouses.map((w) => [w.id, w])),
    [warehouses],
  );
  const activeWarehousesCount = useMemo(
    () => warehouses.filter((w) => w.is_active).length,
    [warehouses],
  );

  const columns = useMemo<DataTableColumn<StockLevel>[]>(
    () => [
      {
        key: 'product',
        header: 'Producto',
        render: (row) => (
          <InventoryItemCell
            catalogItemId={row.catalog_item_id}
            variantId={row.variant_id}
            snapshot={row.catalog_item}
          />
        ),
      },
      {
        key: 'warehouse',
        header: 'Bodega',
        hideOnMobile: true,
        render: (row) => {
          const wh = warehouseMap.get(row.warehouse_id);
          return (
            <div className="stack-xs">
              <span className="text-sm font-medium">{wh?.name ?? 'Bodega'}</span>
              {wh && <code className="platform-slug-code">{wh.code}</code>}
            </div>
          );
        },
      },
      {
        key: 'available',
        header: 'Disponible',
        align: 'right',
        sortable: true,
        sortValue: (r) => r.available,
        render: (row) => {
          const isOut = !row.allow_backorder && row.available <= 0;
          const isLow = row.reorder_point > 0 && row.available > 0 && row.available <= row.reorder_point;
          const tone = isOut ? 'red' : isLow ? 'amber' : 'emerald';
          return (
            <div className="inventory-available-cell">
              <span className={`inventory-available-num is-${tone}`}>{row.available}</span>
              {row.allow_backorder && <StatusBadge label="Backorder" tone="blue" />}
              {!row.allow_backorder && isOut && <StatusBadge label="Sin stock" tone="red" />}
              {isLow && <StatusBadge label="Stock bajo" tone="amber" />}
            </div>
          );
        },
      },
      {
        key: 'reserved',
        header: 'Reservado',
        align: 'right',
        hideOnMobile: true,
        sortable: true,
        sortValue: (r) => r.reserved,
        render: (row) => (
          <span className={row.reserved > 0 ? 'font-semibold text-sm' : 'text-sm text-muted'}>
            {row.reserved}
          </span>
        ),
      },
      {
        key: 'on_hand',
        header: 'Físico',
        align: 'right',
        hideOnMobile: true,
        sortable: true,
        sortValue: (r) => r.on_hand,
        render: (row) => <span className="text-sm">{row.on_hand}</span>,
      },
      ...(canWrite || canManage
        ? [
            {
              key: 'actions',
              header: 'Acciones',
              align: 'right' as const,
              render: (row: StockLevel) => (
                <div className="inventory-stock-actions">
                  {canWrite && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus size={14} />}
                        onClick={() => onOpenMovement('IN', row)}
                        aria-label="Registrar entrada"
                        title="Registrar entrada"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Minus size={14} />}
                        onClick={() => onOpenMovement('OUT', row)}
                        aria-label="Registrar salida"
                        title="Registrar salida"
                      />
                    </>
                  )}
                  {canManage && (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<SlidersHorizontal size={14} />}
                        onClick={() => onOpenMovement('ADJUSTMENT', row)}
                        aria-label="Ajustar saldo manualmente"
                        title="Ajustar saldo manualmente"
                      />
                      {activeWarehousesCount >= 2 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<ArrowLeftRight size={14} />}
                          onClick={() => onOpenMovement('TRANSFER', row)}
                          aria-label="Transferir entre bodegas"
                          title="Transferir a otra bodega"
                        />
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Settings2 size={14} />}
                        onClick={() => onOpenSettings(row)}
                        aria-label="Configurar punto de reposición y backorder"
                        title="Configurar umbral y backorder"
                      />
                    </>
                  )}
                </div>
              ),
            },
          ]
        : []),
    ],
    [
      warehouseMap,
      canWrite,
      canManage,
      activeWarehousesCount,
      onOpenMovement,
      onOpenSettings,
    ],
  );

  return (
    <div className="stack-md inventory-stock-tab">
      {focusedCatalogItem && (
        <div className="alert-banner alert-banner-info" role="status">
          <div className="alert-banner-body row-between row-wrap">
            <span>
              Filtrando inventario para <strong>{focusedCatalogItem.name}</strong>
              {focusedCatalogItem.sku ? ` (${focusedCatalogItem.sku})` : ''}.
            </span>
            <div className="row-xs row-wrap">
              {canWrite && warehouses.some((w) => w.is_active) && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus size={13} />}
                  onClick={() => onOpenMovement('IN', null)}
                >
                  Registrar entrada
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon={<X size={13} />}
                onClick={onClearFocusedCatalogItem}
              >
                Quitar filtro
              </Button>
            </div>
          </div>
        </div>
      )}

      <DataTable
        columns={columns}
        data={items}
        rowKey={(r) => r.id}
        isLoading={loading}
        page={page}
        totalPages={totalPages}
        total={totalItems}
        onPageChange={onPageChange}
        emptyTitle="Sin registros de stock"
        emptyDescription={
          warehouses.length === 0
            ? 'Crea una bodega primero para comenzar a registrar entradas de inventario.'
            : 'Registra una entrada de stock para comenzar a monitorear tus productos.'
        }
        emptyIcon={<Boxes size={32} />}
        emptyAction={
          canWrite && warehouses.some((w) => w.is_active) ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => onOpenMovement('IN', null)}
            >
              Registrar entrada
            </Button>
          ) : undefined
        }
        toolbar={
          <div className="inventory-toolbar row-wrap">
            <div className="inventory-warehouse-select">
              <Select
                aria-label="Filtrar por bodega"
                value={selectedWarehouseId}
                onChange={(e) => onSelectWarehouse(e.target.value)}
              >
                <option value="">Todas las bodegas</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code})
                  </option>
                ))}
              </Select>
            </div>

            <div className="row-xs row-wrap" role="group" aria-label="Filtros rápidos de stock">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'low', label: 'Stock bajo' },
                  { id: 'out', label: 'Sin stock' },
                ] as Array<{ id: StockQuickFilter; label: string }>
              ).map((opt) => (
                <Button
                  key={opt.id}
                  type="button"
                  size="sm"
                  variant={quickFilter === opt.id ? 'primary' : 'secondary'}
                  onClick={() => onQuickFilterChange(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>
        }
      />
    </div>
  );
}
