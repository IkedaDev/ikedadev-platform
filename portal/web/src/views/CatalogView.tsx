import { Folder, FolderPlus, Image as ImageIcon, Package, Pencil, Plus, Trash2, Upload, Webhook, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { DeployHooksPanel } from '../components/shared/DeployHooksPanel';
import { ExcelImportDrawer } from '../components/shared/ExcelImportDrawer';
import { ExportMenuButton } from '../components/shared/ExportMenuButton';
import { useMediaPicker } from '../components/shared/MediaPickerModal';
import { PendingPublishBanner } from '../components/shared/PendingPublishBanner';
import { useTheme } from '../context/ThemeProvider';
import { downloadSpreadsheet, type ImportFieldDefinition } from '../utils/spreadsheet';
import type {
  AuthUser,
  BulkCatalogItemInput,
  CatalogItem,
  CatalogItemMutationPayload,
  CatalogItemType,
  Category,
  Criteria,
  PublishWebhook,
} from '../types/api';
import {
  Button,
  Checkbox,
  DataTable,
  Input,
  Select,
  StatusBadge,
  Textarea,
  formatMoney,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';
import { sanitizeImageUrl } from '../utils/url';

type TypeFilter = 'ALL' | CatalogItemType;

const ITEM_TYPE_LABEL: Record<CatalogItemType, string> = {
  SERVICE: 'Servicio',
  PRODUCT: 'Producto',
  BUNDLE: 'Paquete',
};

const TYPE_FILTER_LABEL: Record<TypeFilter, string> = {
  ALL: 'Todos',
  SERVICE: 'Servicios',
  PRODUCT: 'Productos',
  BUNDLE: 'Paquetes',
};

const CURRENCY_OPTIONS = ['CLP', 'ARS'];
const MAX_GALLERY_IMAGES = 8;

interface SafeCatalogImageProps {
  src?: string | null;
  alt: string;
  fallbackSize?: number;
}

function SafeCatalogImage({ src, alt, fallbackSize = 18 }: SafeCatalogImageProps) {
  const safeSrc = sanitizeImageUrl(src);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!safeSrc || failedSrc === safeSrc) {
    return <ImageIcon size={fallbackSize} aria-hidden="true" />;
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
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

interface ItemDrawerFormProps {
  initialItem: CatalogItem | null;
  categories: Category[];
  defaultCurrency: string;
  canUploadMedia: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

function ItemDrawerForm({
  initialItem,
  categories,
  defaultCurrency,
  canUploadMedia,
  onDirtyChange,
  onSaved,
  onCancel,
}: ItemDrawerFormProps) {
  const { toast } = useToast();
  const { openMediaPicker } = useMediaPicker();
  const [form, setForm] = useState<ItemFormState>(() =>
    initialItem
      ? {
          name: initialItem.name,
          sku: initialItem.sku ?? '',
          description: initialItem.description ?? '',
          category_id: initialItem.category_id ?? '',
          image_url: initialItem.image_url ?? '',
          gallery_urls: initialItem.gallery_urls ?? [],
          base_price: String(initialItem.base_price),
          currency: initialItem.currency,
          item_type: initialItem.item_type,
          duration_minutes: String(initialItem.duration_minutes ?? 30),
          buffer_minutes: String(initialItem.buffer_minutes ?? 0),
          unit_of_measure: initialItem.unit_of_measure ?? 'UNIT',
          track_inventory: Boolean(initialItem.track_inventory),
        }
      : {
          name: '',
          sku: '',
          description: '',
          category_id: categories[0]?.id ?? '',
          image_url: '',
          gallery_urls: [],
          base_price: '25000',
          currency: defaultCurrency || 'CLP',
          item_type: 'SERVICE',
          duration_minutes: '45',
          buffer_minutes: '10',
          unit_of_measure: 'UNIT',
          track_inventory: true,
        },
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const currencyList = useMemo(
    () =>
      CURRENCY_OPTIONS.includes(form.currency)
        ? CURRENCY_OPTIONS
        : [form.currency, ...CURRENCY_OPTIONS],
    [form.currency],
  );

  const updateField = <K extends keyof ItemFormState>(key: K, value: ItemFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    onDirtyChange(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!form.name.trim()) {
      setFormError('El nombre es obligatorio.');
      return;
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
    };

    if (form.item_type === 'SERVICE') {
      payload.duration_minutes = Number(form.duration_minutes) || 30;
      payload.buffer_minutes = Number(form.buffer_minutes) || 0;
    } else if (form.item_type === 'PRODUCT') {
      payload.unit_of_measure = form.unit_of_measure.trim() || null;
      payload.track_inventory = form.track_inventory;
    } else if (form.item_type === 'BUNDLE') {
      payload.items = initialItem?.items ?? [];
    }

    setSaving(true);
    try {
      if (initialItem) {
        await bffClient.updateItem(initialItem.id, payload);
        toast.success(`"${form.name.trim()}" actualizado.`);
      } else {
        await bffClient.createItem(payload);
        toast.success(`"${form.name.trim()}" agregado al catálogo.`);
      }
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error guardando ítem';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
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

      <Select
        label="Tipo"
        required
        value={form.item_type}
        onChange={(e) => updateField('item_type', e.target.value as CatalogItemType)}
      >
        <option value="SERVICE">Servicio (agendable con duración)</option>
        <option value="PRODUCT">Producto (físico o digital)</option>
        <option value="BUNDLE">Paquete (combinación de servicios o productos)</option>
      </Select>

      <Input
        label="Nombre"
        required
        value={form.name}
        onChange={(e) => updateField('name', e.target.value)}
        placeholder="Ej: Consulta Inicial 45 min"
      />

      <div className="form-grid-2">
        <Input
          label="Código interno"
          value={form.sku}
          onChange={(e) => updateField('sku', e.target.value)}
          placeholder="Ej: SRV-CONS-45"
        />
        <Select
          label="Categoría"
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
      </div>

      <div className="form-grid-2">
        <Input
          label="Precio base"
          required
          type="number"
          min={0}
          value={form.base_price}
          onChange={(e) => updateField('base_price', e.target.value)}
        />
        <Select
          label="Moneda"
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
            value={form.duration_minutes}
            onChange={(e) => updateField('duration_minutes', e.target.value)}
          />
          <Input
            label="Tiempo entre citas (min)"
            type="number"
            min={0}
            value={form.buffer_minutes}
            onChange={(e) => updateField('buffer_minutes', e.target.value)}
          />
        </div>
      )}

      {form.item_type === 'PRODUCT' && (
        <div className="stack-sm">
          <Input
            label="Unidad de medida"
            value={form.unit_of_measure}
            onChange={(e) => updateField('unit_of_measure', e.target.value)}
            placeholder="Unidad, ml, kg..."
          />
          <Checkbox
            checked={form.track_inventory}
            onChange={(e) => updateField('track_inventory', e.target.checked)}
            label="Controlar stock"
          />
        </div>
      )}

      <Textarea
        label="Descripción"
        value={form.description}
        onChange={(e) => updateField('description', e.target.value)}
        placeholder="Detalle comercial del servicio o producto..."
      />

      {/* Imagen principal */}
      <div className="catalog-media-section">
        <span className="field-label">Imagen principal</span>
        <div className="catalog-cover-row">
          <div className="catalog-cover-preview">
            <SafeCatalogImage
              src={form.image_url}
              alt={form.name.trim() || 'Imagen principal del ítem'}
              fallbackSize={24}
            />
          </div>
          <div className="stack-xs min-w-0">
            <div className="row-xs row-wrap">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<ImageIcon size={14} />}
                disabled={saving}
                onClick={() =>
                  openMediaPicker({
                    context: 'catalog',
                    title: 'Imagen principal del ítem',
                    allowUpload: canUploadMedia,
                    onSelect: (url) => {
                      updateField('image_url', url);
                    },
                  })
                }
              >
                {canUploadMedia ? 'Elegir / Subir imagen' : 'Elegir imagen'}
              </Button>
              {form.image_url && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={14} />}
                  disabled={saving}
                  onClick={() => updateField('image_url', '')}
                >
                  Quitar
                </Button>
              )}
            </div>
            <span className="text-xs text-muted">
              Se muestra como portada del ítem en el catálogo.
            </span>
          </div>
        </div>
      </div>

      {/* Galería adicional */}
      <div className="catalog-media-section">
        <div className="row-between row-wrap gap-sm">
          <span className="field-label">
            Galería adicional ({form.gallery_urls.length} / {MAX_GALLERY_IMAGES})
          </span>
          {form.gallery_urls.length < MAX_GALLERY_IMAGES && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Plus size={14} />}
              disabled={saving}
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
              Añadir imagen
            </Button>
          )}
        </div>

        {form.gallery_urls.length > 0 ? (
          <div className="catalog-gallery-grid">
            {form.gallery_urls.map((url, idx) => (
              <div key={url} className="catalog-gallery-item">
                <SafeCatalogImage
                  src={url}
                  alt={`Imagen adicional ${idx + 1}`}
                  fallbackSize={18}
                />
                <button
                  type="button"
                  className="catalog-gallery-remove"
                  disabled={saving}
                  aria-label={`Quitar imagen ${idx + 1} de la galería`}
                  title="Quitar imagen"
                  onClick={() =>
                    updateField(
                      'gallery_urls',
                      form.gallery_urls.filter((itemUrl) => itemUrl !== url),
                    )
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <span className="text-xs text-muted">
            Opcional. Agrega hasta {MAX_GALLERY_IMAGES} imágenes secundarias.
          </span>
        )}
      </div>

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          {initialItem ? 'Guardar cambios' : 'Crear ítem'}
        </Button>
      </div>
    </form>
  );
}

interface CategoryDrawerFormProps {
  initialCategory: Category | null;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

function CategoryDrawerForm({
  initialCategory,
  onDirtyChange,
  onSaved,
  onCancel,
}: CategoryDrawerFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState(initialCategory?.name ?? '');
  const [description, setDescription] = useState(initialCategory?.description ?? '');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('El nombre de la categoría es obligatorio.');
      return;
    }

    const generatedSlug = slugify(trimmedName) || `categoria-${Date.now()}`;

    setSaving(true);
    try {
      if (initialCategory) {
        await bffClient.updateCategory(initialCategory.id, {
          name: trimmedName,
          slug: generatedSlug,
          description: description.trim() || null,
        });
        toast.success(`Categoría "${trimmedName}" actualizada.`);
      } else {
        await bffClient.createCategory({
          name: trimmedName,
          slug: generatedSlug,
          description: description.trim() || null,
        });
        toast.success(`Categoría "${trimmedName}" creada.`);
      }
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error guardando categoría';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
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
        label="Nombre"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Servicios Premium"
      />

      <Textarea
        label="Descripción"
        value={description}
        onChange={(e) => {
          setDescription(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Descripción opcional de la categoría..."
      />

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          {initialCategory ? 'Guardar cambios' : 'Crear categoría'}
        </Button>
      </div>
    </form>
  );
}

export interface CatalogViewProps {
  user: AuthUser;
}

export function CatalogView({ user }: CatalogViewProps) {
  const { settings } = useTheme();
  const { can, canWriteMediaContext } = usePermissions(user);
  const canWrite = can('catalog:write');
  const canRead = can('catalog:read');
  const canExport = settings.features.catalog !== false && canRead;
  const canImport = settings.features.catalog !== false && canWrite;
  const canReadWebhooks = can('catalog:webhooks:read');
  const canWriteWebhooks = can('catalog:webhooks:write');
  const canUploadCatalogMedia = canWriteMediaContext('catalog');
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<'catalog' | 'webhooks'>('catalog');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [searchItem, setSearchItem] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);
  const webhookRetryTimersRef = useRef<number[]>([]);

  const clearWebhookRetryTimers = useCallback(() => {
    for (const timerId of webhookRetryTimersRef.current) {
      window.clearTimeout(timerId);
    }
    webhookRetryTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearWebhookRetryTimers();
  }, [clearWebhookRetryTimers]);

  const loadWebhooks = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!canReadWebhooks) return;
      if (!opts?.silent) setWebhooksLoading(true);
      try {
        const data = await bffClient.listCatalogWebhooks();
        setWebhooks(data);
      } catch {
        // handled globally
      } finally {
        if (!opts?.silent) setWebhooksLoading(false);
      }
    },
    [canReadWebhooks],
  );

  const refreshWebhooksAfterMutation = useCallback(() => {
    if (!canReadWebhooks) return;
    clearWebhookRetryTimers();
    void loadWebhooks({ silent: true });
    webhookRetryTimersRef.current = [
      window.setTimeout(() => void loadWebhooks({ silent: true }), 450),
      window.setTimeout(() => void loadWebhooks({ silent: true }), 1400),
    ];
  }, [canReadWebhooks, clearWebhookRetryTimers, loadWebhooks]);

  const loadData = useCallback(
    async (filter: TypeFilter, opts?: { afterMutation?: boolean }) => {
      setLoading(true);
      setError(null);
      try {
        const criteria: Criteria = {
          orderBy: [{ field: 'created_at', direction: 'desc' }],
          pagination: { page: 1, limit: 100 },
        };
        if (filter !== 'ALL') {
          criteria.filter = {
            and: [{ field: 'item_type', operator: 'eq', value: filter }],
          };
        }

        const [cats, itemsPage] = await Promise.all([
          bffClient.listCategories(),
          bffClient.searchItems(criteria),
        ]);
        setCategories(cats);
        setItems(itemsPage.data);
        if (canReadWebhooks) {
          if (opts?.afterMutation) {
            refreshWebhooksAfterMutation();
          } else {
            void loadWebhooks();
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No pudimos cargar el catálogo.');
      } finally {
        setLoading(false);
      }
    },
    [canReadWebhooks, loadWebhooks, refreshWebhooksAfterMutation],
  );

  useEffect(() => {
    void loadData(typeFilter);
  }, [typeFilter, loadData]);

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories],
  );

  const filteredItems = useMemo(() => {
    const q = searchItem.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.sku && i.sku.toLowerCase().includes(q)) ||
        (i.description && i.description.toLowerCase().includes(q)),
    );
  }, [items, searchItem]);

  const openItemDrawer = useCallback(
    (item: CatalogItem | null) => {
      dirtyRef.current = false;
      openDrawer({
        title: item ? 'Editar ítem' : 'Nuevo ítem del catálogo',
        subtitle: item ? item.name : 'Configura un servicio, producto o paquete.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <ItemDrawerForm
            initialItem={item}
            categories={categories}
            defaultCurrency={settings.locale.currency}
            canUploadMedia={canUploadCatalogMedia}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadData(typeFilter, { afterMutation: true });
            }}
          />
        ),
      });
    },
    [
      openDrawer,
      closeDrawer,
      categories,
      settings.locale.currency,
      canUploadCatalogMedia,
      loadData,
      typeFilter,
    ],
  );

  const openCategoryDrawer = useCallback(
    (category: Category | null) => {
      dirtyRef.current = false;
      openDrawer({
        title: category ? 'Editar categoría' : 'Nueva categoría',
        subtitle: category
          ? category.name
          : 'Organiza los servicios y productos de tu catálogo.',
        size: 'sm',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <CategoryDrawerForm
            initialCategory={category}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadData(typeFilter, { afterMutation: true });
            }}
          />
        ),
      });
    },
    [openDrawer, closeDrawer, loadData, typeFilter],
  );

  const handleDeleteItem = useCallback(
    async (item: CatalogItem) => {
      if (busyRowId === item.id) return;
      const ok = await confirm({
        title: 'Eliminar del catálogo',
        message: `¿Seguro que deseas eliminar "${item.name}"?`,
        variant: 'danger',
        confirmLabel: 'Eliminar',
      });
      if (!ok) return;

      setBusyRowId(item.id);
      try {
        await bffClient.deleteItem(item.id);
        toast.success(`"${item.name}" eliminado del catálogo.`);
        await loadData(typeFilter, { afterMutation: true });
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando ítem');
        }
      } finally {
        setBusyRowId((prev) => (prev === item.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData, typeFilter],
  );

  const handleDeleteCategory = useCallback(
    async (cat: Category) => {
      if (busyRowId === cat.id) return;
      const ok = await confirm({
        title: 'Eliminar categoría',
        message: `¿Seguro que deseas eliminar la categoría "${cat.name}"?`,
        variant: 'danger',
        confirmLabel: 'Eliminar',
      });
      if (!ok) return;

      setBusyRowId(cat.id);
      try {
        await bffClient.deleteCategory(cat.id);
        toast.success(`Categoría "${cat.name}" eliminada.`);
        await loadData(typeFilter, { afterMutation: true });
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando categoría');
        }
      } finally {
        setBusyRowId((prev) => (prev === cat.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData, typeFilter],
  );

  const categoryColumns = useMemo<DataTableColumn<Category>[]>(
    () => [
      {
        key: 'name',
        header: 'Categoría',
        sortable: true,
        sortValue: (c) => c.name,
        render: (c) => <span className="font-semibold">{c.name}</span>,
      },
      {
        key: 'description',
        header: 'Descripción',
        hideOnMobile: true,
        render: (c) => <span className="text-sm text-muted">{c.description ?? '—'}</span>,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (c) => (
          <StatusBadge
            label={c.is_active ? 'Activa' : 'Inactiva'}
            tone={c.is_active ? 'green' : 'gray'}
          />
        ),
      },
      ...(canWrite
        ? [
            {
              key: 'actions',
              header: 'Acciones',
              align: 'right' as const,
              render: (c: Category) => (
                <div className="row-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Pencil size={13} />}
                    onClick={() => openCategoryDrawer(c)}
                    aria-label={`Editar categoría ${c.name}`}
                    title="Editar categoría"
                  />
                  <Button
                    variant="danger"
                    size="sm"
                    icon={<Trash2 size={13} />}
                    onClick={() => handleDeleteCategory(c)}
                    disabled={busyRowId === c.id}
                    isLoading={busyRowId === c.id}
                    aria-label={`Eliminar categoría ${c.name}`}
                    title="Eliminar categoría"
                  />
                </div>
              ),
            },
          ]
        : []),
    ],
    [busyRowId, canWrite, openCategoryDrawer, handleDeleteCategory],
  );

  const itemColumns = useMemo<DataTableColumn<CatalogItem>[]>(
    () => [
      {
        key: 'name',
        header: 'Nombre',
        sortable: true,
        sortValue: (i) => i.name,
        render: (i) => (
          <div className="catalog-item-cell">
            <div className="catalog-item-thumb">
              <SafeCatalogImage src={i.image_url} alt={i.name} fallbackSize={18} />
            </div>
            <div className="stack-xs min-w-0">
              <span className="font-semibold truncate">{i.name}</span>
              {(i.sku || (i.gallery_urls && i.gallery_urls.length > 0)) && (
                <span className="text-xs text-muted truncate">
                  {i.sku ? `Código: ${i.sku}` : ''}
                  {i.sku && i.gallery_urls?.length ? ' · ' : ''}
                  {i.gallery_urls?.length
                    ? `${i.gallery_urls.length} ${i.gallery_urls.length === 1 ? 'foto adicional' : 'fotos adicionales'}`
                    : ''}
                </span>
              )}
            </div>
          </div>
        ),
      },
      {
        key: 'type',
        header: 'Tipo',
        sortable: true,
        sortValue: (i) => ITEM_TYPE_LABEL[i.item_type],
        render: (i) => (
          <StatusBadge
            label={ITEM_TYPE_LABEL[i.item_type] ?? i.item_type}
            tone={
              i.item_type === 'SERVICE'
                ? 'blue'
                : i.item_type === 'PRODUCT'
                  ? 'green'
                  : 'amber'
            }
          />
        ),
      },
      {
        key: 'category',
        header: 'Categoría',
        hideOnMobile: true,
        render: (i) => (i.category_id ? (categoryMap.get(i.category_id) ?? '—') : '—'),
      },
      {
        key: 'details',
        header: 'Detalles',
        hideOnMobile: true,
        render: (i) => (
          <span className="text-sm text-muted">
            {i.item_type === 'SERVICE' &&
              `${i.duration_minutes ?? 0} min${i.buffer_minutes ? ` (+${i.buffer_minutes} min entre citas)` : ''}`}
            {i.item_type === 'PRODUCT' &&
              `${i.unit_of_measure ?? 'Unidad'} · ${i.track_inventory ? 'Con control de stock' : 'Sin control de stock'}`}
            {i.item_type === 'BUNDLE' && `${i.items?.length ?? 0} componente(s)`}
          </span>
        ),
      },
      {
        key: 'price',
        header: 'Precio base',
        align: 'right',
        sortable: true,
        sortValue: (i) => i.base_price,
        render: (i) => (
          <span className="font-semibold">{formatMoney(i.base_price, i.currency)}</span>
        ),
      },
      ...(canWrite
        ? [
            {
              key: 'actions',
              header: 'Acciones',
              align: 'right' as const,
              render: (i: CatalogItem) => (
                <div className="row-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Pencil size={13} />}
                    onClick={() => openItemDrawer(i)}
                    aria-label={`Editar ${i.name}`}
                    title="Editar"
                  />
                  <Button
                    variant="danger"
                    size="sm"
                    icon={<Trash2 size={13} />}
                    onClick={() => handleDeleteItem(i)}
                    disabled={busyRowId === i.id}
                    isLoading={busyRowId === i.id}
                    aria-label={`Eliminar ${i.name}`}
                    title="Eliminar"
                  />
                </div>
              ),
            },
          ]
        : []),
    ],
    [busyRowId, canWrite, categoryMap, openItemDrawer, handleDeleteItem],
  );

  const catalogImportFields = useMemo<ImportFieldDefinition[]>(() => {
    const defaultCurrency = settings.locale.currency || 'CLP';
    return [
      {
        key: 'name',
        label: 'Nombre',
        required: true,
        example: 'Corte clásico',
        aliases: ['nombre', 'name', 'producto', 'servicio', 'item', 'titulo'],
      },
      {
        key: 'item_type',
        label: 'Tipo',
        required: true,
        hint: 'SERVICE (Servicio) o PRODUCT (Producto)',
        example: 'SERVICE',
        aliases: ['tipo', 'item_type', 'type', 'clase'],
      },
      {
        key: 'base_price',
        label: 'Precio base',
        required: true,
        hint: 'Número entero >= 0 en unidad mínima de la moneda',
        example: '15000',
        aliases: ['precio', 'precio base', 'base_price', 'price', 'valor', 'monto'],
      },
      {
        key: 'currency',
        label: 'Moneda',
        hint: 'Código ISO 4217 (ej. CLP, USD, ARS)',
        example: defaultCurrency,
        aliases: ['moneda', 'currency', 'divisa'],
      },
      {
        key: 'sku',
        label: 'SKU / Código',
        example: 'SRV-001',
        aliases: ['sku', 'codigo', 'code', 'referencia'],
      },
      {
        key: 'category_name',
        label: 'Categoría',
        hint: 'Nombre o slug de una categoría existente en tu catálogo',
        example: categories[0]?.name ?? '',
        aliases: ['categoria', 'category', 'category_name', 'rubro'],
      },
      {
        key: 'duration_minutes',
        label: 'Duración (min)',
        hint: 'Obligatorio para servicios (> 0)',
        example: '45',
        aliases: ['duracion', 'duracion min', 'duration_minutes', 'duration', 'minutos'],
      },
      {
        key: 'buffer_minutes',
        label: 'Buffer (min)',
        hint: 'Opcional para servicios (>= 0)',
        example: '10',
        aliases: ['buffer', 'buffer_minutes', 'descanso'],
      },
      {
        key: 'unit_of_measure',
        label: 'Unidad de medida',
        hint: 'Para productos (ej. UNIT, KG, ML)',
        example: 'UNIT',
        aliases: ['unidad', 'unidad de medida', 'unit_of_measure', 'unit'],
      },
      {
        key: 'track_inventory',
        label: 'Controlar stock',
        hint: 'Sí / No (para productos)',
        example: 'No',
        aliases: ['controlar stock', 'stock', 'track_inventory', 'inventario'],
      },
      {
        key: 'tax_rate_bps',
        label: 'Impuesto (bps)',
        hint: '0 a 10000 (ej. 1900 = 19%)',
        example: '1900',
        aliases: ['impuesto', 'tax_rate_bps', 'iva', 'tax'],
      },
      {
        key: 'image_url',
        label: 'URL imagen',
        hint: 'Debe iniciar con https://',
        example: '',
        aliases: ['imagen', 'url imagen', 'image_url', 'foto', 'image'],
      },
      {
        key: 'description',
        label: 'Descripción',
        example: 'Incluye lavado y peinado',
        aliases: ['descripcion', 'description', 'detalle'],
      },
      {
        key: 'is_active',
        label: 'Activo',
        hint: 'Sí / No (por defecto Sí)',
        example: 'Sí',
        aliases: ['activo', 'is_active', 'estado', 'active'],
      },
    ];
  }, [settings.locale.currency, categories]);

  const openImportDrawer = useCallback(() => {
    dirtyRef.current = false;
    const defaultCurrency = settings.locale.currency || 'CLP';
    openDrawer({
      title: 'Importar catálogo desde Excel / CSV',
      subtitle: 'Sube una planilla para crear o actualizar servicios y productos en lotes.',
      size: 'lg',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ExcelImportDrawer<BulkCatalogItemInput>
          entityLabel="ítems del catálogo"
          templateFileName="plantilla-catalogo"
          templateSheetName="Catalogo"
          fields={catalogImportFields}
          duplicateKeyHint="Los duplicados se detectan dentro de tu cuenta por SKU. Las filas sin SKU siempre crean un ítem nuevo."
          buildRowPayload={(values, rowNumber) => {
            const name = (values.name ?? '').trim();
            if (!name) {
              return { error: { field: 'name', message: 'El nombre del ítem es obligatorio.' } };
            }

            const rawType = (values.item_type ?? '').trim().toUpperCase();
            let itemType = rawType;
            if (rawType === 'SERVICIO') itemType = 'SERVICE';
            else if (rawType === 'PRODUCTO') itemType = 'PRODUCT';
            else if (rawType === 'PAQUETE') itemType = 'BUNDLE';
            if (!['SERVICE', 'PRODUCT', 'BUNDLE'].includes(itemType)) {
              return {
                error: {
                  field: 'item_type',
                  message: `Tipo inválido '${values.item_type || ''}': usa SERVICE o PRODUCT.`,
                },
              };
            }

            const rawPrice = (values.base_price ?? '').replace(/[^0-9-]/g, '');
            const basePrice = Number.parseInt(rawPrice, 10);
            if (!Number.isFinite(basePrice) || basePrice < 0) {
              return {
                error: {
                  field: 'base_price',
                  message: 'El precio base debe ser un número entero mayor o igual a 0.',
                },
              };
            }

            let durationMinutes: number | undefined;
            if (itemType === 'SERVICE') {
              const dur = Number.parseInt((values.duration_minutes ?? '').trim(), 10);
              if (!Number.isFinite(dur) || dur <= 0) {
                return {
                  error: {
                    field: 'duration_minutes',
                    message: 'Los servicios requieren una duración mayor a 0 minutos.',
                  },
                };
              }
              durationMinutes = dur;
            }

            const rawBuffer = (values.buffer_minutes ?? '').trim();
            const bufferMinutes = rawBuffer ? Number.parseInt(rawBuffer, 10) : undefined;
            if (bufferMinutes !== undefined && (!Number.isFinite(bufferMinutes) || bufferMinutes < 0)) {
              return {
                error: { field: 'buffer_minutes', message: 'Buffer debe ser >= 0.' },
              };
            }

            const rawTax = (values.tax_rate_bps ?? '').trim();
            const taxRateBps = rawTax ? Number.parseInt(rawTax, 10) : undefined;
            if (taxRateBps !== undefined && (!Number.isFinite(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000)) {
              return {
                error: { field: 'tax_rate_bps', message: 'Impuesto (bps) debe estar entre 0 y 10000.' },
              };
            }

            const rawTrack = (values.track_inventory ?? '').trim().toLowerCase();
            let trackInventory: boolean | undefined;
            if (rawTrack) {
              trackInventory = ['si', 'sí', 'true', '1', 'yes'].includes(rawTrack);
            }

            const rawActive = (values.is_active ?? '').trim().toLowerCase();
            let isActive: boolean | undefined;
            if (rawActive) {
              if (['si', 'sí', 'true', '1', 'activo', 'yes'].includes(rawActive)) isActive = true;
              else if (['no', 'false', '0', 'inactivo'].includes(rawActive)) isActive = false;
              else {
                return { error: { field: 'is_active', message: 'Activo debe ser Sí o No.' } };
              }
            }

            const currency = ((values.currency ?? '').trim() || defaultCurrency).toUpperCase();
            if (!/^[A-Z]{3}$/.test(currency)) {
              return {
                error: { field: 'currency', message: `Moneda inválida '${currency}' (usa 3 letras ISO 4217).` },
              };
            }

            return {
              payload: {
                row_number: rowNumber,
                name,
                item_type: itemType,
                base_price: basePrice,
                currency,
                sku: (values.sku ?? '').trim() || null,
                category_name: (values.category_name ?? '').trim() || null,
                description: (values.description ?? '').trim() || null,
                image_url: (values.image_url ?? '').trim() || null,
                duration_minutes: durationMinutes,
                buffer_minutes: bufferMinutes,
                unit_of_measure: (values.unit_of_measure ?? '').trim() || null,
                track_inventory: trackInventory,
                tax_rate_bps: taxRateBps,
                is_active: isActive,
              },
            };
          }}
          submitChunk={(chunk, duplicateMode) =>
            bffClient.bulkImportItems({ duplicate_mode: duplicateMode, items: chunk })
          }
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCompleted={() => {
            void loadData(typeFilter, { afterMutation: true });
          }}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  }, [openDrawer, closeDrawer, catalogImportFields, settings.locale.currency, loadData, typeFilter]);

  const handleExportItems = useCallback(
    async (format: 'xlsx' | 'csv') => {
      if (exporting) return;
      setExporting(true);
      try {
        const res = await bffClient.exportItems({
          search: searchItem,
          item_type: typeFilter,
        });
        const headers = [
          'Nombre',
          'Tipo',
          'SKU / Código',
          'Categoría',
          'Precio base',
          'Moneda',
          'Impuesto (bps)',
          'Impuesto incluido',
          'Duración (min)',
          'Buffer (min)',
          'Unidad de medida',
          'Controlar stock',
          'URL imagen',
          'Descripción',
          'Estado',
        ];
        const rows = res.data.map((item) => [
          item.name,
          item.item_type,
          item.sku ?? '',
          item.category_id ? (categoryMap.get(item.category_id) ?? '') : '',
          item.base_price,
          item.currency,
          item.tax_rate_bps,
          item.tax_included ? 'Sí' : 'No',
          item.duration_minutes ?? '',
          item.buffer_minutes ?? '',
          item.unit_of_measure ?? '',
          item.track_inventory ? 'Sí' : 'No',
          item.image_url ?? '',
          item.description ?? '',
          item.is_active ? 'Activo' : 'Inactivo',
        ]);
        const dateStamp = new Date().toISOString().slice(0, 10);
        await downloadSpreadsheet({
          fileName: `catalogo-${dateStamp}`,
          format,
          sheetName: 'Catalogo',
          headers,
          rows,
        });

        if (res.truncated) {
          toast.warning(
            `Se exportaron los primeros ${res.data.length.toLocaleString('es-CL')} ítems de ${res.total_available.toLocaleString('es-CL')}. Aplica filtros para exportar el resto.`,
            {
              title: `Exportación limitada a ${res.max_rows.toLocaleString('es-CL')} registros`,
            },
          );
        } else {
          toast.success(
            `Se descargaron ${res.data.length.toLocaleString('es-CL')} ítems en formato .${format}.`,
            { title: 'Exportación completada' },
          );
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo completar la exportación.',
          { title: 'Error al exportar catálogo' },
        );
      } finally {
        setExporting(false);
      }
    },
    [exporting, searchItem, typeFilter, categoryMap, toast],
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Catálogo</h1>
          <p className="page-subtitle">
            Organiza tus categorías, servicios agendables, productos y paquetes.
          </p>
        </div>
        {(canWrite || canExport) && activeTab === 'catalog' && (
          <div className="page-actions row-wrap">
            {canExport && (
              <ExportMenuButton onExport={handleExportItems} isLoading={exporting} />
            )}
            {canImport && (
              <Button
                variant="secondary"
                icon={<Upload size={15} />}
                onClick={openImportDrawer}
              >
                Importar
              </Button>
            )}
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  icon={<FolderPlus size={15} />}
                  onClick={() => openCategoryDrawer(null)}
                >
                  Nueva categoría
                </Button>
                <Button
                  variant="primary"
                  icon={<Plus size={15} />}
                  onClick={() => openItemDrawer(null)}
                >
                  Nuevo ítem
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {activeTab === 'catalog' && canWriteWebhooks && (
        <PendingPublishBanner
          webhooks={webhooks}
          canPublish={canWriteWebhooks}
          onFlushAll={() => bffClient.flushCatalogWebhooks()}
          onFlushed={() => void loadWebhooks()}
          scopeLabel="del catálogo"
        />
      )}

      {canReadWebhooks && (
        <div className="content-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'catalog'}
            className={`content-tab ${activeTab === 'catalog' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('catalog')}
          >
            <Package size={15} />
            <span>Categorías e Ítems</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'webhooks'}
            className={`content-tab ${activeTab === 'webhooks' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('webhooks')}
          >
            <Webhook size={15} />
            <span>Deploy Hooks (SSG)</span>
          </button>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      {activeTab === 'webhooks' && canReadWebhooks ? (
        <DeployHooksPanel
          title="Deploy Hooks del Catálogo (SSG)"
          subtitle="Reconstruye tu sitio web cuando cambian precios, servicios, categorías o variantes."
          scopeLabel="del catálogo"
          availableEvents={[
            'catalog.item.changed',
            'catalog.category.changed',
            'catalog.variant.changed',
          ]}
          webhooks={webhooks}
          loading={webhooksLoading}
          canWrite={canWriteWebhooks}
          onRefresh={() => void loadWebhooks()}
          onCreate={(payload) => bffClient.createCatalogWebhook(payload)}
          onUpdate={(id, payload) => bffClient.updateCatalogWebhook(id, payload)}
          onDelete={(id) => bffClient.deleteCatalogWebhook(id)}
          onTest={(id) => bffClient.testCatalogWebhook(id)}
          onFlushAll={() => bffClient.flushCatalogWebhooks()}
          onFlushOne={(id) => bffClient.flushCatalogWebhook(id)}
        />
      ) : (
        <>

      <div className="stack-sm">
        <div className="row-between">
          <h2 className="card-title">Categorías ({categories.length})</h2>
        </div>
        <DataTable<Category>
          columns={categoryColumns}
          data={categories}
          rowKey={(c) => c.id}
          isLoading={loading}
          skeletonRows={3}
          emptyTitle="Sin categorías"
          emptyDescription={
            canWrite
              ? 'Crea categorías para agrupar tus servicios y productos.'
              : 'Aún no hay categorías disponibles en el catálogo.'
          }
          emptyIcon={<Folder size={22} />}
          emptyAction={
            canWrite ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<FolderPlus size={14} />}
                onClick={() => openCategoryDrawer(null)}
              >
                Nueva categoría
              </Button>
            ) : undefined
          }
        />
      </div>

      <div className="stack-sm">
        <div className="row-between">
          <h2 className="card-title">Servicios y productos ({filteredItems.length})</h2>
        </div>
        <DataTable<CatalogItem>
          columns={itemColumns}
          data={filteredItems}
          rowKey={(i) => i.id}
          isLoading={loading}
          searchValue={searchItem}
          onSearchChange={setSearchItem}
          searchPlaceholder="Buscar por nombre o código..."
          toolbar={
            <div className="filter-pills">
              {(['ALL', 'SERVICE', 'PRODUCT', 'BUNDLE'] as TypeFilter[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={`pill-btn ${typeFilter === tab ? 'active' : ''}`}
                  onClick={() => setTypeFilter(tab)}
                >
                  {TYPE_FILTER_LABEL[tab]}
                </button>
              ))}
            </div>
          }
          emptyTitle="Sin elementos en el catálogo"
          emptyDescription="No hay ítems que coincidan con el filtro seleccionado."
          emptyIcon={<Package size={22} />}
          emptyAction={
            canWrite ? (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={() => openItemDrawer(null)}
              >
                Nuevo ítem
              </Button>
            ) : undefined
          }
        />
      </div>
        </>
      )}
    </div>
  );
}
