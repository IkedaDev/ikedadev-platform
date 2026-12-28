import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  Clock,
  History,
  PackageX,
  Plus,
  Warehouse as WarehouseIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { InventoryMovementsTab } from '../components/inventory/InventoryMovementsTab';
import { InventoryReservationsTab } from '../components/inventory/InventoryReservationsTab';
import {
  InventoryStockTab,
  type StockQuickFilter,
} from '../components/inventory/InventoryStockTab';
import { InventoryWarehousesTab } from '../components/inventory/InventoryWarehousesTab';
import {
  StockMovementDrawerForm,
  type MovementDrawerMode,
} from '../components/inventory/StockMovementDrawer';
import { StockSettingsDrawerForm } from '../components/inventory/StockSettingsDrawer';
import { WarehouseDrawerForm } from '../components/inventory/WarehouseDrawer';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
  CatalogItem,
  InventoryMovementType,
  InventoryReservationStatus,
  StockLevel,
  StockMovement,
  StockReservation,
  StockSummary,
  Warehouse,
} from '../types/api';
import {
  Button,
  StatCard,
  Tabs,
  useDrawer,
  useModal,
  useToast,
  type TabItem,
} from '../ui';

type InventoryTab = 'stock' | 'movements' | 'reservations' | 'warehouses';

export interface InventoryViewProps {
  user: AuthUser;
  health?: BffHealth | null;
  initialCatalogItem?: CatalogItem | null;
  onConsumeInitialCatalogItem?: () => void;
}

const EMPTY_SUMMARY: StockSummary = {
  tracked_items: 0,
  low_stock_count: 0,
  out_of_stock_count: 0,
  total_reserved_units: 0,
};

export function InventoryView({
  user,
  health,
  initialCatalogItem,
  onConsumeInitialCatalogItem,
}: InventoryViewProps) {
  const { settings } = useTheme();
  const { can } = usePermissions(user);
  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(settings.features, health),
    [settings.features, health],
  );
  const canWrite = can('inventory:write');
  const canManage = can('inventory:manage');
  const canReadCatalog = effectiveFeatures.catalog && can('catalog:read');

  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [tab, setTab] = useState<InventoryTab>('stock');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehousesLoading, setWarehousesLoading] = useState(true);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('');

  const [summary, setSummary] = useState<StockSummary>(EMPTY_SUMMARY);
  const [summaryLoading, setSummaryLoading] = useState(true);

  // Stock Tab state
  const [focusedCatalogItem, setFocusedCatalogItem] = useState<CatalogItem | null>(null);
  const [quickFilter, setQuickFilter] = useState<StockQuickFilter>('all');
  const [stockItems, setStockItems] = useState<StockLevel[]>([]);
  const [stockPage, setStockPage] = useState(1);
  const [stockTotalPages, setStockTotalPages] = useState(1);
  const [stockTotalItems, setStockTotalItems] = useState(0);
  const [stockLoading, setStockLoading] = useState(true);

  // Movements (Kardex) Tab state
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [movementsPage, setMovementsPage] = useState(1);
  const [movementsTotalPages, setMovementsTotalPages] = useState(1);
  const [movementsTotalItems, setMovementsTotalItems] = useState(0);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementTypeFilter, setMovementTypeFilter] = useState<'' | InventoryMovementType>('');

  // Reservations Tab state
  const [reservations, setReservations] = useState<StockReservation[]>([]);
  const [reservationsPage, setReservationsPage] = useState(1);
  const [reservationsTotalPages, setReservationsTotalPages] = useState(1);
  const [reservationsTotalItems, setReservationsTotalItems] = useState(0);
  const [reservationsLoading, setReservationsLoading] = useState(false);
  const [reservationStatusFilter, setReservationStatusFilter] = useState<
    '' | InventoryReservationStatus
  >('ACTIVE');

  // Catalog products (optional selector inside movement drawer)
  const [catalogProducts, setCatalogProducts] = useState<CatalogItem[]>([]);

  const [busyReservationId, setBusyReservationId] = useState<string | null>(null);
  const [busyWarehouseId, setBusyWarehouseId] = useState<string | null>(null);
  const drawerDirtyRef = useRef(false);

  // Consume initial jump from CatalogView ("Gestionar stock")
  useEffect(() => {
    if (initialCatalogItem) {
      setFocusedCatalogItem(initialCatalogItem);
      setTab('stock');
      setQuickFilter('all');
      setStockPage(1);
      onConsumeInitialCatalogItem?.();
    }
  }, [initialCatalogItem, onConsumeInitialCatalogItem]);

  // Guard warehouses tab if permissions change
  useEffect(() => {
    if (tab === 'warehouses' && !canManage) {
      setTab('stock');
    }
  }, [tab, canManage]);

  const loadWarehouses = useCallback(async () => {
    setWarehousesLoading(true);
    try {
      const list = await bffClient.listWarehouses();
      setWarehouses(list);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las bodegas.');
      }
    } finally {
      setWarehousesLoading(false);
    }
  }, [toast]);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    try {
      const data = await bffClient.getStockSummary(selectedWarehouseId || undefined);
      setSummary(data);
    } catch {
      // keep previous summary
    } finally {
      setSummaryLoading(false);
    }
  }, [selectedWarehouseId]);

  const loadStock = useCallback(async () => {
    setStockLoading(true);
    try {
      const res = await bffClient.listStock({
        warehouse_id: selectedWarehouseId || undefined,
        catalog_item_id: focusedCatalogItem?.id,
        low_stock_only: quickFilter === 'low',
        out_of_stock_only: quickFilter === 'out',
        page: stockPage,
        limit: 20,
      });
      setStockItems(res.data);
      setStockTotalPages(Math.max(1, res.pagination.total_pages));
      setStockTotalItems(res.pagination.total_items);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cargar el stock.');
      }
    } finally {
      setStockLoading(false);
    }
  }, [selectedWarehouseId, focusedCatalogItem, quickFilter, stockPage, toast]);

  const loadMovements = useCallback(async () => {
    setMovementsLoading(true);
    try {
      const res = await bffClient.listMovements({
        warehouse_id: selectedWarehouseId || undefined,
        catalog_item_id: focusedCatalogItem?.id,
        movement_type: movementTypeFilter || undefined,
        page: movementsPage,
        limit: 25,
      });
      setMovements(res.data);
      setMovementsTotalPages(Math.max(1, res.pagination.total_pages));
      setMovementsTotalItems(res.pagination.total_items);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cargar el Kardex.');
      }
    } finally {
      setMovementsLoading(false);
    }
  }, [selectedWarehouseId, focusedCatalogItem, movementTypeFilter, movementsPage, toast]);

  const loadReservations = useCallback(async () => {
    setReservationsLoading(true);
    try {
      const res = await bffClient.listReservations({
        warehouse_id: selectedWarehouseId || undefined,
        catalog_item_id: focusedCatalogItem?.id,
        status: reservationStatusFilter || undefined,
        page: reservationsPage,
        limit: 25,
      });
      setReservations(res.data);
      setReservationsTotalPages(Math.max(1, res.pagination.total_pages));
      setReservationsTotalItems(res.pagination.total_items);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las reservas.');
      }
    } finally {
      setReservationsLoading(false);
    }
  }, [selectedWarehouseId, focusedCatalogItem, reservationStatusFilter, reservationsPage, toast]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    if (!canReadCatalog) {
      setCatalogProducts([]);
      return;
    }
    let active = true;
    void bffClient
      .searchItems({
        filter: { and: [{ field: 'item_type', operator: 'eq', value: 'PRODUCT' }] },
        orderBy: [{ field: 'name', direction: 'asc' }],
        pagination: { page: 1, limit: 100 },
      })
      .then((res) => {
        if (active) setCatalogProducts(res.data);
      })
      .catch(() => {
        // graceful degradation
      });
    return () => {
      active = false;
    };
  }, [canReadCatalog]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (tab === 'stock') void loadStock();
  }, [tab, loadStock]);

  useEffect(() => {
    if (tab === 'movements') void loadMovements();
  }, [tab, loadMovements]);

  useEffect(() => {
    if (tab === 'reservations') void loadReservations();
  }, [tab, loadReservations]);

  const refreshActiveData = useCallback(() => {
    void loadSummary();
    if (tab === 'stock') void loadStock();
    if (tab === 'movements') void loadMovements();
    if (tab === 'reservations') void loadReservations();
  }, [loadSummary, tab, loadStock, loadMovements, loadReservations]);

  const warehouseMap = useMemo(
    () => new Map(warehouses.map((w) => [w.id, w])),
    [warehouses],
  );
  const activeWarehousesCount = useMemo(
    () => warehouses.filter((w) => w.is_active).length,
    [warehouses],
  );

  const openMovementDrawer = useCallback(
    (mode: MovementDrawerMode, stock?: StockLevel | null) => {
      if (warehouses.filter((w) => w.is_active).length === 0) {
        toast.info('Primero debes contar con al menos una bodega activa.');
        return;
      }
      drawerDirtyRef.current = false;
      const titles: Record<MovementDrawerMode, string> = {
        IN: 'Registrar entrada de stock',
        OUT: 'Registrar salida de stock',
        ADJUSTMENT: 'Ajuste manual de stock',
        TRANSFER: 'Transferir entre bodegas',
      };
      const subtitles: Record<MovementDrawerMode, string> = {
        IN: 'Suma unidades físicas al inventario y registra el ingreso en el Kardex.',
        OUT: 'Descuenta unidades disponibles y registra la salida en el Kardex.',
        ADJUSTMENT: 'Corrige diferencias de conteo físico con trazabilidad de auditoría.',
        TRANSFER: 'Mueve unidades atómicamente de una bodega a otra sin riesgo de saldo negativo.',
      };

      openDrawer({
        title: titles[mode],
        subtitle: subtitles[mode],
        size: 'md',
        hasUnsavedChanges: () => drawerDirtyRef.current,
        content: (
          <StockMovementDrawerForm
            mode={mode}
            warehouses={warehouses}
            catalogProducts={catalogProducts}
            catalogEnabled={canReadCatalog}
            initialStockLevel={stock ?? null}
            initialCatalogItem={!stock ? focusedCatalogItem : null}
            defaultWarehouseId={selectedWarehouseId || undefined}
            onDirtyChange={(dirty) => {
              drawerDirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              refreshActiveData();
            }}
          />
        ),
      });
    },
    [
      warehouses,
      catalogProducts,
      canReadCatalog,
      focusedCatalogItem,
      selectedWarehouseId,
      openDrawer,
      closeDrawer,
      refreshActiveData,
      toast,
    ],
  );

  const openStockSettingsDrawer = useCallback(
    (stock: StockLevel) => {
      drawerDirtyRef.current = false;
      const wh = warehouseMap.get(stock.warehouse_id);
      openDrawer({
        title: 'Configuración de stock',
        subtitle: 'Define el punto de reposición y política de backorder para este ítem.',
        size: 'sm',
        hasUnsavedChanges: () => drawerDirtyRef.current,
        content: (
          <StockSettingsDrawerForm
            stockLevel={stock}
            warehouseLabel={wh ? `${wh.name} (${wh.code})` : stock.warehouse_id}
            onDirtyChange={(dirty) => {
              drawerDirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              refreshActiveData();
            }}
          />
        ),
      });
    },
    [warehouseMap, openDrawer, closeDrawer, refreshActiveData],
  );

  const openWarehouseDrawer = useCallback(
    (warehouse: Warehouse | null) => {
      drawerDirtyRef.current = false;
      openDrawer({
        title: warehouse ? 'Editar bodega' : 'Nueva bodega',
        subtitle: warehouse
          ? `${warehouse.name} (${warehouse.code})`
          : 'Crea una ubicación física o lógica para separar existencias.',
        size: 'sm',
        hasUnsavedChanges: () => drawerDirtyRef.current,
        content: (
          <WarehouseDrawerForm
            initialWarehouse={warehouse}
            onDirtyChange={(dirty) => {
              drawerDirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadWarehouses();
              refreshActiveData();
            }}
          />
        ),
      });
    },
    [openDrawer, closeDrawer, loadWarehouses, refreshActiveData],
  );

  const handleDeleteWarehouse = useCallback(
    async (warehouse: Warehouse) => {
      if (busyWarehouseId === warehouse.id) return;
      const ok = await confirm({
        title: `Eliminar bodega "${warehouse.name}"`,
        message:
          'Solo se pueden eliminar bodegas sin stock ni reservas activas. ¿Deseas continuar?',
        variant: 'danger',
        confirmLabel: 'Eliminar bodega',
      });
      if (!ok) return;

      setBusyWarehouseId(warehouse.id);
      try {
        await bffClient.deleteWarehouse(warehouse.id);
        toast.success(`Bodega "${warehouse.name}" eliminada.`);
        if (selectedWarehouseId === warehouse.id) {
          setSelectedWarehouseId('');
        }
        await loadWarehouses();
        refreshActiveData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo eliminar la bodega.');
        }
      } finally {
        setBusyWarehouseId(null);
      }
    },
    [busyWarehouseId, confirm, toast, selectedWarehouseId, loadWarehouses, refreshActiveData],
  );

  const handleCommitReservation = useCallback(
    async (res: StockReservation) => {
      if (busyReservationId === res.id) return;
      const ok = await confirm({
        title: 'Confirmar reserva de stock',
        message: `Se descontarán ${res.quantity} unidad(es) del inventario físico de forma definitiva. ¿Deseas confirmar esta reserva?`,
        variant: 'primary',
        confirmLabel: 'Confirmar reserva',
      });
      if (!ok) return;

      setBusyReservationId(res.id);
      try {
        await bffClient.commitReservation(res.id);
        toast.success('Reserva confirmada y descontada del inventario.');
        refreshActiveData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo confirmar la reserva.');
        }
      } finally {
        setBusyReservationId(null);
      }
    },
    [busyReservationId, confirm, toast, refreshActiveData],
  );

  const handleReleaseReservation = useCallback(
    async (res: StockReservation) => {
      if (busyReservationId === res.id) return;
      const ok = await confirm({
        title: 'Liberar reserva de stock',
        message: `Se devolverán ${res.quantity} unidad(es) al stock disponible. ¿Deseas liberar esta reserva?`,
        variant: 'danger',
        confirmLabel: 'Liberar reserva',
      });
      if (!ok) return;

      setBusyReservationId(res.id);
      try {
        await bffClient.releaseReservation(res.id, 'Liberada manualmente desde el portal');
        toast.success('Reserva liberada y stock disponible restaurado.');
        refreshActiveData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo liberar la reserva.');
        }
      } finally {
        setBusyReservationId(null);
      }
    },
    [busyReservationId, confirm, toast, refreshActiveData],
  );

  const tabItems = useMemo<TabItem<InventoryTab>[]>(() => {
    const items: TabItem<InventoryTab>[] = [
      { id: 'stock', label: 'Stock Actual', icon: <Boxes size={15} /> },
      { id: 'movements', label: 'Movimientos (Kardex)', icon: <History size={15} /> },
      {
        id: 'reservations',
        label: 'Reservas Activas',
        icon: <Clock size={15} />,
        badge: summary.total_reserved_units > 0 ? summary.total_reserved_units : undefined,
      },
    ];
    if (canManage) {
      items.push({
        id: 'warehouses',
        label: 'Bodegas',
        icon: <WarehouseIcon size={15} />,
        badge: warehouses.length > 0 ? warehouses.length : undefined,
      });
    }
    return items;
  }, [canManage, summary.total_reserved_units, warehouses.length]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Inventario</h1>
          <p className="page-subtitle">
            Control de stock multi-bodega, Kardex inmutable y reservas con expiración automática.
          </p>
        </div>
        <div className="page-actions row-wrap">
          {canManage && activeWarehousesCount >= 2 && (
            <Button
              variant="secondary"
              icon={<ArrowLeftRight size={15} />}
              onClick={() => openMovementDrawer('TRANSFER', null)}
            >
              Transferir
            </Button>
          )}
          {canWrite && activeWarehousesCount > 0 && (
            <Button
              variant="primary"
              icon={<Plus size={15} />}
              onClick={() => openMovementDrawer('IN', null)}
            >
              Registrar entrada
            </Button>
          )}
        </div>
      </div>

      {/* 4 Clickable KPI StatCards */}
      <div className="kpi-grid">
        <button
          type="button"
          className={`inventory-kpi-btn ${tab === 'stock' && quickFilter === 'all' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('stock');
            setQuickFilter('all');
            setStockPage(1);
          }}
        >
          <StatCard
            label="Ítems monitoreados"
            value={summary.tracked_items}
            icon={<Boxes size={18} />}
            helper="Ver todo el stock actual"
            isLoading={summaryLoading && stockItems.length === 0}
          />
        </button>

        <button
          type="button"
          className={`inventory-kpi-btn ${tab === 'stock' && quickFilter === 'low' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('stock');
            setQuickFilter('low');
            setStockPage(1);
          }}
        >
          <StatCard
            label="Stock bajo"
            value={summary.low_stock_count}
            icon={<AlertTriangle size={18} />}
            helper="Bajo el punto de reposición"
            isLoading={summaryLoading && stockItems.length === 0}
          />
        </button>

        <button
          type="button"
          className={`inventory-kpi-btn ${tab === 'stock' && quickFilter === 'out' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('stock');
            setQuickFilter('out');
            setStockPage(1);
          }}
        >
          <StatCard
            label="Sin stock"
            value={summary.out_of_stock_count}
            icon={<PackageX size={18} />}
            helper="Disponible en 0 sin backorder"
            isLoading={summaryLoading && stockItems.length === 0}
          />
        </button>

        <button
          type="button"
          className={`inventory-kpi-btn ${tab === 'reservations' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('reservations');
            setReservationStatusFilter('ACTIVE');
            setReservationsPage(1);
          }}
        >
          <StatCard
            label="Unidades reservadas"
            value={summary.total_reserved_units}
            icon={<Clock size={18} />}
            helper="Ver reservas activas"
            isLoading={summaryLoading && stockItems.length === 0}
          />
        </button>
      </div>

      {/* Section Tabs */}
      <Tabs<InventoryTab>
        variant="underline"
        ariaLabel="Secciones de inventario"
        value={tab}
        onChange={setTab}
        items={tabItems}
      />

      {tab === 'stock' && (
        <InventoryStockTab
          items={stockItems}
          loading={stockLoading}
          page={stockPage}
          totalPages={stockTotalPages}
          totalItems={stockTotalItems}
          onPageChange={setStockPage}
          warehouses={warehouses}
          selectedWarehouseId={selectedWarehouseId}
          onSelectWarehouse={(wid) => {
            setSelectedWarehouseId(wid);
            setStockPage(1);
          }}
          quickFilter={quickFilter}
          onQuickFilterChange={(f) => {
            setQuickFilter(f);
            setStockPage(1);
          }}
          focusedCatalogItem={focusedCatalogItem}
          onClearFocusedCatalogItem={() => {
            setFocusedCatalogItem(null);
            setStockPage(1);
          }}
          canWrite={canWrite}
          canManage={canManage}
          onOpenMovement={openMovementDrawer}
          onOpenSettings={openStockSettingsDrawer}
        />
      )}

      {tab === 'movements' && (
        <InventoryMovementsTab
          movements={movements}
          loading={movementsLoading}
          page={movementsPage}
          totalPages={movementsTotalPages}
          totalItems={movementsTotalItems}
          onPageChange={setMovementsPage}
          warehouses={warehouses}
          selectedWarehouseId={selectedWarehouseId}
          onSelectWarehouse={(wid) => {
            setSelectedWarehouseId(wid);
            setMovementsPage(1);
          }}
          movementTypeFilter={movementTypeFilter}
          onMovementTypeChange={(t) => {
            setMovementTypeFilter(t);
            setMovementsPage(1);
          }}
        />
      )}

      {tab === 'reservations' && (
        <InventoryReservationsTab
          reservations={reservations}
          loading={reservationsLoading}
          page={reservationsPage}
          totalPages={reservationsTotalPages}
          totalItems={reservationsTotalItems}
          onPageChange={setReservationsPage}
          warehouses={warehouses}
          selectedWarehouseId={selectedWarehouseId}
          onSelectWarehouse={(wid) => {
            setSelectedWarehouseId(wid);
            setReservationsPage(1);
          }}
          statusFilter={reservationStatusFilter}
          onStatusFilterChange={(st) => {
            setReservationStatusFilter(st);
            setReservationsPage(1);
          }}
          canWrite={canWrite}
          busyReservationId={busyReservationId}
          onCommitReservation={(r) => {
            void handleCommitReservation(r);
          }}
          onReleaseReservation={(r) => {
            void handleReleaseReservation(r);
          }}
        />
      )}

      {tab === 'warehouses' && canManage && (
        <InventoryWarehousesTab
          warehouses={warehouses}
          loading={warehousesLoading}
          busyWarehouseId={busyWarehouseId}
          onCreateWarehouse={() => openWarehouseDrawer(null)}
          onEditWarehouse={(w) => openWarehouseDrawer(w)}
          onDeleteWarehouse={(w) => {
            void handleDeleteWarehouse(w);
          }}
        />
      )}
    </div>
  );
}
