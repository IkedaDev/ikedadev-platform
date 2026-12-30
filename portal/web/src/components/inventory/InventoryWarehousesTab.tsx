import { Pencil, Plus, Trash2, Warehouse as WarehouseIcon } from 'lucide-react';
import { useMemo } from 'react';
import type { Warehouse } from '../../types/api';
import { Button, DataTable, StatusBadge, formatDateTime, type DataTableColumn } from '../../ui';

export interface InventoryWarehousesTabProps {
  warehouses: Warehouse[];
  loading: boolean;
  busyWarehouseId: string | null;
  onCreateWarehouse: () => void;
  onEditWarehouse: (warehouse: Warehouse) => void;
  onDeleteWarehouse: (warehouse: Warehouse) => void;
}

export function InventoryWarehousesTab({
  warehouses,
  loading,
  busyWarehouseId,
  onCreateWarehouse,
  onEditWarehouse,
  onDeleteWarehouse,
}: InventoryWarehousesTabProps) {
  const columns = useMemo<DataTableColumn<Warehouse>[]>(
    () => [
      {
        key: 'name',
        header: 'Bodega',
        sortable: true,
        sortValue: (w) => w.name,
        render: (w) => (
          <div className="stack-xs">
            <div className="row-xs row-wrap">
              <span className="font-semibold">{w.name}</span>
              {w.is_default && <StatusBadge label="Principal" tone="blue" />}
            </div>
            <code className="platform-slug-code">{w.code}</code>
          </div>
        ),
      },
      {
        key: 'status',
        header: 'Estado',
        render: (w) => (
          <StatusBadge
            label={w.is_active ? 'Activa' : 'Inactiva'}
            tone={w.is_active ? 'emerald' : 'gray'}
          />
        ),
      },
      {
        key: 'created_at',
        header: 'Creación',
        hideOnMobile: true,
        render: (w) => <span className="text-sm text-muted">{formatDateTime(w.created_at)}</span>,
      },
      {
        key: 'actions',
        header: 'Acciones',
        align: 'right',
        render: (w) => (
          <div className="row-end">
            <Button
              variant="secondary"
              size="sm"
              icon={<Pencil size={13} />}
              onClick={() => onEditWarehouse(w)}
              aria-label={`Editar bodega ${w.name}`}
              title="Editar bodega"
            />
            <Button
              variant="danger"
              size="sm"
              icon={<Trash2 size={13} />}
              disabled={busyWarehouseId === w.id}
              isLoading={busyWarehouseId === w.id}
              onClick={() => onDeleteWarehouse(w)}
              aria-label={`Eliminar bodega ${w.name}`}
              title="Eliminar bodega"
            />
          </div>
        ),
      },
    ],
    [busyWarehouseId, onEditWarehouse, onDeleteWarehouse],
  );

  return (
    <DataTable
      columns={columns}
      data={warehouses}
      rowKey={(w) => w.id}
      isLoading={loading}
      emptyTitle="Sin bodegas configuradas"
      emptyDescription="Crea tu primera bodega (ej. Bodega Central) para comenzar a gestionar stock."
      emptyIcon={<WarehouseIcon size={32} />}
      emptyAction={
        <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={onCreateWarehouse}>
          Nueva bodega
        </Button>
      }
      toolbar={
        <div className="row-end">
          <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={onCreateWarehouse}>
            Nueva bodega
          </Button>
        </div>
      }
    />
  );
}
