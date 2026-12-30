import { History } from 'lucide-react';
import { useMemo } from 'react';
import type { InventoryMovementType, StockMovement, Warehouse } from '../../types/api';
import { DataTable, Select, StatusBadge, formatDateTime, type DataTableColumn } from '../../ui';
import {
  InventoryItemCell,
  MOVEMENT_TYPE_LABELS,
  formatMovementDelta,
  getMovementChipClass,
} from './inventoryHelpers';

export interface InventoryMovementsTabProps {
  movements: StockMovement[];
  loading: boolean;
  page: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  warehouses: Warehouse[];
  selectedWarehouseId: string;
  onSelectWarehouse: (warehouseId: string) => void;
  movementTypeFilter: '' | InventoryMovementType;
  onMovementTypeChange: (type: '' | InventoryMovementType) => void;
}

export function InventoryMovementsTab({
  movements,
  loading,
  page,
  totalPages,
  totalItems,
  onPageChange,
  warehouses,
  selectedWarehouseId,
  onSelectWarehouse,
  movementTypeFilter,
  onMovementTypeChange,
}: InventoryMovementsTabProps) {
  const warehouseMap = useMemo(
    () => new Map(warehouses.map((w) => [w.id, w])),
    [warehouses],
  );

  const columns = useMemo<DataTableColumn<StockMovement>[]>(
    () => [
      {
        key: 'created_at',
        header: 'Fecha',
        render: (m) => (
          <span className="text-xs text-muted">{formatDateTime(m.created_at)}</span>
        ),
      },
      {
        key: 'item',
        header: 'Producto',
        render: (m) => (
          <InventoryItemCell
            catalogItemId={m.catalog_item_id}
            variantId={m.variant_id}
            snapshot={m.catalog_item}
          />
        ),
      },
      {
        key: 'warehouse',
        header: 'Bodega',
        hideOnMobile: true,
        render: (m) => {
          const wh = warehouseMap.get(m.warehouse_id);
          return <span className="text-sm">{wh ? `${wh.name} (${wh.code})` : '—'}</span>;
        },
      },
      {
        key: 'type',
        header: 'Movimiento',
        render: (m) => (
          <div className="row-xs row-wrap">
            <span className={getMovementChipClass(m.movement_type, m.quantity_delta)}>
              {formatMovementDelta(m.movement_type, m.quantity_delta)}
            </span>
            <StatusBadge label={MOVEMENT_TYPE_LABELS[m.movement_type]} tone="gray" />
          </div>
        ),
      },
      {
        key: 'balance_after',
        header: 'Saldo físico',
        align: 'right',
        hideOnMobile: true,
        render: (m) => <strong className="text-sm">{m.balance_after}</strong>,
      },
      {
        key: 'reason',
        header: 'Motivo / Referencia',
        hideOnMobile: true,
        render: (m) => (
          <div className="stack-xs min-w-0">
            <span className="text-sm">{m.reason ?? '—'}</span>
            {m.reference_type && (
              <span className="text-xs text-muted truncate">
                Ref: {m.reference_type}
                {m.reference_id ? ` · ${m.reference_id.slice(0, 8)}…` : ''}
              </span>
            )}
          </div>
        ),
      },
    ],
    [warehouseMap],
  );

  return (
    <DataTable
      columns={columns}
      data={movements}
      rowKey={(m) => m.id}
      isLoading={loading}
      page={page}
      totalPages={totalPages}
      total={totalItems}
      onPageChange={onPageChange}
      emptyTitle="Sin movimientos en el Kardex"
      emptyDescription="Cada entrada, salida, ajuste, transferencia y reserva queda registrada de forma inmutable aquí."
      emptyIcon={<History size={32} />}
      toolbar={
        <div className="inventory-toolbar row-wrap">
          <div className="inventory-warehouse-select">
            <Select
              aria-label="Filtrar movimientos por bodega"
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

          <div className="inventory-warehouse-select">
            <Select
              aria-label="Filtrar por tipo de movimiento"
              value={movementTypeFilter}
              onChange={(e) =>
                onMovementTypeChange(e.target.value as '' | InventoryMovementType)
              }
            >
              <option value="">Todos los tipos</option>
              <option value="IN">Entradas (IN)</option>
              <option value="OUT">Salidas (OUT)</option>
              <option value="ADJUSTMENT">Ajustes manuales</option>
              <option value="TRANSFER_IN">Transferencia entrada</option>
              <option value="TRANSFER_OUT">Transferencia salida</option>
              <option value="RESERVE">Reservas</option>
              <option value="RELEASE">Liberaciones</option>
              <option value="COMMIT">Confirmaciones</option>
            </Select>
          </div>
        </div>
      }
    />
  );
}
