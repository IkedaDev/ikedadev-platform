import { AlertCircle, Layers, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { bffClient } from '../../api/bffClient';
import type {
  CatalogItem,
  CatalogVariant,
  Category,
  OfferTargetInput,
  TargetScopeType,
} from '../../types/api';
import { Button, Select, StatusBadge } from '../../ui';

export interface OfferTargetsSelectorProps {
  value: OfferTargetInput[];
  catalogAvailable: boolean;
  disabled?: boolean;
  onChange: (next: OfferTargetInput[]) => void;
}

const SCOPE_LABELS: Record<TargetScopeType, string> = {
  ALL: 'Todo el negocio',
  CATEGORY: 'Categoría',
  ITEM: 'Producto / Servicio',
  VARIANT: 'Variante específica',
};

export function OfferTargetsSelector({
  value,
  catalogAvailable,
  disabled = false,
  onChange,
}: OfferTargetsSelectorProps) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [variantsByItem, setVariantsByItem] = useState<Record<string, CatalogVariant[]>>({});
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  const [scopeToAdd, setScopeToAdd] = useState<Exclude<TargetScopeType, 'ALL'>>('ITEM');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [selectedVariantId, setSelectedVariantId] = useState('');

  const isGlobal = value.length === 1 && value[0]?.scope_type === 'ALL';
  const hasSpecificTargets = value.some((t) => t.scope_type !== 'ALL');

  // Only load catalog options when catalog module is active AND user has catalog:read
  useEffect(() => {
    if (!catalogAvailable) return;
    let cancelled = false;
    setLoadingCatalog(true);
    Promise.all([
      bffClient.listCategories(),
      bffClient.searchItems({ pagination: { page: 1, limit: 100 } }),
    ])
      .then(([cats, itemsRes]) => {
        if (cancelled) return;
        setCategories(cats);
        setItems(itemsRes.data);
      })
      .catch(() => {
        // Handled globally by bffClient toast
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });
    return () => {
      cancelled = true;
    };
  }, [catalogAvailable]);

  // Lazy load variants for the selected item when scopeToAdd === 'VARIANT'
  useEffect(() => {
    if (!catalogAvailable || scopeToAdd !== 'VARIANT' || !selectedItemId) return;
    if (variantsByItem[selectedItemId]) return;
    let cancelled = false;
    bffClient
      .listItemVariants(selectedItemId)
      .then((vars) => {
        if (cancelled) return;
        setVariantsByItem((prev) => ({ ...prev, [selectedItemId]: vars }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [catalogAvailable, scopeToAdd, selectedItemId, variantsByItem]);

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories],
  );
  const itemMap = useMemo(() => new Map(items.map((it) => [it.id, it.name])), [items]);
  const variantMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const [itemId, list] of Object.entries(variantsByItem)) {
      const parentName = itemMap.get(itemId) ?? '';
      for (const v of list) {
        m.set(v.id, parentName ? `${parentName} — ${v.name}` : v.name);
      }
    }
    return m;
  }, [variantsByItem, itemMap]);

  const describeTarget = (t: OfferTargetInput): string => {
    if (t.scope_type === 'ALL') return 'Todo el catálogo / negocio';
    const tid = t.target_id ?? '';
    if (t.scope_type === 'CATEGORY') return categoryMap.get(tid) ?? `Categoría (${tid.slice(0, 8)}…)`;
    if (t.scope_type === 'ITEM') return itemMap.get(tid) ?? `Ítem (${tid.slice(0, 8)}…)`;
    return variantMap.get(tid) ?? `Variante (${tid.slice(0, 8)}…)`;
  };

  const handleModeGlobal = () => {
    if (disabled) return;
    onChange([{ scope_type: 'ALL', target_id: null }]);
  };

  const handleModeSpecific = () => {
    if (disabled || !catalogAvailable) return;
    if (isGlobal) {
      onChange([]);
    }
  };

  const handleAddTarget = () => {
    if (disabled || !catalogAvailable) return;
    const targetId =
      scopeToAdd === 'CATEGORY'
        ? selectedCategoryId
        : scopeToAdd === 'ITEM'
          ? selectedItemId
          : selectedVariantId;
    if (!targetId) return;

    const currentSpecific = value.filter((t) => t.scope_type !== 'ALL');
    const duplicate = currentSpecific.some(
      (t) => t.scope_type === scopeToAdd && t.target_id === targetId,
    );
    if (duplicate) return;

    onChange([...currentSpecific, { scope_type: scopeToAdd, target_id: targetId }]);
    setSelectedCategoryId('');
    setSelectedVariantId('');
  };

  const handleRemoveTarget = (idx: number) => {
    if (disabled) return;
    const next = value.filter((_, i) => i !== idx);
    onChange(next.length > 0 ? next : [{ scope_type: 'ALL', target_id: null }]);
  };

  // Resilient downgrade when catalog is disabled or unreadable
  if (!catalogAvailable) {
    return (
      <div className="offer-section-card stack-sm">
        <div className="row-sm">
          <Layers size={16} className="text-muted" />
          <span className="font-semibold text-sm">Alcance de la oferta</span>
        </div>

        {hasSpecificTargets ? (
          <div className="offer-inline-alert is-warning stack-xs">
            <div className="row-xs">
              <AlertCircle size={15} />
              <span className="font-semibold text-xs">
                Catálogo inactivo — alcances existentes preservados
              </span>
            </div>
            <p className="text-xs">
              Esta oferta mantiene {value.length} objetivo(s) específico(s) configurado(s) previamente.
              Si guardas otros cambios, se conservarán intactos.
            </p>
            {!disabled && (
              <div className="row-end">
                <Button type="button" variant="secondary" size="sm" onClick={handleModeGlobal}>
                  Cambiar a Todo el negocio (ALL)
                </Button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted">
            Aplica a <strong>todo el negocio (ALL)</strong>. Activa el módulo de Catálogo (y el
            permiso de lectura) para segmentar por categorías, ítems o variantes.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="offer-section-card stack-sm">
      <div className="row-between row-wrap">
        <div className="row-sm">
          <Layers size={16} className="text-muted" />
          <span className="font-semibold text-sm">Alcance de la oferta</span>
        </div>
        <div className="row-xs">
          <Button
            type="button"
            variant={isGlobal ? 'primary' : 'secondary'}
            size="sm"
            disabled={disabled}
            onClick={handleModeGlobal}
          >
            Todo el catálogo
          </Button>
          <Button
            type="button"
            variant={!isGlobal ? 'primary' : 'secondary'}
            size="sm"
            disabled={disabled}
            onClick={handleModeSpecific}
          >
            Objetivos específicos
          </Button>
        </div>
      </div>

      {!isGlobal && (
        <div className="stack-sm">
          <div className="form-grid-2">
            <Select
              label="Tipo de objetivo"
              value={scopeToAdd}
              disabled={disabled || loadingCatalog}
              onChange={(e) => {
                setScopeToAdd(e.target.value as Exclude<TargetScopeType, 'ALL'>);
                setSelectedCategoryId('');
                setSelectedItemId('');
                setSelectedVariantId('');
              }}
            >
              <option value="CATEGORY">Categoría</option>
              <option value="ITEM">Producto / Servicio</option>
              <option value="VARIANT">Variante específica</option>
            </Select>

            {scopeToAdd === 'CATEGORY' && (
              <Select
                label="Categoría"
                value={selectedCategoryId}
                disabled={disabled || loadingCatalog}
                onChange={(e) => setSelectedCategoryId(e.target.value)}
              >
                <option value="">Selecciona una categoría…</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </Select>
            )}

            {scopeToAdd === 'ITEM' && (
              <Select
                label="Producto / Servicio"
                value={selectedItemId}
                disabled={disabled || loadingCatalog}
                onChange={(e) => setSelectedItemId(e.target.value)}
              >
                <option value="">Selecciona un ítem…</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </Select>
            )}

            {scopeToAdd === 'VARIANT' && (
              <Select
                label="Ítem padre"
                value={selectedItemId}
                disabled={disabled || loadingCatalog}
                onChange={(e) => {
                  setSelectedItemId(e.target.value);
                  setSelectedVariantId('');
                }}
              >
                <option value="">Selecciona un ítem…</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </Select>
            )}
          </div>

          {scopeToAdd === 'VARIANT' && selectedItemId && (
            <Select
              label="Variante"
              value={selectedVariantId}
              disabled={disabled}
              onChange={(e) => setSelectedVariantId(e.target.value)}
            >
              <option value="">Selecciona una variante…</option>
              {(variantsByItem[selectedItemId] ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          )}

          {!disabled && (
            <div className="row-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={handleAddTarget}
              >
                Agregar objetivo
              </Button>
            </div>
          )}

          {value.length === 0 ? (
            <p className="text-xs text-muted">
              Agrega al menos una categoría, ítem o variante (o vuelve a &quot;Todo el catálogo&quot;).
            </p>
          ) : (
            <div className="stack-xs">
              {value.map((t, idx) => (
                <div key={`${t.scope_type}-${t.target_id ?? idx}`} className="offer-target-pill">
                  <div className="row-sm min-w-0">
                    <StatusBadge label={SCOPE_LABELS[t.scope_type]} tone="blue" />
                    <span className="text-sm truncate">{describeTarget(t)}</span>
                  </div>
                  {!disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={14} />}
                      onClick={() => handleRemoveTarget(idx)}
                      aria-label="Quitar objetivo"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
