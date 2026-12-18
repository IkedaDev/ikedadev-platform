import {
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Package,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { CatalogItemEditor } from '../components/catalog/CatalogItemEditor';
import { DeployHooksPanel } from '../components/shared/DeployHooksPanel';
import { ExcelImportDrawer } from '../components/shared/ExcelImportDrawer';
import { ExportMenuButton } from '../components/shared/ExportMenuButton';
import { PendingPublishBanner } from '../components/shared/PendingPublishBanner';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BulkCatalogItemInput,
  CatalogItem,
  CatalogItemType,
  Category,
  Criteria,
  PublishWebhook,
} from '../types/api';
import {
  Button,
  DataTable,
  Input,
  StatusBadge,
  Textarea,
  formatMoney,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';
import { downloadSpreadsheet, type ImportFieldDefinition } from '../utils/spreadsheet';
import { sanitizeImageUrl } from '../utils/url';

type CatalogTab = 'items' | 'categories' | 'webhooks';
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

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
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

  const [activeItem, setActiveItem] = useState<CatalogItem | 'new' | null>(null);
  const [activeTab, setActiveTab] = useState<CatalogTab>('items');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [searchItem, setSearchItem] = useState('');
  const [searchCategory, setSearchCategory] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);
  const editorDirtyRef = useRef(false);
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

  const itemCountByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (item.category_id) {
        counts.set(item.category_id, (counts.get(item.category_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [items]);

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

  const filteredCategories = useMemo(() => {
    const q = searchCategory.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q)),
    );
  }, [categories, searchCategory]);

  const openItemEditor = useCallback((item: CatalogItem | null) => {
    editorDirtyRef.current = false;
    setActiveItem(item ?? 'new');
  }, []);

  const closeItemEditor = useCallback(
    async (force = false) => {
      if (!force && editorDirtyRef.current) {
        const ok = await confirm({
          title: 'Cambios sin guardar',
          message: 'Tienes cambios sin guardar en este ítem. ¿Deseas salir y descartarlos?',
          variant: 'danger',
          confirmLabel: 'Salir sin guardar',
          cancelLabel: 'Seguir editando',
        });
        if (!ok) return;
      }
      editorDirtyRef.current = false;
      setActiveItem(null);
    },
    [confirm],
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
        render: (c) => (
          <div className="stack-xs min-w-0">
            <span className="font-semibold truncate">{c.name}</span>
            <span className="text-xs text-muted truncate">/{c.slug}</span>
          </div>
        ),
      },
      {
        key: 'description',
        header: 'Descripción',
        hideOnMobile: true,
        render: (c) => <span className="text-sm text-muted">{c.description ?? '—'}</span>,
      },
      {
        key: 'items_count',
        header: 'Ítems',
        hideOnMobile: true,
        render: (c) => {
          const count = itemCountByCategory.get(c.id) ?? 0;
          return <StatusBadge label={`${count}`} tone="gray" />;
        },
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
    [busyRowId, canWrite, itemCountByCategory, openCategoryDrawer, handleDeleteCategory],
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
              <div className="row-xs row-wrap">
                <span className="font-semibold truncate">{i.name}</span>
                {i.variants && i.variants.length > 0 && (
                  <StatusBadge
                    label={`${i.variants.length} ${i.variants.length === 1 ? 'variante' : 'variantes'}`}
                    tone="gray"
                  />
                )}
              </div>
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
                    onClick={() => openItemEditor(i)}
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
    [busyRowId, canWrite, categoryMap, openItemEditor, handleDeleteItem],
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
            if (
              bufferMinutes !== undefined &&
              (!Number.isFinite(bufferMinutes) || bufferMinutes < 0)
            ) {
              return {
                error: { field: 'buffer_minutes', message: 'Buffer debe ser >= 0.' },
              };
            }

            const rawTax = (values.tax_rate_bps ?? '').trim();
            const taxRateBps = rawTax ? Number.parseInt(rawTax, 10) : undefined;
            if (
              taxRateBps !== undefined &&
              (!Number.isFinite(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000)
            ) {
              return {
                error: {
                  field: 'tax_rate_bps',
                  message: 'Impuesto (bps) debe estar entre 0 y 10000.',
                },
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
                error: {
                  field: 'currency',
                  message: `Moneda inválida '${currency}' (usa 3 letras ISO 4217).`,
                },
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
  }, [
    openDrawer,
    closeDrawer,
    catalogImportFields,
    settings.locale.currency,
    loadData,
    typeFilter,
  ]);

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

  // Full-page workspace editor (same UX pattern as Blog & Gallery)
  if (activeItem !== null) {
    return (
      <CatalogItemEditor
        initialItem={activeItem === 'new' ? null : activeItem}
        categories={categories}
        defaultCurrency={settings.locale.currency}
        canWrite={canWrite}
        canUploadMedia={canUploadCatalogMedia}
        onDirtyChange={(dirty) => {
          editorDirtyRef.current = dirty;
        }}
        onSaved={() => {
          void loadData(typeFilter, { afterMutation: true });
        }}
        onDeleted={() => {
          void loadData(typeFilter, { afterMutation: true });
        }}
        onClose={(force) => void closeItemEditor(Boolean(force))}
      />
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Catálogo</h1>
          <p className="page-subtitle">
            Administra tus productos, servicios agendables, variantes y categorías.
          </p>
        </div>

        {activeTab === 'items' && (canWrite || canExport) && (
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
              <Button
                variant="primary"
                icon={<Plus size={15} />}
                onClick={() => openItemEditor(null)}
              >
                Nuevo ítem
              </Button>
            )}
          </div>
        )}

        {activeTab === 'categories' && canWrite && (
          <div className="page-actions row-wrap">
            <Button
              variant="primary"
              icon={<FolderPlus size={15} />}
              onClick={() => openCategoryDrawer(null)}
            >
              Nueva categoría
            </Button>
          </div>
        )}
      </div>

      {activeTab !== 'webhooks' && canWriteWebhooks && (
        <PendingPublishBanner
          webhooks={webhooks}
          canPublish={canWriteWebhooks}
          onFlushAll={() => bffClient.flushCatalogWebhooks()}
          onFlushed={() => void loadWebhooks()}
          scopeLabel="del catálogo"
        />
      )}

      {/* Navigation Tabs (matching Blog / ContentView) */}
      <div className="content-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'items'}
          className={`content-tab ${activeTab === 'items' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('items')}
        >
          <Package size={15} />
          <span>Productos y Servicios ({items.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'categories'}
          className={`content-tab ${activeTab === 'categories' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('categories')}
        >
          <Folder size={15} />
          <span>Categorías ({categories.length})</span>
        </button>
        {canReadWebhooks && (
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
        )}
      </div>

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      {activeTab === 'items' && (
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
              {(['ALL', 'PRODUCT', 'SERVICE', 'BUNDLE'] as TypeFilter[]).map((tab) => (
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
          emptyDescription="Crea tu primer producto, servicio o paquete para comenzar."
          emptyIcon={<Package size={22} />}
          emptyAction={
            canWrite ? (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={() => openItemEditor(null)}
              >
                Nuevo ítem
              </Button>
            ) : undefined
          }
        />
      )}

      {activeTab === 'categories' && (
        <DataTable<Category>
          columns={categoryColumns}
          data={filteredCategories}
          rowKey={(c) => c.id}
          isLoading={loading}
          skeletonRows={4}
          searchValue={searchCategory}
          onSearchChange={setSearchCategory}
          searchPlaceholder="Buscar categorías..."
          emptyTitle="Sin categorías"
          emptyDescription={
            canWrite
              ? 'Crea categorías para agrupar tus productos y servicios.'
              : 'Aún no hay categorías disponibles en el catálogo.'
          }
          emptyIcon={<Folder size={22} />}
          emptyAction={
            canWrite ? (
              <Button
                variant="primary"
                size="sm"
                icon={<FolderPlus size={14} />}
                onClick={() => openCategoryDrawer(null)}
              >
                Nueva categoría
              </Button>
            ) : undefined
          }
        />
      )}

      {activeTab === 'webhooks' && canReadWebhooks && (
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
      )}
    </div>
  );
}
