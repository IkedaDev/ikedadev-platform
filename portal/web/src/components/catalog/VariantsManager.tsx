import { Image as ImageIcon, Plus, Save, Sparkles, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CatalogItemType,
  CatalogOptionAxis,
  CatalogVariant,
  CatalogVariantMutationPayload,
} from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  Select,
  StatusBadge,
  formatMoney,
  useModal,
  useToast,
} from '../../ui';
import { useMediaPicker } from '../shared/MediaPickerModal';
import { MediaDropzone } from '../shared/MediaDropzone';
import { filterDroppedFiles, uploadPreparedMediaFile } from '../../utils/mediaUpload';
import { sanitizeImageUrl } from '../../utils/url';
import { normalizeOptionKey } from './OptionSchemaEditor';

interface VariantDraft {
  id: string;
  name: string;
  sku: string;
  price_override: string;
  duration_override: string;
  attributes: Record<string, string>;
  image_url: string;
  display_order: string;
  is_active: boolean;
  dirty: boolean;
}

function variantToDraft(v: CatalogVariant): VariantDraft {
  return {
    id: v.id,
    name: v.name,
    sku: v.sku ?? '',
    price_override: v.price_override !== null && v.price_override !== undefined ? String(v.price_override) : '',
    duration_override:
      v.duration_override !== null && v.duration_override !== undefined
        ? String(v.duration_override)
        : '',
    attributes: { ...(v.attributes ?? {}) },
    image_url: v.image_url ?? '',
    display_order: String(v.display_order ?? 0),
    is_active: v.is_active,
    dirty: false,
  };
}

function canonicalAttributeKey(attrs: Record<string, string>): string {
  return Object.keys(attrs)
    .sort()
    .map((k) => `${k}=${attrs[k]}`)
    .join('|');
}

function cartesianProduct(axes: CatalogOptionAxis[]): Array<Record<string, string>> {
  const validAxes = axes.filter((a) => a.key && a.values.length > 0);
  if (validAxes.length === 0) return [];
  return validAxes.reduce<Array<Record<string, string>>>(
    (acc, axis) => {
      const next: Array<Record<string, string>> = [];
      for (const combo of acc) {
        for (const val of axis.values) {
          next.push({ ...combo, [axis.key]: val });
        }
      }
      return next;
    },
    [{}],
  );
}

interface SafeVariantThumbProps {
  src?: string | null;
  alt: string;
}

function SafeVariantThumb({ src, alt }: SafeVariantThumbProps) {
  const safeSrc = sanitizeImageUrl(src);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!safeSrc || failedSrc === safeSrc) {
    return <ImageIcon size={18} aria-hidden="true" />;
  }
  return (
    <img
      src={safeSrc}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(safeSrc)}
    />
  );
}

interface VariantsManagerProps {
  itemId: string;
  itemType: CatalogItemType;
  basePrice: number;
  currency: string;
  optionSchema: CatalogOptionAxis[];
  initialVariants?: CatalogVariant[];
  canWrite: boolean;
  canUploadMedia: boolean;
  onChanged?: () => void;
}

export function VariantsManager({
  itemId,
  itemType,
  basePrice,
  currency,
  optionSchema,
  initialVariants,
  canWrite,
  canUploadMedia,
  onChanged,
}: VariantsManagerProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const { openMediaPicker } = useMediaPicker();

  const [drafts, setDrafts] = useState<VariantDraft[]>(() =>
    (initialVariants ?? []).map(variantToDraft),
  );
  const [loading, setLoading] = useState(!initialVariants);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [addingManual, setAddingManual] = useState(false);
  const [customAttrInputs, setCustomAttrInputs] = useState<
    Record<string, { key: string; value: string }>
  >({});
  const [uploadingVariantId, setUploadingVariantId] = useState<string | null>(null);

  const handleVariantImageDrop = async (variantId: string, files: File[]) => {
    if (!canWrite || !canUploadMedia || uploadingVariantId !== null) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canWrite || !canUploadMedia,
      isUploading: uploadingVariantId !== null,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('Cada variante acepta 1 imagen; se subirá la primera imagen válida.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'Archivo no válido.');
      return;
    }

    setUploadingVariantId(variantId);
    try {
      const { asset } = await uploadPreparedMediaFile(filtered.accepted[0], 'catalog');
      updateDraft(variantId, 'image_url', asset.public_url);
      toast.success('Foto de variante subida. Recuerda guardar la variante.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la foto de variante.');
      }
    } finally {
      setUploadingVariantId(null);
    }
  };

  const loadVariants = useCallback(async () => {
    setLoading(true);
    try {
      const list = await bffClient.listItemVariants(itemId);
      setDrafts(list.map(variantToDraft));
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No pudimos cargar las variantes.');
      }
    } finally {
      setLoading(false);
    }
  }, [itemId, toast]);

  useEffect(() => {
    void loadVariants();
  }, [loadVariants]);

  const validAxes = useMemo(
    () => optionSchema.filter((a) => a.key.trim() && a.values.length > 0),
    [optionSchema],
  );

  const missingCombinations = useMemo(() => {
    if (validAxes.length === 0) return [];
    const existingKeys = new Set(drafts.map((d) => canonicalAttributeKey(d.attributes)));
    const allCombos = cartesianProduct(validAxes);
    return allCombos.filter((combo) => !existingKeys.has(canonicalAttributeKey(combo)));
  }, [validAxes, drafts]);

  const updateDraft = <K extends keyof VariantDraft>(
    variantId: string,
    key: K,
    value: VariantDraft[K],
  ) => {
    setDrafts((prev) =>
      prev.map((d) => (d.id === variantId ? { ...d, [key]: value, dirty: true } : d)),
    );
  };

  const updateDraftAttribute = (variantId: string, attrKey: string, attrVal: string) => {
    setDrafts((prev) =>
      prev.map((d) => {
        if (d.id !== variantId) return d;
        const nextAttrs = { ...d.attributes };
        if (!attrVal.trim()) {
          delete nextAttrs[attrKey];
        } else {
          nextAttrs[attrKey] = attrVal.trim();
        }
        return { ...d, attributes: nextAttrs, dirty: true };
      }),
    );
  };

  const handleAddManualVariant = async () => {
    if (addingManual) return;
    setAddingManual(true);
    try {
      const nextOrder = drafts.length;
      const defaultName =
        itemType === 'SERVICE' ? `Opción ${nextOrder + 1}` : `Variante ${nextOrder + 1}`;
      const created = await bffClient.createItemVariant(itemId, {
        name: defaultName,
        display_order: nextOrder,
        is_active: true,
      });
      setDrafts((prev) => [...prev, variantToDraft(created)]);
      toast.success(`Variante "${created.name}" creada.`);
      onChanged?.();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error creando variante.');
      }
    } finally {
      setAddingManual(false);
    }
  };

  const handleGenerateCombinations = async () => {
    if (generating || missingCombinations.length === 0) return;
    if (missingCombinations.length > 60) {
      toast.error(
        `Se detectaron ${missingCombinations.length} combinaciones faltantes. Reduce los valores para generar como máximo 60 por lote.`,
      );
      return;
    }

    setGenerating(true);
    let createdCount = 0;
    let failedCount = 0;
    const baseOrder = drafts.length;
    const newlyCreated: VariantDraft[] = [];

    try {
      for (let i = 0; i < missingCombinations.length; i += 1) {
        const combo = missingCombinations[i];
        const orderedLabel = validAxes
          .map((axis) => combo[axis.key])
          .filter(Boolean)
          .join(' / ');
        try {
          const created = await bffClient.createItemVariant(itemId, {
            name: orderedLabel || `Variante ${baseOrder + i + 1}`,
            attributes: combo,
            display_order: baseOrder + i,
            is_active: true,
          });
          newlyCreated.push(variantToDraft(created));
          createdCount += 1;
        } catch {
          failedCount += 1;
        }
      }

      if (newlyCreated.length > 0) {
        setDrafts((prev) => [...prev, ...newlyCreated]);
        onChanged?.();
      }
      if (failedCount > 0) {
        toast.warning(
          `Se crearon ${createdCount} combinaciones y fallaron ${failedCount}.`,
        );
      } else {
        toast.success(`Se generaron ${createdCount} combinaciones de variantes.`);
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveVariant = async (draft: VariantDraft) => {
    if (busyId === draft.id) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      toast.error('El nombre de la variante es obligatorio.');
      return;
    }

    const parsedPrice =
      draft.price_override.trim() === '' ? null : Number.parseInt(draft.price_override.trim(), 10);
    if (parsedPrice !== null && (!Number.isFinite(parsedPrice) || parsedPrice < 0)) {
      toast.error('El precio override debe ser un entero >= 0.');
      return;
    }

    const parsedDuration =
      itemType !== 'SERVICE' || draft.duration_override.trim() === ''
        ? null
        : Number.parseInt(draft.duration_override.trim(), 10);
    if (parsedDuration !== null && (!Number.isFinite(parsedDuration) || parsedDuration <= 0)) {
      toast.error('La duración override debe ser un entero > 0.');
      return;
    }

    const parsedOrder = Number.parseInt(draft.display_order.trim() || '0', 10);

    const payload: CatalogVariantMutationPayload = {
      name: trimmedName,
      sku: draft.sku.trim() ? draft.sku.trim() : null,
      price_override: parsedPrice,
      duration_override: itemType === 'SERVICE' ? parsedDuration : undefined,
      attributes: draft.attributes,
      image_url: draft.image_url.trim() ? draft.image_url.trim() : null,
      display_order: Number.isFinite(parsedOrder) ? parsedOrder : 0,
      is_active: draft.is_active,
    };

    setBusyId(draft.id);
    try {
      const updated = await bffClient.updateItemVariant(itemId, draft.id, payload);
      setDrafts((prev) => prev.map((d) => (d.id === draft.id ? variantToDraft(updated) : d)));
      toast.success(`Variante "${updated.name}" guardada.`);
      onChanged?.();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error guardando variante.');
      }
    } finally {
      setBusyId((prev) => (prev === draft.id ? null : prev));
    }
  };

  const handleDeleteVariant = async (draft: VariantDraft) => {
    if (busyId === draft.id) return;
    const ok = await confirm({
      title: 'Eliminar variante',
      message: `¿Seguro que deseas eliminar la variante "${draft.name}"?`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
    });
    if (!ok) return;

    setBusyId(draft.id);
    try {
      await bffClient.deleteItemVariant(itemId, draft.id);
      setDrafts((prev) => prev.filter((d) => d.id !== draft.id));
      toast.success(`Variante "${draft.name}" eliminada.`);
      onChanged?.();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error eliminando variante.');
      }
    } finally {
      setBusyId((prev) => (prev === draft.id ? null : prev));
    }
  };

  const schemaKeys = useMemo(() => new Set(validAxes.map((a) => a.key)), [validAxes]);

  return (
    <div className="catalog-media-section">
      <div className="row-between row-wrap gap-sm">
        <div className="stack-xs min-w-0">
          <span className="field-label">Variantes ({drafts.length})</span>
          <span className="text-xs text-muted">
            Configura variantes con SKU, precio, foto o atributos propios.
          </span>
        </div>
        {canWrite && (
          <div className="row-xs row-wrap">
            {validAxes.length > 0 && missingCombinations.length > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Sparkles size={14} />}
                isLoading={generating}
                disabled={generating || addingManual}
                onClick={() => void handleGenerateCombinations()}
              >
                Generar combinaciones ({missingCombinations.length})
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Plus size={14} />}
              isLoading={addingManual}
              disabled={generating || addingManual}
              onClick={() => void handleAddManualVariant()}
            >
              Agregar variante
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <span className="text-xs text-muted">Cargando variantes...</span>
      ) : drafts.length === 0 ? (
        <span className="text-xs text-muted">
          Sin variantes aún. Puedes agregar una manualmente o definir ejes arriba y generar combinaciones.
        </span>
      ) : (
        <div className="stack-sm">
          {drafts.map((draft) => {
            const isBusy = busyId === draft.id;
            const extraAttrEntries = Object.entries(draft.attributes).filter(
              ([k]) => !schemaKeys.has(k),
            );
            const customInput = customAttrInputs[draft.id] ?? { key: '', value: '' };

            return (
              <div key={draft.id} className="catalog-variant-card">
                <MediaDropzone
                  variant="overlay"
                  multiple={false}
                  disabled={!canWrite || !canUploadMedia || isBusy}
                  isUploading={uploadingVariantId === draft.id}
                  uploadingLabel="Subiendo foto de variante..."
                  overlayLabel="Suelta aquí la foto de esta variante"
                  onFilesSelected={(files) => {
                    void handleVariantImageDrop(draft.id, files);
                  }}
                >
                  <div className="catalog-variant-header">
                  <div className="row-sm min-w-0">
                    <div className="catalog-variant-thumb">
                      <SafeVariantThumb src={draft.image_url} alt={draft.name} />
                    </div>
                    <div className="stack-xs min-w-0">
                      <span className="font-semibold truncate">{draft.name || 'Sin nombre'}</span>
                      <div className="row-xs row-wrap">
                        <StatusBadge
                          label={draft.is_active ? 'Activa' : 'Inactiva'}
                          tone={draft.is_active ? 'green' : 'gray'}
                        />
                        {draft.dirty && <StatusBadge label="Sin guardar" tone="amber" />}
                      </div>
                    </div>
                  </div>

                  {canWrite && (
                    <div className="row-xs row-wrap">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        icon={<Save size={13} />}
                        isLoading={isBusy}
                        disabled={isBusy}
                        onClick={() => void handleSaveVariant(draft)}
                      >
                        Guardar
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        icon={<Trash2 size={13} />}
                        disabled={isBusy}
                        onClick={() => void handleDeleteVariant(draft)}
                        aria-label={`Eliminar variante ${draft.name}`}
                        title="Eliminar variante"
                      />
                    </div>
                  )}
                  </div>
                </MediaDropzone>

                <div className="form-grid-2">
                  <Input
                    label="Nombre"
                    value={draft.name}
                    disabled={!canWrite || isBusy}
                    onChange={(e) => updateDraft(draft.id, 'name', e.target.value)}
                    placeholder="Ej: Negro / M"
                  />
                  <Input
                    label="SKU (opcional)"
                    value={draft.sku}
                    disabled={!canWrite || isBusy}
                    onChange={(e) => updateDraft(draft.id, 'sku', e.target.value)}
                    placeholder="Vacío para limpiar"
                  />
                </div>

                <div className="form-grid-2">
                  <Input
                    label="Precio override"
                    type="number"
                    min={0}
                    value={draft.price_override}
                    disabled={!canWrite || isBusy}
                    onChange={(e) => updateDraft(draft.id, 'price_override', e.target.value)}
                    placeholder={`Hereda ${formatMoney(basePrice, currency)}`}
                  />
                  {itemType === 'SERVICE' ? (
                    <Input
                      label="Duración override (min)"
                      type="number"
                      min={1}
                      value={draft.duration_override}
                      disabled={!canWrite || isBusy}
                      onChange={(e) => updateDraft(draft.id, 'duration_override', e.target.value)}
                      placeholder="Hereda del servicio"
                    />
                  ) : (
                    <Input
                      label="Orden"
                      type="number"
                      value={draft.display_order}
                      disabled={!canWrite || isBusy}
                      onChange={(e) => updateDraft(draft.id, 'display_order', e.target.value)}
                    />
                  )}
                </div>

                {itemType === 'SERVICE' && (
                  <div className="form-grid-2">
                    <Input
                      label="Orden"
                      type="number"
                      value={draft.display_order}
                      disabled={!canWrite || isBusy}
                      onChange={(e) => updateDraft(draft.id, 'display_order', e.target.value)}
                    />
                  </div>
                )}

                {validAxes.length > 0 && (
                  <div className="form-grid-2">
                    {validAxes.map((axis) => (
                      <Select
                        key={axis.key}
                        label={axis.label}
                        value={draft.attributes[axis.key] ?? ''}
                        disabled={!canWrite || isBusy}
                        onChange={(e) =>
                          updateDraftAttribute(draft.id, axis.key, e.target.value)
                        }
                      >
                        <option value="">Sin definir</option>
                        {axis.values.map((val) => (
                          <option key={val} value={val}>
                            {val}
                          </option>
                        ))}
                      </Select>
                    ))}
                  </div>
                )}

                {(extraAttrEntries.length > 0 || canWrite) && (
                  <div className="stack-xs">
                    {extraAttrEntries.length > 0 && (
                      <div className="catalog-axis-chips">
                        {extraAttrEntries.map(([k, v]) => (
                          <span key={k} className="catalog-chip">
                            <span>
                              {k}: {v}
                            </span>
                            {canWrite && (
                              <button
                                type="button"
                                className="catalog-chip-remove"
                                disabled={isBusy}
                                aria-label={`Quitar atributo ${k}`}
                                onClick={() => updateDraftAttribute(draft.id, k, '')}
                              >
                                <X size={11} />
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                    {canWrite && (
                      <div className="catalog-extra-attr-row">
                        <Input
                          aria-label="Clave atributo extra"
                          placeholder="Atributo extra (ej: material)"
                          value={customInput.key}
                          disabled={isBusy}
                          onChange={(e) =>
                            setCustomAttrInputs((prev) => ({
                              ...prev,
                              [draft.id]: { ...customInput, key: e.target.value },
                            }))
                          }
                        />
                        <Input
                          aria-label="Valor atributo extra"
                          placeholder="Valor (ej: Algodón)"
                          value={customInput.value}
                          disabled={isBusy}
                          onChange={(e) =>
                            setCustomAttrInputs((prev) => ({
                              ...prev,
                              [draft.id]: { ...customInput, value: e.target.value },
                            }))
                          }
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={
                            isBusy ||
                            !normalizeOptionKey(customInput.key) ||
                            !customInput.value.trim()
                          }
                          onClick={() => {
                            const normKey = normalizeOptionKey(customInput.key);
                            if (!normKey || !customInput.value.trim()) return;
                            updateDraftAttribute(draft.id, normKey, customInput.value);
                            setCustomAttrInputs((prev) => ({
                              ...prev,
                              [draft.id]: { key: '', value: '' },
                            }));
                          }}
                        >
                          Añadir
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                <div className="row-between row-wrap gap-sm">
                  <div className="row-xs row-wrap">
                    {canWrite && (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<ImageIcon size={13} />}
                          disabled={isBusy}
                          onClick={() =>
                            openMediaPicker({
                              context: 'catalog',
                              title: `Imagen para ${draft.name || 'variante'}`,
                              allowUpload: canUploadMedia,
                              onSelect: (url) => updateDraft(draft.id, 'image_url', url),
                            })
                          }
                        >
                          {draft.image_url ? 'Cambiar foto' : 'Elegir foto'}
                        </Button>
                        {draft.image_url && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 size={13} />}
                            disabled={isBusy}
                            onClick={() => updateDraft(draft.id, 'image_url', '')}
                          >
                            Quitar
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                  <Checkbox
                    checked={draft.is_active}
                    disabled={!canWrite || isBusy}
                    onChange={(e) => updateDraft(draft.id, 'is_active', e.target.checked)}
                    label="Variante activa"
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
