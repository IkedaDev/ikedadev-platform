import { useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { StockLevel } from '../../types/api';
import { Button, Checkbox, Input, useToast } from '../../ui';

export interface StockSettingsDrawerFormProps {
  stockLevel: StockLevel;
  warehouseLabel: string;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

export function StockSettingsDrawerForm({
  stockLevel,
  warehouseLabel,
  onDirtyChange,
  onSaved,
  onCancel,
}: StockSettingsDrawerFormProps) {
  const { toast } = useToast();
  const [reorderPoint, setReorderPoint] = useState(String(stockLevel.reorder_point));
  const [allowBackorder, setAllowBackorder] = useState(stockLevel.allow_backorder);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setFormError(null);

    const parsedReorder = Number.parseInt(reorderPoint.trim(), 10);
    if (!Number.isFinite(parsedReorder) || parsedReorder < 0) {
      setFormError('El punto de reposición debe ser un número entero mayor o igual a 0.');
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      await bffClient.updateStockSettings(stockLevel.id, {
        reorder_point: parsedReorder,
        allow_backorder: allowBackorder,
      });
      toast.success('Configuración de stock actualizada.');
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar la configuración.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <div className="inventory-context-card">
        <div className="detail-row">
          <span className="text-muted text-xs">Producto</span>
          <strong className="text-sm">{stockLevel.catalog_item?.name ?? stockLevel.catalog_item_id}</strong>
        </div>
        <div className="detail-row">
          <span className="text-muted text-xs">Bodega</span>
          <span className="text-sm">{warehouseLabel}</span>
        </div>
        <div className="detail-row">
          <span className="text-muted text-xs">Disponible actual</span>
          <strong className="text-sm">{stockLevel.available}</strong>
        </div>
      </div>

      <Input
        label="Punto de reposición (alerta de stock bajo)"
        type="number"
        min={0}
        step={1}
        required
        value={reorderPoint}
        onChange={(e) => {
          setReorderPoint(e.target.value);
          onDirtyChange(true);
        }}
        hint="0 desactiva la alerta de stock bajo para este ítem."
      />

      <Checkbox
        checked={allowBackorder}
        onChange={(e) => {
          setAllowBackorder(e.target.checked);
          onDirtyChange(true);
        }}
        label="Permitir venta sin stock (backorder / saldo negativo)"
      />

      <div className="drawer-footer-actions">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Guardar configuración
        </Button>
      </div>
    </form>
  );
}
