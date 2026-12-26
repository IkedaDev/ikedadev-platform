import { Check, X } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Client, ClientCustomField, ClientTag } from '../../types/api';
import { Button, Input, Select, StatusBadge, Textarea, useToast } from '../../ui';
import {
  buildInitialCustomValues,
  formatCustomFieldDisplayValue,
  isPresentMetadataValue,
} from './clientHelpers';

interface ClientFormState {
  full_name: string;
  email: string;
  phone: string;
  tax_id: string;
  address: string;
  notes: string;
  tags: string[];
  customValues: Record<string, string>;
}

export interface ClientFormProps {
  initialClient: Client | null;
  customFields: ClientCustomField[];
  clientTags: ClientTag[];
  isAdmin: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

export function ClientDrawerForm({
  initialClient,
  customFields,
  clientTags,
  isAdmin,
  onDirtyChange,
  onSaved,
  onCancel,
}: ClientFormProps) {
  const { toast } = useToast();
  const [form, setForm] = useState<ClientFormState>(() =>
    initialClient
      ? {
          full_name: initialClient.full_name,
          email: initialClient.email ?? '',
          phone: initialClient.phone ?? '',
          tax_id: initialClient.tax_id ?? '',
          address: initialClient.address ?? '',
          notes: initialClient.notes ?? '',
          tags: initialClient.tags ?? [],
          customValues: buildInitialCustomValues(customFields, initialClient.metadata),
        }
      : {
          full_name: '',
          email: '',
          phone: '',
          tax_id: '',
          address: '',
          notes: '',
          tags: [],
          customValues: buildInitialCustomValues(customFields),
        },
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const activeFieldKeys = useMemo(
    () => new Set(customFields.map((f) => f.key)),
    [customFields],
  );

  const catalogTagLowerSet = useMemo(
    () => new Set(clientTags.map((t) => t.name.toLowerCase())),
    [clientTags],
  );

  const selectedTagLowerSet = useMemo(
    () => new Set(form.tags.map((t) => t.trim().toLowerCase())),
    [form.tags],
  );

  const historicalTags = useMemo(
    () => form.tags.filter((t) => !catalogTagLowerSet.has(t.trim().toLowerCase())),
    [form.tags, catalogTagLowerSet],
  );

  const historicalEntries = useMemo(() => {
    if (!initialClient?.metadata) return [];
    return Object.entries(initialClient.metadata).filter(
      ([k, v]) => !activeFieldKeys.has(k) && isPresentMetadataValue(v),
    );
  }, [initialClient, activeFieldKeys]);

  const updateField = <K extends keyof ClientFormState>(key: K, value: ClientFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    onDirtyChange(true);
  };

  const updateCustomValue = (key: string, value: string) => {
    setForm((prev) => ({
      ...prev,
      customValues: { ...prev.customValues, [key]: value },
    }));
    onDirtyChange(true);
  };

  const toggleCatalogTag = (canonicalName: string) => {
    const lower = canonicalName.toLowerCase();
    if (selectedTagLowerSet.has(lower)) {
      updateField(
        'tags',
        form.tags.filter((t) => t.trim().toLowerCase() !== lower),
      );
    } else {
      updateField('tags', [...form.tags, canonicalName]);
    }
  };

  const removeHistoricalTag = (tagToRemove: string) => {
    const lower = tagToRemove.trim().toLowerCase();
    updateField(
      'tags',
      form.tags.filter((t) => t.trim().toLowerCase() !== lower),
    );
  };

  const submittingRef = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setFormError(null);

    if (!form.full_name.trim()) {
      setFormError('El nombre completo es obligatorio.');
      return;
    }

    for (const def of customFields) {
      const rawVal = (form.customValues[def.key] ?? '').trim();
      if (def.is_required && !rawVal) {
        setFormError(`El campo personalizado "${def.label}" es obligatorio.`);
        return;
      }
    }

    // Merge onto existing metadata so historical keys without an active definition are preserved
    const mergedMetadata: Record<string, unknown> = {
      ...(initialClient?.metadata ?? {}),
    };

    for (const def of customFields) {
      const rawVal = (form.customValues[def.key] ?? '').trim();
      if (!rawVal) {
        delete mergedMetadata[def.key];
      } else if (def.field_type === 'boolean') {
        mergedMetadata[def.key] = rawVal === 'true';
      } else if (def.field_type === 'number') {
        const num = Number(rawVal);
        mergedMetadata[def.key] = Number.isNaN(num) ? rawVal : num;
      } else {
        mergedMetadata[def.key] = rawVal;
      }
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      const payload = {
        full_name: form.full_name.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        tax_id: form.tax_id.trim() || null,
        address: form.address.trim() || null,
        notes: form.notes.trim() || null,
        tags: form.tags,
        metadata: mergedMetadata,
      };

      if (initialClient) {
        await bffClient.updateClient(initialClient.id, payload);
        toast.success(`Cliente "${payload.full_name}" actualizado.`);
      } else {
        await bffClient.createClient(payload);
        toast.success(`Cliente "${payload.full_name}" creado.`);
      }

      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error guardando cliente';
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
        label="Nombre completo"
        required
        value={form.full_name}
        onChange={(e) => updateField('full_name', e.target.value)}
        placeholder="Ej: Camila Rojas Valdés"
      />

      <div className="form-grid-2">
        <Input
          label="RUT / Documento"
          value={form.tax_id}
          onChange={(e) => updateField('tax_id', e.target.value)}
          placeholder="Ej: 18.456.789-2"
        />
        <Input
          label="Correo electrónico"
          type="email"
          value={form.email}
          onChange={(e) => updateField('email', e.target.value)}
          placeholder="cliente@ejemplo.cl"
        />
      </div>

      <div className="form-grid-2">
        <Input
          label="Teléfono"
          value={form.phone}
          onChange={(e) => updateField('phone', e.target.value)}
          placeholder="+56 9 8123 4567"
        />
        <Input
          label="Dirección"
          value={form.address}
          onChange={(e) => updateField('address', e.target.value)}
          placeholder="Av. Providencia 1234"
        />
      </div>

      <div className="field">
        <span className="field-label">Etiquetas</span>
        {clientTags.length === 0 ? (
          <p className="text-xs text-muted">
            {isAdmin
              ? 'Aún no hay etiquetas configuradas. Créalas desde «Personalizar ficha».'
              : 'Aún no hay etiquetas disponibles en este negocio.'}
          </p>
        ) : (
          <div className="tag-picker-grid" role="group" aria-label="Seleccionar etiquetas">
            {clientTags.map((tag) => {
              const selected = selectedTagLowerSet.has(tag.name.toLowerCase());
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={selected}
                  className={`tag-picker-pill ${selected ? 'is-selected' : ''}`}
                  onClick={() => toggleCatalogTag(tag.name)}
                >
                  <span className={`tag-tone-dot tag-tone-dot-${tag.tone}`} />
                  <span>{tag.name}</span>
                  {selected && <Check size={12} />}
                </button>
              );
            })}
          </div>
        )}

        {historicalTags.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs text-muted">
              Etiquetas históricas (ya no están en el catálogo):
            </span>
            <div className="booking-selected-chips">
              {historicalTags.map((tag) => (
                <span key={tag} className="booking-selected-chip">
                  <span>{tag}</span>
                  <button
                    type="button"
                    className="booking-selected-chip-remove"
                    onClick={() => removeHistoricalTag(tag)}
                    aria-label={`Quitar etiqueta histórica ${tag}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <Textarea
        label="Notas internas"
        value={form.notes}
        onChange={(e) => updateField('notes', e.target.value)}
        placeholder="Preferencias, observaciones de atención..."
      />

      {customFields.length > 0 && (
        <div className="stack-sm">
          <span className="field-label">Campos personalizados</span>
          <div className="form-grid-2">
            {customFields.map((def) => {
              const val = form.customValues[def.key] ?? '';
              if (def.field_type === 'boolean') {
                return (
                  <Select
                    key={def.id}
                    label={def.label}
                    required={def.is_required}
                    value={val}
                    onChange={(e) => updateCustomValue(def.key, e.target.value)}
                  >
                    <option value="">Sin definir</option>
                    <option value="true">Sí</option>
                    <option value="false">No</option>
                  </Select>
                );
              }
              if (def.field_type === 'select') {
                return (
                  <Select
                    key={def.id}
                    label={def.label}
                    required={def.is_required}
                    value={val}
                    onChange={(e) => updateCustomValue(def.key, e.target.value)}
                  >
                    <option value="">{def.placeholder || 'Seleccionar...'}</option>
                    {def.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </Select>
                );
              }
              return (
                <Input
                  key={def.id}
                  label={def.label}
                  required={def.is_required}
                  type={
                    def.field_type === 'number'
                      ? 'number'
                      : def.field_type === 'date'
                        ? 'date'
                        : 'text'
                  }
                  step={def.field_type === 'number' ? 'any' : undefined}
                  value={val}
                  onChange={(e) => updateCustomValue(def.key, e.target.value)}
                  placeholder={def.placeholder ?? undefined}
                />
              );
            })}
          </div>
        </div>
      )}

      {historicalEntries.length > 0 && (
        <div className="stack-xs">
          <span className="text-xs font-semibold text-muted">
            Datos históricos conservados (solo lectura)
          </span>
          <div className="chip-list">
            {historicalEntries.map(([k, v]) => (
              <StatusBadge
                key={k}
                label={`${k}: ${formatCustomFieldDisplayValue(v)}`}
                tone="gray"
              />
            ))}
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          {initialClient ? 'Guardar cambios' : 'Crear cliente'}
        </Button>
      </div>
    </form>
  );
}
