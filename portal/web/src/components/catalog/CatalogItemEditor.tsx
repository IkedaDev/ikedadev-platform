import {
  ArrowLeft,
  CalendarClock,
  Image as ImageIcon,
  Layers,
  Package,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CatalogItem,
  CatalogItemMutationPayload,
  CatalogItemType,
  CatalogOptionAxis,
  Category,
} from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  Select,
  StatusBadge,
  Textarea,
  useModal,
  useToast,
  type StatusTone,
} from '../../ui';
import { sanitizeImageUrl } from '../../utils/url';
import { useMediaPicker } from '../shared/MediaPickerModal';
import { MediaDropzone } from '../shared/MediaDropzone';
import { filterDroppedFiles, uploadPreparedMediaFile } from '../../utils/mediaUpload';
import { OptionSchemaEditor } from './OptionSchemaEditor';
import { VariantsManager } from './VariantsManager';

const CURRENCY_OPTIONS = ['CLP', 'ARS', 'USD'];
const MAX_GALLERY_IMAGES = 8;

const ITEM_TYPE_META: Record<
  CatalogItemType,
  { label: string; hint: string; tone: StatusTone }
> = {
  SERVICE: {
    label: 'Servicio',
    hint: 'Agendable con duración',
    tone: 'blue',
  },
  PRODUCT: {
    label: 'Producto',
    hint: 'Físico o digital',
    tone: 'green',
  },
  BUNDLE: {
    label: 'Paquete',
    hint: 'Combinación de ítems',
    tone: 'amber',
  },
};

interface ItemFormState {
  name: string;
  sku: string;
  description: string;
  category_id: string;
  image_url: string;
  gallery_urls: string[];
  base_price: string;
  currency: string;
  item_type: CatalogItemType;
  duration_minutes: string;
  buffer_minutes: string;
  unit_of_measure: string;
  track_inventory: boolean;
  is_active: boolean;
  option_schema: CatalogOptionAxis[];
}

function buildInitialForm(
  item: CatalogItem | null,
  categories: Category[],
  defaultCurrency: string,
): ItemFormState {
  if (item) {
    return {
      name: item.name,
      sku: item.sku ?? '',
      description: item.description ?? '',
      category_id: item.category_id ?? '',
      image_url: item.image_url ?? '',
      gallery_urls: item.gallery_urls ?? [],
      base_price: String(item.base_price),
      currency: item.currency,
      item_type: item.item_type,
      duration_minutes: String(item.duration_minutes ?? 30),
      buffer_minutes: String(item.buffer_minutes ?? 0),
      unit_of_measure: item.unit_of_measure ?? 'UNIT',
      track_inventory: Boolean(item.track_inventory),
      is_active: item.is_active,
      option_schema: item.option_schema ?? [],
    };
  }
  return {
    name: '',
    sku: '',
    description: '',
    category_id: categories[0]?.id ?? '',
    image_url: '',
    gallery_urls: [],
    base_price: '25000',
    currency: defaultCurrency || 'CLP',
    item_type: 'PRODUCT',
    duration_minutes: '45',
    buffer_minutes: '10',
    unit_of_measure: 'UNIT',
    track_inventory: false,
    is_active: true,
    option_schema: [],
  };
}

export interface CatalogItemEditorProps {
  initialItem: CatalogItem | null;
  categories: Category[];
  defaultCurrency: string;
  canWrite: boolean;
  canUploadMedia: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => void;
  onDeleted?: () => void;
  onClose: (force?: boolean) => void;
}

export function CatalogItemEditor({
  initialItem,
  categories,
  defaultCurrency,
  canWrite,
  canUploadMedia,
  onDirtyChange,
  onSaved,
  onDeleted,
  onClose,
}: CatalogItemEditorProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const { openMediaPicker } = useMediaPicker();

  const [activeItem, setActiveItem] = useState<CatalogItem | null>(initialItem);
  const [form, setForm] = useState<ItemFormState>(() =>
    buildInitialForm(initialItem, categories, defaultCurrency),
  );
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);

  const safeCover = sanitizeImageUrl(form.image_url);
  const canDropImages = canWrite && canUploadMedia;

  const handleCoverDrop = async (files: File[]) => {
    if (!canDropImages || isBusy || uploadingCover) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canDropImages,
      isUploading: uploadingCover,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('Solo se puede usar 1 imagen principal; se subirá la primera imagen válida.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'Archivo no válido.');
      return;
    }

    setUploadingCover(true);
    try {
      const { asset } = await uploadPreparedMediaFile(filtered.accepted[0], 'catalog');
      updateField('image_url', asset.public_url);
      toast.success('Imagen principal subida correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la imagen principal.');
      }
    } finally {
      setUploadingCover(false);
    }
  };

  const handleGalleryDrop = async (files: File[]) => {
    if (!canDropImages || isBusy || uploadingGallery) return;
    const remainingSlots = Math.max(0, MAX_GALLERY_IMAGES - form.gallery_urls.length);
    const filtered = filterDroppedFiles(files, {
      multiple: true,
      maxFiles: remainingSlots,
      disabled: !canDropImages,
      isUploading: uploadingGallery,
    });

    if (filtered.blockedReason === 'limit_reached') {
      toast.error(`Máximo ${MAX_GALLERY_IMAGES} imágenes en la galería.`);
      return;
    }
    if (filtered.ignoredExtraCount > 0) {
      toast.info(
        `Solo quedan ${remainingSlots} cupo(s) en la galería; se subirán las primeras ${remainingSlots} imágenes.`,
      );
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'No se detectaron imágenes válidas.');
      return;
    }

    setUploadingGallery(true);
    const failures: string[] = filtered.rejected.map((r) => r.reason);
    let addedCount = 0;

    try {
      for (const file of filtered.accepted) {
        try {
          const { asset } = await uploadPreparedMediaFile(file, 'catalog');
          const url = asset.public_url.trim();
          if (url) {
            setForm((prev) => {
              if (
                prev.gallery_urls.includes(url) ||
                prev.gallery_urls.length >= MAX_GALLERY_IMAGES
              ) {
                return prev;
              }
              return { ...prev, gallery_urls: [...prev.gallery_urls, url] };
            });
            setIsDirty(true);
            addedCount += 1;
          }
        } catch (err) {
          failures.push(err instanceof Error ? err.message : `${file.name}: error al subir.`);
        }
      }

      if (addedCount > 0 && failures.length === 0) {
        toast.success(
          addedCount === 1
            ? '1 imagen agregada a la galería.'
            : `${addedCount} imágenes agregadas a la galería.`,
        );
      } else if (addedCount > 0) {
        toast.info(
          `Se agregaron ${addedCount} imagen(es) y ${failures.length} fallaron: ${failures[0]}`,
        );
      } else if (failures.length > 0) {
        toast.error(failures[0]);
      }
    } finally {
      setUploadingGallery(false);
    }
  };

  useEffect(() => {
    setCoverBroken(false);
  }, [form.image_url]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const currencyList = useMemo(
    () =>
      CURRENCY_OPTIONS.includes(form.currency)
        ? CURRENCY_OPTIONS
        : [form.currency, ...CURRENCY_OPTIONS],
    [form.currency],
  );

  const updateField = <K extends keyof ItemFormState>(key: K, value: ItemFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setIsDirty(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite || saving || deleting) return;
    setFormError(null);

    if (!form.name.trim()) {
      setFormError('El nombre del ítem es obligatorio.');
      return;
    }

    const sanitizedSchema = form.option_schema
      .map((axis) => ({
        key: axis.key.trim(),
        label: axis.label.trim(),
        values: axis.values.map((v) => v.trim()).filter(Boolean),
      }))
      .filter((axis) => axis.label || axis.values.length > 0);

    for (const axis of sanitizedSchema) {
      if (!axis.key || !axis.label || axis.values.length === 0) {
        setFormError(
          `El eje "${axis.label || axis.key || 'sin nombre'}" debe tener nombre, clave y al menos un valor.`,
        );
        return;
      }
    }

    const payload: CatalogItemMutationPayload = {
      name: form.name.trim(),
      sku: form.sku.trim() || null,
      description: form.description.trim() || null,
      category_id: form.category_id || null,
      image_url: form.image_url.trim() || null,
      gallery_urls: form.gallery_urls,
      base_price: Number(form.base_price) || 0,
      currency: form.currency.trim().toUpperCase() || defaultCurrency || 'CLP',
      item_type: form.item_type,
      is_active: form.is_active,
      option_schema: sanitizedSchema,
    };

    if (form.item_type === 'SERVICE') {
      payload.duration_minutes = Number(form.duration_minutes) || 30;
      payload.buffer_minutes = Number(form.buffer_minutes) || 0;
    } else if (form.item_type === 'PRODUCT') {
      payload.unit_of_measure = form.unit_of_measure.trim() || null;
      payload.track_inventory = form.track_inventory;
    } else if (form.item_type === 'BUNDLE') {
      payload.items = activeItem?.items ?? [];
    }

    setSaving(true);
    try {
      if (activeItem) {
        const updated = await bffClient.updateItem(activeItem.id, payload);
        setActiveItem(updated);
        setIsDirty(false);
        toast.success(`"${updated.name}" actualizado.`);
        onSaved();
      } else {
        const created = await bffClient.createItem(payload);
        setActiveItem(created);
        setIsDirty(false);
        toast.success(`"${created.name}" creado. Ya puedes agregar variantes si lo necesitas.`);
        onSaved();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar el ítem.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!activeItem || !canWrite || deleting || saving) return;
    const ok = await confirm({
      title: 'Eliminar del catálogo',
      message: `¿Seguro que deseas eliminar "${activeItem.name}"? Esta acción quitará el ítem y sus variantes del catálogo.`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setDeleting(true);
    try {
      await bffClient.deleteItem(activeItem.id);
      toast.success(`"${activeItem.name}" eliminado del catálogo.`);
      setIsDirty(false);
      onDeleted?.();
      onClose(true);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el ítem.');
      }
    } finally {
      setDeleting(false);
    }
  };

  const typeInfo = ITEM_TYPE_META[form.item_type];
  const isBusy = saving || deleting;

  return (
    <form className="editor-workspace" onSubmit={handleSubmit}>
      {/* Sticky Top Bar */}
      <div className="editor-workspace-bar">
        <div className="editor-workspace-bar-left">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<ArrowLeft size={15} />}
            onClick={() => onClose(false)}
            disabled={isBusy}
          >
            Volver a Catálogo
          </Button>
          <div className="editor-workspace-heading">
            <h1 className="editor-workspace-title truncate">
              {form.name.trim() || (activeItem ? activeItem.name : 'Nuevo ítem')}
            </h1>
            <div className="row-xs row-wrap">
              <StatusBadge label={typeInfo.label} tone={typeInfo.tone} />
              <StatusBadge
                label={form.is_active ? 'Activo' : 'Inactivo'}
                tone={form.is_active ? 'emerald' : 'gray'}
              />
              {isDirty && canWrite && (
                <span className="editor-unsaved-badge">Cambios sin guardar</span>
              )}
            </div>
          </div>
        </div>

        <div className="editor-workspace-bar-actions">
          {activeItem && canWrite && (
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 size={14} />}
              isLoading={deleting}
              disabled={isBusy}
              onClick={() => void handleDelete()}
            >
              Eliminar
            </Button>
          )}
          {canWrite && (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Save size={14} />}
              isLoading={saving}
              disabled={!form.name.trim() || isBusy}
            >
              {activeItem ? 'Guardar cambios' : 'Crear ítem'}
            </Button>
          )}
        </div>
      </div>

      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      {/* 2-Column Workspace */}
      <div className="editor-workspace-grid">
        {/* Main Column */}
        <div className="editor-workspace-main stack-md">
          {/* Información general */}
          <section className="editor-workspace-card stack-md">
            <div className="stack-xs">
              <h2 className="text-sm font-semibold">Información general</h2>
              <span className="text-xs text-muted">
                Elige el tipo de ítem y completa los datos principales que verán tus clientes.
              </span>
            </div>

            <div className="catalog-type-selector" role="radiogroup" aria-label="Tipo de ítem">
              {(
                [
                  { type: 'PRODUCT', icon: <Package size={16} /> },
                  { type: 'SERVICE', icon: <CalendarClock size={16} /> },
                  { type: 'BUNDLE', icon: <Layers size={16} /> },
                ] as const
              ).map(({ type, icon }) => {
                const meta = ITEM_TYPE_META[type];
                const selected = form.item_type === type;
                return (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!canWrite || isBusy}
                    className={`catalog-type-option ${selected ? 'is-selected' : ''}`}
                    onClick={() => updateField('item_type', type)}
                  >
                    <span className="catalog-type-option-icon">{icon}</span>
                    <span className="catalog-type-option-text">
                      <span className="font-semibold">{meta.label}</span>
                      <span className="text-xs text-muted">{meta.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <Input
              label="Nombre"
              required
              disabled={!canWrite || isBusy}
              value={form.name}
              onChange={(e) => updateField('name', e.target.value)}
              placeholder={
                form.item_type === 'SERVICE'
                  ? 'Ej: Masaje Descontracturante 60 min'
                  : 'Ej: Polera Algodón Orgánico'
              }
            />

            <Textarea
              label="Descripción"
              rows={3}
              disabled={!canWrite || isBusy}
              value={form.description}
              onChange={(e) => updateField('description', e.target.value)}
              placeholder="Detalle comercial, materiales, beneficios o qué incluye..."
            />

            <div className="form-grid-2">
              <Input
                label="Precio base"
                required
                type="number"
                min={0}
                disabled={!canWrite || isBusy}
                value={form.base_price}
                onChange={(e) => updateField('base_price', e.target.value)}
              />
              <Select
                label="Moneda"
                disabled={!canWrite || isBusy}
                value={form.currency}
                onChange={(e) => updateField('currency', e.target.value)}
              >
                {currencyList.map((curr) => (
                  <option key={curr} value={curr}>
                    {curr}
                  </option>
                ))}
              </Select>
            </div>

            {form.item_type === 'SERVICE' && (
              <div className="form-grid-2">
                <Input
                  label="Duración (min)"
                  required
                  type="number"
                  min={1}
                  disabled={!canWrite || isBusy}
                  value={form.duration_minutes}
                  onChange={(e) => updateField('duration_minutes', e.target.value)}
                />
                <Input
                  label="Tiempo entre citas (min)"
                  type="number"
                  min={0}
                  disabled={!canWrite || isBusy}
                  value={form.buffer_minutes}
                  onChange={(e) => updateField('buffer_minutes', e.target.value)}
                />
              </div>
            )}

            {form.item_type === 'PRODUCT' && (
              <div className="form-grid-2">
                <Input
                  label="Unidad de medida"
                  disabled={!canWrite || isBusy}
                  value={form.unit_of_measure}
                  onChange={(e) => updateField('unit_of_measure', e.target.value)}
                  placeholder="Unidad, ml, kg..."
                />
                <div className="catalog-checkbox-align">
                  <Checkbox
                    checked={form.track_inventory}
                    disabled={!canWrite || isBusy}
                    onChange={(e) => updateField('track_inventory', e.target.checked)}
                    label="Controlar stock"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Opciones y Variantes */}
          <section className="editor-workspace-card stack-md">
            <div className="stack-xs">
              <h2 className="text-sm font-semibold">Opciones y Variantes</h2>
              <span className="text-xs text-muted">
                Agrega ejes como Color y Talla o crea variantes individuales con precio, SKU o foto propia.
              </span>
            </div>

            <OptionSchemaEditor
              value={form.option_schema}
              onChange={(next) => updateField('option_schema', next)}
              disabled={isBusy || !canWrite}
            />

            {activeItem ? (
              <VariantsManager
                itemId={activeItem.id}
                itemType={form.item_type}
                basePrice={Number(form.base_price) || 0}
                currency={form.currency || defaultCurrency || 'CLP'}
                optionSchema={form.option_schema}
                initialVariants={activeItem.variants}
                canWrite={canWrite}
                canUploadMedia={canUploadMedia}
                onChanged={onSaved}
              />
            ) : (
              <div className="alert-banner alert-banner-info" role="status">
                <div className="alert-banner-body">
                  Guarda este ítem con el botón <strong>Crear ítem</strong> para habilitar la gestión de variantes y el generador automático de combinaciones.
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Right Sidebar: Media & Organization */}
        <aside className="editor-workspace-sidebar stack-md">
          {/* Imagen principal */}
          <MediaDropzone
            variant="overlay"
            multiple={false}
            disabled={!canDropImages || isBusy}
            isUploading={uploadingCover}
            uploadingLabel="Optimizando y subiendo imagen principal..."
            overlayLabel="Suelta aquí la imagen principal"
            onFilesSelected={(files) => {
              void handleCoverDrop(files);
            }}
          >
            <section className="editor-workspace-card stack-sm">
              <h2 className="text-sm font-semibold">Imagen principal</h2>
              {safeCover && !coverBroken ? (
                <div className="gallery-cover-preview">
                  <img
                    src={safeCover}
                    alt={form.name.trim() || 'Imagen principal del ítem'}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    onError={() => setCoverBroken(true)}
                  />
                </div>
              ) : (
                <div className="gallery-cover-empty">
                  <ImageIcon size={20} />
                  <span>
                    {canDropImages
                      ? 'Arrastra una imagen aquí o elige una de la biblioteca'
                      : 'Sin imagen principal'}
                  </span>
                </div>
              )}
              {canWrite && (
                <div className="row-xs row-wrap">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<ImageIcon size={14} />}
                    disabled={isBusy || uploadingCover}
                    onClick={() =>
                      openMediaPicker({
                        context: 'catalog',
                        title: 'Imagen principal del ítem',
                        allowUpload: canUploadMedia,
                        onSelect: (url) => updateField('image_url', url),
                      })
                    }
                  >
                    {canUploadMedia ? 'Elegir / Subir' : 'Elegir imagen'}
                  </Button>
                  {form.image_url && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={14} />}
                      disabled={isBusy || uploadingCover}
                      onClick={() => updateField('image_url', '')}
                    >
                      Quitar
                    </Button>
                  )}
                </div>
              )}
            </section>
          </MediaDropzone>

          {/* Galería adicional */}
          <MediaDropzone
            variant="overlay"
            multiple
            disabled={!canDropImages || isBusy || form.gallery_urls.length >= MAX_GALLERY_IMAGES}
            isUploading={uploadingGallery}
            uploadingLabel="Optimizando y subiendo a la galería..."
            overlayLabel="Suelta imágenes aquí para añadirlas a la galería"
            onFilesSelected={(files) => {
              void handleGalleryDrop(files);
            }}
          >
            <section className="editor-workspace-card stack-sm">
            <div className="row-between row-wrap gap-sm">
              <h2 className="text-sm font-semibold">
                Galería ({form.gallery_urls.length} / {MAX_GALLERY_IMAGES})
              </h2>
              {canWrite && form.gallery_urls.length < MAX_GALLERY_IMAGES && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<Plus size={14} />}
                  disabled={isBusy}
                  onClick={() =>
                    openMediaPicker({
                      context: 'catalog',
                      title: 'Añadir imagen a la galería',
                      allowUpload: canUploadMedia,
                      onSelect: (url) => {
                        const trimmed = url.trim();
                        if (!trimmed) return;
                        if (form.gallery_urls.includes(trimmed)) {
                          toast.info('Esta imagen ya está en la galería.');
                          return;
                        }
                        if (form.gallery_urls.length >= MAX_GALLERY_IMAGES) {
                          toast.error(`Máximo ${MAX_GALLERY_IMAGES} imágenes en la galería.`);
                          return;
                        }
                        updateField('gallery_urls', [...form.gallery_urls, trimmed]);
                      },
                    })
                  }
                >
                  Añadir
                </Button>
              )}
            </div>

            {form.gallery_urls.length > 0 ? (
              <div className="catalog-gallery-grid">
                {form.gallery_urls.map((url, idx) => {
                  const safeUrl = sanitizeImageUrl(url);
                  return (
                    <div key={url} className="catalog-gallery-item">
                      {safeUrl ? (
                        <img
                          src={safeUrl}
                          alt={`Imagen adicional ${idx + 1}`}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <ImageIcon size={18} aria-hidden="true" />
                      )}
                      {canWrite && (
                        <button
                          type="button"
                          className="catalog-gallery-remove"
                          disabled={isBusy}
                          aria-label={`Quitar imagen ${idx + 1}`}
                          title="Quitar imagen"
                          onClick={() =>
                            updateField(
                              'gallery_urls',
                              form.gallery_urls.filter((u) => u !== url),
                            )
                          }
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <span className="text-xs text-muted">
                {canDropImages
                  ? `Opcional. Arrastra imágenes aquí o añade hasta ${MAX_GALLERY_IMAGES} fotos secundarias.`
                  : `Opcional. Agrega hasta ${MAX_GALLERY_IMAGES} fotos secundarias.`}
              </span>
            )}
            </section>
          </MediaDropzone>

          {/* Organización */}
          <section className="editor-workspace-card stack-sm">
            <h2 className="text-sm font-semibold">Organización</h2>
            <Select
              label="Categoría"
              disabled={!canWrite || isBusy}
              value={form.category_id}
              onChange={(e) => updateField('category_id', e.target.value)}
            >
              <option value="">Sin categoría</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>

            <Input
              label="Código interno / SKU"
              disabled={!canWrite || isBusy}
              value={form.sku}
              onChange={(e) => updateField('sku', e.target.value)}
              placeholder="Ej: PRD-POL-001"
            />

            <Checkbox
              checked={form.is_active}
              disabled={!canWrite || isBusy}
              onChange={(e) => updateField('is_active', e.target.checked)}
              label="Ítem visible y activo en catálogo"
            />
          </section>
        </aside>
      </div>
    </form>
  );
}
