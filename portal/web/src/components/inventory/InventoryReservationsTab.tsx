import { CheckCircle2, Clock, RotateCcw } from 'lucide-react';
import { useMemo } from 'react';
import type { InventoryReservationStatus, StockReservation, Warehouse } from '../../types/api';
import {
  Button,
  DataTable,
  Select,
  StatusBadge,
  formatDateTime,
  type DataTableColumn,
} from '../../ui';
import {
  InventoryItemCell,
  RESERVATION_STATUS_LABELS,
  formatTimeRemaining,
} from './inventoryHelpers';

export interface InventoryReservationsTabProps {
  reservations: StockReservation[];
  loading: boolean;
  page: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  warehouses: Warehouse[];
  selectedWarehouseId: string;
  onSelectWarehouse: (warehouseId: string) => void;
  statusFilter: '' | InventoryReservationStatus;
  onStatusFilterChange: (status: '' | InventoryReservationStatus) => void;
  canWrite: boolean;
  busyReservationId: string | null;
  onCommitReservation: (res: StockReservation) => void;
  onReleaseReservation: (res: StockReservation) => void;
}

export function InventoryReservationsTab({
  reservations,
  loading,
  page,
  totalPages,
  totalItems,
  onPageChange,
  warehouses,
  selectedWarehouseId,
  onSelectWarehouse,
  statusFilter,
  onStatusFilterChange,
  canWrite,
  busyReservationId,
  onCommitReservation,
  onReleaseReservation,
}: InventoryReservationsTabProps) {
  const warehouseMap = useMemo(
    () => new Map(warehouses.map((w) => [w.id, w])),
    [warehouses],
  );

  const columns = useMemo<DataTableColumn<StockReservation>[]>(
    () => [
      {
        key: 'item',
        header: 'Producto',
        render: (r) => (
          <InventoryItemCell
            catalogItemId={r.catalog_item_id}
            variantId={r.variant_id}
            snapshot={r.catalog_item}
          />
        ),
      },
      {
        key: 'warehouse',
        header: 'Bodega',
        hideOnMobile: true,
        render: (r) => {
          const wh = warehouseMap.get(r.warehouse_id);
          return <span className="text-sm">{wh ? `${wh.name} (${wh.code})` : '—'}</span>;
        },
      },
      {
        key: 'quantity',
        header: 'Cantidad',
        align: 'right',
        render: (r) => <strong className="text-sm">{r.quantity}</strong>,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (r) => {
          const tone =
            r.status === 'ACTIVE'
              ? 'amber'
              : r.status === 'COMMITTED'
                ? 'emerald'
                : r.status === 'RELEASED'
                  ? 'blue'
                  : 'gray';
          return <StatusBadge label={RESERVATION_STATUS_LABELS[r.status]} tone={tone} />;
        },
      },
      {
        key: 'expires_at',
        header: 'Expiración',
        render: (r) => {
          if (r.status !== 'ACTIVE') {
            return <span className="text-xs text-muted">{formatDateTime(r.expires_at)}</span>;
          }
          const rem = formatTimeRemaining(r.expires_at);
          return (
            <div className="stack-xs">
              <StatusBadge label={rem.label} tone={rem.expired ? 'red' : 'amber'} />
              <span className="text-xs text-muted">{formatDateTime(r.expires_at)}</span>
            </div>
          );
        },
      },
      ...(canWrite
        ? [
            {
              key: 'actions',
              header: 'Acciones',
              align: 'right' as const,
              render: (r: StockReservation) =>
                r.status === 'ACTIVE' ? (
                  <div className="row-end row-wrap">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<CheckCircle2 size={13} />}
                      disabled={busyReservationId === r.id}
                      isLoading={busyReservationId === r.id}
                      onClick={() => onCommitReservation(r)}
                    >
                      Confirmar
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw size={13} />}
                      disabled={busyReservationId === r.id}
                      onClick={() => onReleaseReservation(r)}
                    >
                      Liberar
                    </Button>
                  </div>
                ) : (
                  <span className="text-xs text-muted">—</span>
                ),
            },
          ]
        : []),
    ],
    [
      warehouseMap,
      canWrite,
      busyReservationId,
      onCommitReservation,
      onReleaseReservation,
    ],
  );

  return (
    <DataTable
      columns={columns}
      data={reservations}
      rowKey={(r) => r.id}
      isLoading={loading}
      page={page}
      totalPages={totalPages}
      total={totalItems}
      onPageChange={onPageChange}
      emptyTitle="No hay reservas en este estado"
      emptyDescription="Las reservas temporales bloquean stock disponible hasta confirmarse, liberarse o vencer su TTL."
      emptyIcon={<Clock size={32} />}
      toolbar={
        <div className="inventory-toolbar row-wrap">
          <div className="inventory-warehouse-select">
            <Select
              aria-label="Filtrar reservas por bodega"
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

          <div className="row-xs row-wrap" role="group" aria-label="Filtrar reservas por estado">
            {(
              [
                { id: 'ACTIVE', label: 'Activas' },
                { id: '', label: 'Todas' },
                { id: 'COMMITTED', label: 'Confirmadas' },
                { id: 'RELEASED', label: 'Liberadas' },
                { id: 'EXPIRED', label: 'Expiradas' },
              ] as Array<{ id: '' | InventoryReservationStatus; label: string }>
            ).map((opt) => (
              <Button
                key={opt.id || 'all'}
                type="button"
                size="sm"
                variant={statusFilter === opt.id ? 'primary' : 'secondary'}
                onClick={() => onStatusFilterChange(opt.id)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        </div>
      }
    />
  );
}
