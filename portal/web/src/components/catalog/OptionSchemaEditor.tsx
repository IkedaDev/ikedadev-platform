import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { CatalogOptionAxis } from '../../types/api';
import { Button, Input } from '../../ui';

const MAX_AXES = 5;
const MAX_VALUES_PER_AXIS = 50;

export function normalizeOptionKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 40);
}

interface OptionSchemaEditorProps {
  value: CatalogOptionAxis[];
  onChange: (next: CatalogOptionAxis[]) => void;
  disabled?: boolean;
}

export function OptionSchemaEditor({ value, onChange, disabled = false }: OptionSchemaEditorProps) {
  const [draftValues, setDraftValues] = useState<Record<number, string>>({});

  const addAxis = () => {
    if (value.length >= MAX_AXES) return;
    const defaultLabel = value.length === 0 ? 'Color' : value.length === 1 ? 'Talla' : `Opción ${value.length + 1}`;
    const baseKey = normalizeOptionKey(defaultLabel) || `opcion_${value.length + 1}`;
    let uniqueKey = baseKey;
    let suffix = 2;
    while (value.some((a) => a.key === uniqueKey)) {
      uniqueKey = `${baseKey}_${suffix}`;
      suffix += 1;
    }
    onChange([...value, { key: uniqueKey, label: defaultLabel, values: [] }]);
  };

  const removeAxis = (index: number) => {
    onChange(value.filter((_, idx) => idx !== index));
    setDraftValues((prev) => {
      const next: Record<number, string> = {};
      Object.entries(prev).forEach(([k, v]) => {
        const num = Number(k);
        if (num < index) next[num] = v;
        else if (num > index) next[num - 1] = v;
      });
      return next;
    });
  };

  const updateAxisLabel = (index: number, label: string) => {
    const next = value.map((axis, idx) => {
      if (idx !== index) return axis;
      const autoKey = normalizeOptionKey(label);
      return {
        ...axis,
        label,
        key: autoKey || axis.key,
      };
    });
    onChange(next);
  };

  const updateAxisKey = (index: number, rawKey: string) => {
    const cleaned = normalizeOptionKey(rawKey);
    onChange(
      value.map((axis, idx) => (idx === index ? { ...axis, key: cleaned } : axis)),
    );
  };

  const addValuesToAxis = (index: number, rawInput: string) => {
    const parts = rawInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    const axis = value[index];
    if (!axis) return;
    const merged = [...axis.values];
    for (const part of parts) {
      if (merged.length >= MAX_VALUES_PER_AXIS) break;
      if (!merged.includes(part)) {
        merged.push(part);
      }
    }
    onChange(value.map((a, idx) => (idx === index ? { ...a, values: merged } : a)));
    setDraftValues((prev) => ({ ...prev, [index]: '' }));
  };

  const removeValueFromAxis = (axisIndex: number, valToRemove: string) => {
    onChange(
      value.map((axis, idx) =>
        idx === axisIndex
          ? { ...axis, values: axis.values.filter((v) => v !== valToRemove) }
          : axis,
      ),
    );
  };

  return (
    <div className="catalog-media-section">
      <div className="row-between row-wrap gap-sm">
        <div className="stack-xs min-w-0">
          <span className="field-label">
            Opciones / Atributos ({value.length} / {MAX_AXES})
          </span>
          <span className="text-xs text-muted">
            Opcional. Define ejes como Color o Talla para generar combinaciones de variantes.
          </span>
        </div>
        {value.length < MAX_AXES && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            disabled={disabled}
            onClick={addAxis}
          >
            Agregar eje
          </Button>
        )}
      </div>

      {value.length > 0 && (
        <div className="stack-sm">
          {value.map((axis, idx) => (
            <div key={idx} className="catalog-axis-card">
              <div className="catalog-axis-header">
                <div className="form-grid-2 min-w-0 flex-1">
                  <Input
                    label="Nombre del eje"
                    value={axis.label}
                    disabled={disabled}
                    onChange={(e) => updateAxisLabel(idx, e.target.value)}
                    placeholder="Ej: Color, Talla"
                  />
                  <Input
                    label="Clave interna"
                    value={axis.key}
                    disabled={disabled}
                    onChange={(e) => updateAxisKey(idx, e.target.value)}
                    placeholder="color"
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={14} />}
                  disabled={disabled}
                  onClick={() => removeAxis(idx)}
                  aria-label={`Eliminar eje ${axis.label || idx + 1}`}
                  title="Eliminar eje"
                />
              </div>

              <div className="stack-xs">
                <span className="text-xs text-muted">
                  Valores (escribe separados por coma o presiona Enter):
                </span>
                <div className="input-action-row">
                  <Input
                    aria-label={`Agregar valores para ${axis.label || `eje ${idx + 1}`}`}
                    value={draftValues[idx] ?? ''}
                    disabled={disabled}
                    onChange={(e) =>
                      setDraftValues((prev) => ({ ...prev, [idx]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        addValuesToAxis(idx, draftValues[idx] ?? '');
                      }
                    }}
                    placeholder="Ej: Negro, Blanco, Azul"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={disabled || !(draftValues[idx] ?? '').trim()}
                    onClick={() => addValuesToAxis(idx, draftValues[idx] ?? '')}
                  >
                    Añadir
                  </Button>
                </div>

                {axis.values.length > 0 ? (
                  <div className="catalog-axis-chips">
                    {axis.values.map((val) => (
                      <span key={val} className="catalog-chip">
                        <span>{val}</span>
                        <button
                          type="button"
                          className="catalog-chip-remove"
                          disabled={disabled}
                          aria-label={`Quitar ${val}`}
                          onClick={() => removeValueFromAxis(idx, val)}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-muted">
                    Agrega al menos un valor para este eje.
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
