import { useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Warehouse } from '../../types/api';
import { Button, Checkbox, Input, useToast } from '../../ui';

export interface WarehouseDrawerFormProps {
  initialWarehouse: Warehouse | null;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

export function WarehouseDrawerForm({
  initialWarehouse,
  onDirtyChange,
  onSaved,
  onCancel,
}: WarehouseDrawerFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState(initialWarehouse?.name ?? '');
  const [code, setCode] = useState(initialWarehouse?.code ?? '');
  const [isDefault, setIsDefault] = useState(initialWarehouse?.is_default ?? false);
  const [isActive, setIsActive] = useState(initialWarehouse?.is_active ?? true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setFormError(null);

    const trimmedName = name.trim();
    const normalizedCode = code.trim().toUpperCase();
    if (!trimmedName) {
      setFormError('El nombre de la bodega es obligatorio.');
      return;
    }
    if (!/^[A-Z0-9_-]{1,64}$/.test(normalizedCode)) {
      setFormError('El código debe contener entre 1 y 64 caracteres (letras, números, "-" o "_").');
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      if (initialWarehouse) {
        await bffClient.updateWarehouse(initialWarehouse.id, {
          name: trimmedName,
          code: normalizedCode,
          is_default: isDefault,
          is_active: isActive,
        });
        toast.success(`Bodega "${trimmedName}" actualizada.`);
      } else {
        await bffClient.createWarehouse({
          name: trimmedName,
          code: normalizedCode,
          is_default: isDefault,
          is_active: isActive,
        });
        toast.success(`Bodega "${trimmedName}" creada.`);
      }
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar la bodega.';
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

      <Input
        label="Nombre de la bodega"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Bodega Central"
      />

      <Input
        label="Código único"
        required
        value={code}
        onChange={(e) => {
          setCode(e.target.value.toUpperCase());
          onDirtyChange(true);
        }}
        placeholder="Ej: MAIN"
        hint="Solo letras, números, guiones y guion bajo (se guarda en mayúsculas)."
      />

      <div className="stack-sm">
        <Checkbox
          checked={isDefault}
          onChange={(e) => {
            setIsDefault(e.target.checked);
            onDirtyChange(true);
          }}
          label="Establecer como bodega principal por defecto"
        />
        <Checkbox
          checked={isActive}
          onChange={(e) => {
            setIsActive(e.target.checked);
            onDirtyChange(true);
          }}
          label="Bodega activa para operar movimientos y reservas"
        />
      </div>

      <div className="drawer-footer-actions">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          {initialWarehouse ? 'Guardar cambios' : 'Crear bodega'}
        </Button>
      </div>
    </form>
  );
}
