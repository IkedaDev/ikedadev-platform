import { ArrowRight } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { CatalogItem, StockLevel, Warehouse } from '../../types/api';
import { Button, Input, Select, Textarea, useToast } from '../../ui';

export type MovementDrawerMode = 'IN' | 'OUT' | 'ADJUSTMENT' | 'TRANSFER';

export interface StockMovementDrawerFormProps {
  mode: MovementDrawerMode;
  warehouses: Warehouse[];
  catalogProducts: CatalogItem[];
  catalogEnabled: boolean;
  initialStockLevel?: StockLevel | null;
  initialCatalogItem?: CatalogItem | null;
  defaultWarehouseId?: string;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function StockMovementDrawerForm({
  mode,
  warehouses,
  catalogProducts,
  catalogEnabled,
  initialStockLevel,
  initialCatalogItem,
  defaultWarehouseId,
  onDirtyChange,
  onSaved,
  onCancel,
}: StockMovementDrawerFormProps) {
  const { toast } = useToast();
  const activeWarehouses = useMemo(() => warehouses.filter((w) => w.is_active), [warehouses]);
  const fallbackWarehouseId =
    initialStockLevel?.warehouse_id ??
    defaultWarehouseId ??
    activeWarehouses.find((w) => w.is_default)?.id ??
    activeWarehouses[0]?.id ??
    '';

  const [warehouseId, setWarehouseId] = useState(fallbackWarehouseId);
  const [toWarehouseId, setToWarehouseId] = useState(() => {
    const other = activeWarehouses.find((w) => w.id !== fallbackWarehouseId);
    return other?.id ?? '';
  });

  const [catalogItemId, setCatalogItemId] = useState(
    initialStockLevel?.catalog_item_id ?? initialCatalogItem?.id ?? catalogProducts[0]?.id ?? '',
  );
  const [variantId, setVariantId] = useState<string>(initialStockLevel?.variant_id ?? '');
  const [quantityRaw, setQuantityRaw] = useState(mode === 'ADJUSTMENT' ? '1' : '1');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const selectedProduct = useMemo(
    () => catalogProducts.find((p) => p.id === catalogItemId) ?? initialCatalogItem ?? null,
    [catalogProducts, catalogItemId, initialCatalogItem],
  );

  const parsedQty = Number.parseInt(quantityRaw.trim(), 10);
  const isQtyValid =
    Number.isFinite(parsedQty) &&
    (mode === 'ADJUSTMENT' ? parsedQty !== 0 : parsedQty > 0);

  const signedDelta = useMemo(() => {
    if (!isQtyValid) return 0;
    if (mode === 'IN') return parsedQty;
    if (mode === 'OUT' || mode === 'TRANSFER') return -parsedQty;
    return parsedQty;
  }, [isQtyValid, mode, parsedQty]);

  const currentAvailable = initialStockLevel ? initialStockLevel.available : null;
  const projectedAvailable =
    currentAvailable !== null ? currentAvailable + signedDelta : null;
  const wouldGoNegative =
    projectedAvailable !== null &&
    projectedAvailable < 0 &&
    !(initialStockLevel?.allow_backorder ?? false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setFormError(null);

    if (!UUID_REGEX.test(warehouseId)) {
      setFormError('Selecciona una bodega válida.');
      return;
    }
    if (!UUID_REGEX.test(catalogItemId.trim())) {
      setFormError('Selecciona un producto o ingresa un UUID de ítem válido.');
      return;
    }
    const cleanVariantId = variantId.trim() || null;
    if (cleanVariantId && !UUID_REGEX.test(cleanVariantId)) {
      setFormError('El UUID de variante no es válido.');
      return;
    }
    if (!isQtyValid) {
      setFormError(
        mode === 'ADJUSTMENT'
          ? 'Ingresa un ajuste entero distinto de 0 (positivo o negativo).'
          : 'Ingresa una cantidad entera mayor a 0.',
      );
      return;
    }
    if (mode === 'TRANSFER') {
      if (!UUID_REGEX.test(toWarehouseId)) {
        setFormError('Selecciona una bodega de destino válida.');
        return;
      }
      if (toWarehouseId === warehouseId) {
        setFormError('La bodega de origen y la de destino deben ser distintas.');
        return;
      }
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      if (mode === 'TRANSFER') {
        await bffClient.recordTransfer({
          from_warehouse_id: warehouseId,
          to_warehouse_id: toWarehouseId,
          catalog_item_id: catalogItemId.trim(),
          variant_id: cleanVariantId,
          quantity: parsedQty,
          reason: reason.trim() || null,
        });
        toast.success(`Transferencia de ${parsedQty} unidad(es) registrada correctamente.`);
      } else {
        await bffClient.recordMovement({
          warehouse_id: warehouseId,
          catalog_item_id: catalogItemId.trim(),
          variant_id: cleanVariantId,
          movement_type: mode,
          quantity: parsedQty,
          reason: reason.trim() || null,
        });
        const actionLabel =
          mode === 'IN'
            ? 'Entrada registrada'
            : mode === 'OUT'
              ? 'Salida registrada'
              : 'Ajuste registrado';
        toast.success(`${actionLabel} correctamente.`);
      }
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const isConflict = err instanceof BffApiError && err.status === 409;
      const msg = isConflict
        ? 'Stock disponible insuficiente para completar esta operación.'
        : err instanceof Error
          ? err.message
          : 'No se pudo registrar el movimiento.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const isLockedTarget = Boolean(initialStockLevel);

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      {isLockedTarget && initialStockLevel && (
        <div className="inventory-context-card">
          <div className="detail-row">
            <span className="text-muted text-xs">Producto</span>
            <strong className="text-sm">
              {initialStockLevel.catalog_item?.name ?? initialStockLevel.catalog_item_id}
            </strong>
          </div>
          {initialStockLevel.catalog_item?.variant_name && (
            <div className="detail-row">
              <span className="text-muted text-xs">Variante</span>
              <span className="text-sm">{initialStockLevel.catalog_item.variant_name}</span>
            </div>
          )}
          <div className="detail-row">
            <span className="text-muted text-xs">Físico / Reservado</span>
            <span className="text-sm">
              {initialStockLevel.on_hand} físico · {initialStockLevel.reserved} reservado
            </span>
          </div>
        </div>
      )}

      {mode === 'TRANSFER' ? (
        <div className="form-grid-2">
          <Select
            label="Bodega de origen"
            required
            value={warehouseId}
            disabled={isLockedTarget}
            onChange={(e) => {
              setWarehouseId(e.target.value);
              onDirtyChange(true);
            }}
          >
            {activeWarehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.code})
              </option>
            ))}
          </Select>

          <Select
            label="Bodega de destino"
            required
            value={toWarehouseId}
            onChange={(e) => {
              setToWarehouseId(e.target.value);
              onDirtyChange(true);
            }}
          >
            <option value="">Selecciona destino…</option>
            {activeWarehouses
              .filter((w) => w.id !== warehouseId)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
          </Select>
        </div>
      ) : (
        <Select
          label="Bodega"
          required
          value={warehouseId}
          disabled={isLockedTarget}
          onChange={(e) => {
            setWarehouseId(e.target.value);
            onDirtyChange(true);
          }}
        >
          {activeWarehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} ({w.code})
            </option>
          ))}
        </Select>
      )}

      {!isLockedTarget && (
        <>
          {catalogEnabled && catalogProducts.length > 0 ? (
            <Select
              label="Producto del catálogo"
              required
              value={catalogItemId}
              onChange={(e) => {
                setCatalogItemId(e.target.value);
                setVariantId('');
                onDirtyChange(true);
              }}
            >
              <option value="">Selecciona un producto…</option>
              {catalogProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.sku ? ` (${p.sku})` : ''}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              label="ID del ítem de catálogo (UUID)"
              required
              value={catalogItemId}
              onChange={(e) => {
                setCatalogItemId(e.target.value);
                onDirtyChange(true);
              }}
              placeholder="00000000-0000-4000-8000-000000000000"
            />
          )}

          {selectedProduct?.variants && selectedProduct.variants.length > 0 && (
            <Select
              label="Variante (opcional)"
              value={variantId}
              onChange={(e) => {
                setVariantId(e.target.value);
                onDirtyChange(true);
              }}
            >
              <option value="">Sin variante (ítem base)</option>
              {selectedProduct.variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.sku ? ` (${v.sku})` : ''}
                </option>
              ))}
            </Select>
          )}
        </>
      )}

      <Input
        label={
          mode === 'ADJUSTMENT'
            ? 'Delta de ajuste (positivo suma, negativo resta)'
            : 'Cantidad (unidades enteras)'
        }
        type="number"
        step={1}
        min={mode === 'ADJUSTMENT' ? undefined : 1}
        required
        value={quantityRaw}
        onChange={(e) => {
          setQuantityRaw(e.target.value);
          onDirtyChange(true);
        }}
        hint={
          mode === 'ADJUSTMENT'
            ? 'Ej: +5 para sumar 5 unidades o -3 para descontar por merma.'
            : 'Valor entero exacto mayor a 0.'
        }
      />

      {/* Live Balance Preview */}
      {currentAvailable !== null && projectedAvailable !== null && (
        <div
          className={`inventory-preview-box ${wouldGoNegative ? 'is-danger' : signedDelta > 0 ? 'is-positive' : 'is-neutral'}`}
          role="status"
          aria-live="polite"
        >
          <span className="text-xs text-muted">Vista previa del saldo resultante</span>
          <div className="inventory-preview-values">
            <span>
              Disponible actual: <strong>{currentAvailable}</strong>
            </span>
            <ArrowRight size={15} aria-hidden="true" />
            <span>
              Nuevo: <strong>{projectedAvailable}</strong>
            </span>
          </div>
          {wouldGoNegative && (
            <span className="text-xs inventory-preview-warning">
              Saldo insuficiente (backorder desactivado). Esta operación será rechazada.
            </span>
          )}
        </div>
      )}

      <Textarea
        label="Motivo / Nota de auditoría"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          onDirtyChange(true);
        }}
        placeholder={
          mode === 'IN'
            ? 'Ej: Reposición orden de compra #45'
            : mode === 'OUT'
              ? 'Ej: Despacho mostrador'
              : mode === 'TRANSFER'
                ? 'Ej: Reabastecimiento sucursal'
                : 'Ej: Conteo cíclico mensual'
        }
      />

      <div className="drawer-footer-actions">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button
          variant="primary"
          type="submit"
          isLoading={saving}
          disabled={wouldGoNegative}
        >
          {mode === 'IN'
            ? 'Confirmar entrada'
            : mode === 'OUT'
              ? 'Confirmar salida'
              : mode === 'TRANSFER'
                ? 'Confirmar transferencia'
                : 'Confirmar ajuste'}
        </Button>
      </div>
    </form>
  );
}
