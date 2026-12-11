import {
  Activity,
  CalendarDays,
  CalendarPlus,
  Check,
  Copy,
  Eye,
  MessageCircle,
  Pencil,
  Plus,
  SlidersHorizontal,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { ExcelImportDrawer } from '../components/shared/ExcelImportDrawer';
import { ExportMenuButton } from '../components/shared/ExportMenuButton';
import { useTheme } from '../context/ThemeProvider';
import { downloadSpreadsheet, type ImportFieldDefinition } from '../utils/spreadsheet';
import type {
  AuthUser,
  BffHealth,
  BookingStatus,
  BulkClientInput,
  Client,
  ClientBookingCompactItem,
  ClientBookingsHistory,
  ClientCustomField,
  ClientTag,
  Criteria,
  CustomFieldType,
  PaginationMeta,
  TagTone,
  TelemetryEvent,
} from '../types/api';
import {
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Textarea,
  formatDateTime,
  formatMoney,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

const CUSTOM_FIELD_TYPE_OPTIONS: Array<{ value: CustomFieldType; label: string }> = [
  { value: 'text', label: 'Texto' },
  { value: 'number', label: 'Número' },
  { value: 'date', label: 'Fecha' },
  { value: 'boolean', label: 'Sí / No' },
  { value: 'select', label: 'Lista desplegable' },
];

const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Texto',
  number: 'Número',
  date: 'Fecha',
  boolean: 'Sí / No',
  select: 'Lista',
};

const TAG_TONE_OPTIONS: Array<{ value: TagTone; label: string }> = [
  { value: 'gray', label: 'Gris (neutro)' },
  { value: 'blue', label: 'Azul' },
  { value: 'green', label: 'Verde' },
  { value: 'amber', label: 'Ámbar' },
  { value: 'red', label: 'Rojo' },
];

const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: 'Pendiente',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'En curso',
  COMPLETED: 'Completada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

function bookingStatusTone(status: BookingStatus): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'green';
    case 'SCHEDULED':
    case 'IN_PROGRESS':
      return 'blue';
    case 'PENDING':
      return 'amber';
    case 'CANCELLED':
    case 'NO_SHOW':
      return 'red';
  }
}

const EVENT_LABELS: Record<string, string> = {
  'page.viewed': 'Vista visitada',
  'client.created': 'Cliente registrado',
  'client.updated': 'Ficha actualizada',
  'client.deleted': 'Cliente eliminado',
  'booking.created': 'Reserva creada',
  'booking.updated': 'Reserva actualizada',
  'booking.cancelled': 'Reserva cancelada',
  'booking.completed': 'Reserva completada',
  'booking.deleted': 'Reserva eliminada',
};

function humanEventLabel(name: string): string {
  return (
    EVENT_LABELS[name] ??
    name
      .replace(/[._-]+/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase())
  );
}

function formatCustomFieldDisplayValue(value: unknown, def?: ClientCustomField): string {
  if (def?.field_type === 'boolean') {
    if (value === true || value === 'true') return 'Sí';
    if (value === false || value === 'false') return 'No';
  }
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

function toWhatsAppUrl(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return `https://wa.me/${digits}`;
}

function isPresentMetadataValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

function resolveTagTone(tagName: string, tagToneMap: Map<string, TagTone>): StatusTone {
  return tagToneMap.get(tagName.trim().toLowerCase()) ?? 'gray';
}

// ============================================================================
// Admin Drawer: Unified "Personalizar ficha" (Campos personalizados | Etiquetas)
// ============================================================================

interface CustomFieldsTabProps {
  initialFields: ClientCustomField[];
  onUpdated: (next: ClientCustomField[]) => void;
}

function CustomFieldsTab({ initialFields, onUpdated }: CustomFieldsTabProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [fields, setFields] = useState<ClientCustomField[]>(initialFields);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [fieldType, setFieldType] = useState<CustomFieldType>('text');
  const [optionsText, setOptionsText] = useState('');
  const [placeholder, setPlaceholder] = useState('');
  const [sortOrder, setSortOrder] = useState(String(initialFields.length));
  const [isRequired, setIsRequired] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const editingField = useMemo(
    () => fields.find((f) => f.id === editingId) ?? null,
    [fields, editingId],
  );

  const resetForm = (nextLen = fields.length) => {
    setEditingId(null);
    setLabel('');
    setFieldType('text');
    setOptionsText('');
    setPlaceholder('');
    setSortOrder(String(nextLen));
    setIsRequired(false);
    setFormError(null);
  };

  const startEdit = (field: ClientCustomField) => {
    setEditingId(field.id);
    setLabel(field.label);
    setFieldType(field.field_type);
    setOptionsText((field.options ?? []).join('\n'));
    setPlaceholder(field.placeholder ?? '');
    setSortOrder(String(field.sort_order));
    setIsRequired(field.is_required);
    setFormError(null);
  };

  const refreshFields = async () => {
    const next = await bffClient.listClientCustomFields({ silent: true });
    setFields(next);
    onUpdated(next);
    return next;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setFormError('La etiqueta del campo es obligatoria.');
      return;
    }

    const parsedOptions =
      fieldType === 'select'
        ? optionsText
            .split(/\r?\n|,/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    if (fieldType === 'select' && parsedOptions.length === 0) {
      setFormError('Agrega al menos una opción para la lista desplegable.');
      return;
    }

    const parsedOrder = Number.parseInt(sortOrder, 10);
    const safeOrder = Number.isNaN(parsedOrder) ? 0 : parsedOrder;

    setSaving(true);
    try {
      if (editingId) {
        await bffClient.updateClientCustomField(editingId, {
          label: trimmedLabel,
          field_type: fieldType,
          options: parsedOptions,
          placeholder: placeholder.trim(),
          is_required: isRequired,
          sort_order: safeOrder,
        });
        toast.success(`Campo "${trimmedLabel}" actualizado.`);
      } else {
        await bffClient.createClientCustomField({
          label: trimmedLabel,
          field_type: fieldType,
          options: parsedOptions,
          placeholder: placeholder.trim() || null,
          is_required: isRequired,
          sort_order: safeOrder,
        });
        toast.success(`Campo "${trimmedLabel}" creado para todos los clientes del negocio.`);
      }
      const next = await refreshFields();
      resetForm(next.length);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar el campo personalizado.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (field: ClientCustomField) => {
    if (busyDeleteId === field.id) return;
    const ok = await confirm({
      title: 'Eliminar campo personalizado',
      message: `¿Eliminar "${field.label}"? Dejará de aparecer en los formularios de nuevos clientes, pero los valores ya guardados en clientes existentes se conservarán como datos históricos.`,
      variant: 'danger',
      confirmLabel: 'Eliminar campo',
    });
    if (!ok) return;

    setBusyDeleteId(field.id);
    try {
      await bffClient.deleteClientCustomField(field.id);
      toast.success(`Campo "${field.label}" eliminado.`);
      const next = await refreshFields();
      if (editingId === field.id) {
        resetForm(next.length);
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error eliminando campo.');
      }
    } finally {
      setBusyDeleteId((prev) => (prev === field.id ? null : prev));
    }
  };

  return (
    <div className="stack-lg">
      <form className="card card-compact form-grid" onSubmit={handleSubmit}>
        <div className="row-between">
          <h3 className="card-title">
            {editingField ? `Editar campo: ${editingField.label}` : 'Nuevo campo personalizado'}
          </h3>
          {editingField && (
            <Button variant="ghost" size="sm" type="button" onClick={() => resetForm()}>
              Cancelar edición
            </Button>
          )}
        </div>

        {formError && (
          <div className="alert-banner alert-banner-danger" role="alert">
            <div className="alert-banner-body">{formError}</div>
          </div>
        )}

        <div className="form-grid-2">
          <Input
            label="Nombre del campo"
            required
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Ej: Peso (kg), Estatura, Previsión"
          />
          <Select
            label="Tipo de dato"
            value={fieldType}
            onChange={(e) => setFieldType(e.target.value as CustomFieldType)}
          >
            {CUSTOM_FIELD_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>

        {editingField && (
          <p className="text-xs text-muted">
            Clave interna inmutable: <code>{editingField.key}</code> (renombrar la etiqueta mantiene
            intactos los datos históricos).
          </p>
        )}

        {fieldType === 'select' && (
          <Textarea
            label="Opciones de la lista"
            required
            value={optionsText}
            onChange={(e) => setOptionsText(e.target.value)}
            placeholder={'Fonasa\nIsapre\nParticular'}
            hint="Escribe una opción por línea (o sepáralas con comas)."
          />
        )}

        <div className="form-grid-2">
          {fieldType !== 'boolean' && fieldType !== 'date' && (
            <Input
              label="Texto de ayuda (placeholder)"
              value={placeholder}
              onChange={(e) => setPlaceholder(e.target.value)}
              placeholder="Ej: 68.5"
            />
          )}
          <Input
            label="Orden"
            type="number"
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
          />
        </div>

        <Checkbox
          checked={isRequired}
          onChange={(e) => setIsRequired(e.target.checked)}
          label="Campo obligatorio al crear o editar ficha"
        />

        <div className="row-end">
          <Button variant="primary" type="submit" isLoading={saving} icon={<Plus size={14} />}>
            {editingField ? 'Guardar cambios' : 'Agregar campo'}
          </Button>
        </div>
      </form>

      <div className="stack-sm">
        <div className="row-between">
          <h3 className="card-title">Campos activos del negocio</h3>
          <StatusBadge label={`${fields.length} / 50`} tone="gray" />
        </div>

        {fields.length === 0 ? (
          <EmptyState
            title="Sin campos personalizados"
            description="Crea campos como Peso, Estatura o Previsión para que todo tu equipo los complete al registrar clientes."
            icon={<SlidersHorizontal size={20} />}
          />
        ) : (
          <div className="client-cf-list">
            {fields.map((f) => (
              <div key={f.id} className="client-cf-item">
                <div className="stack-xs min-w-0">
                  <div className="row-sm row-wrap">
                    <span className="font-semibold text-sm">{f.label}</span>
                    <StatusBadge label={CUSTOM_FIELD_TYPE_LABELS[f.field_type]} tone="blue" />
                    {f.is_required && <StatusBadge label="Obligatorio" tone="amber" />}
                  </div>
                  <span className="text-xs text-muted">
                    Clave: <code>{f.key}</code> · Orden: {f.sort_order}
                    {f.field_type === 'select' && f.options.length > 0
                      ? ` · Opciones: ${f.options.join(', ')}`
                      : ''}
                  </span>
                </div>
                <div className="row-xs">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Pencil size={13} />}
                    onClick={() => startEdit(f)}
                    aria-label={`Editar campo ${f.label}`}
                  />
                  <Button
                    variant="danger"
                    size="sm"
                    icon={<Trash2 size={13} />}
                    onClick={() => handleDelete(f)}
                    disabled={busyDeleteId === f.id}
                    isLoading={busyDeleteId === f.id}
                    aria-label={`Eliminar campo ${f.label}`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface ClientTagsTabProps {
  initialTags: ClientTag[];
  onUpdated: (next: ClientTag[], renamed?: boolean) => void;
}

function ClientTagsTab({ initialTags, onUpdated }: ClientTagsTabProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [tags, setTags] = useState<ClientTag[]>(initialTags);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [tone, setTone] = useState<TagTone>('gray');
  const [saving, setSaving] = useState(false);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const editingTag = useMemo(
    () => tags.find((t) => t.id === editingId) ?? null,
    [tags, editingId],
  );

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setTone('gray');
    setFormError(null);
  };

  const startEdit = (tag: ClientTag) => {
    setEditingId(tag.id);
    setName(tag.name);
    setTone(tag.tone);
    setFormError(null);
  };

  const refreshTags = async (renamed = false) => {
    const next = await bffClient.listClientTags({ silent: true });
    setTags(next);
    onUpdated(next, renamed);
    return next;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('El nombre de la etiqueta es obligatorio.');
      return;
    }
    if (trimmed.length > 40) {
      setFormError('El nombre de la etiqueta no puede superar 40 caracteres.');
      return;
    }

    setSaving(true);
    try {
      let renamed = false;
      if (editingId) {
        renamed = Boolean(editingTag && editingTag.name !== trimmed);
        await bffClient.updateClientTag(editingId, { name: trimmed, tone });
        toast.success(
          renamed
            ? `Etiqueta renombrada a "${trimmed}" y actualizada en todos los clientes.`
            : `Etiqueta "${trimmed}" actualizada.`,
        );
      } else {
        await bffClient.createClientTag({ name: trimmed, tone });
        toast.success(`Etiqueta "${trimmed}" creada.`);
      }
      await refreshTags(renamed);
      resetForm();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar la etiqueta.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tag: ClientTag) => {
    if (busyDeleteId === tag.id) return;
    const ok = await confirm({
      title: 'Eliminar etiqueta del catálogo',
      message: `¿Eliminar la etiqueta "${tag.name}"? Ya no podrá asignarse a nuevos clientes, pero los clientes que ya la tengan la conservarán como etiqueta histórica removible.`,
      variant: 'danger',
      confirmLabel: 'Eliminar etiqueta',
    });
    if (!ok) return;

    setBusyDeleteId(tag.id);
    try {
      await bffClient.deleteClientTag(tag.id);
      toast.success(`Etiqueta "${tag.name}" eliminada.`);
      if (editingId === tag.id) {
        resetForm();
      }
      await refreshTags(false);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error eliminando etiqueta.');
      }
    } finally {
      setBusyDeleteId((prev) => (prev === tag.id ? null : prev));
    }
  };

  return (
    <div className="stack-lg">
      <form className="card card-compact form-grid" onSubmit={handleSubmit}>
        <div className="row-between">
          <h3 className="card-title">
            {editingTag ? `Editar etiqueta: ${editingTag.name}` : 'Nueva etiqueta'}
          </h3>
          {editingTag && (
            <Button variant="ghost" size="sm" type="button" onClick={resetForm}>
              Cancelar edición
            </Button>
          )}
        </div>

        {formError && (
          <div className="alert-banner alert-banner-danger" role="alert">
            <div className="alert-banner-body">{formError}</div>
          </div>
        )}

        <div className="form-grid-2">
          <Input
            label="Nombre"
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ej: VIP, Convenio, Frecuente"
          />
          <Select
            label="Color"
            value={tone}
            onChange={(e) => setTone(e.target.value as TagTone)}
          >
            {TAG_TONE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>

        <div className="row-between row-wrap">
          <div className="client-tag-preview">
            <span className="text-xs text-muted">Vista previa:</span>
            <StatusBadge label={name.trim() || 'Etiqueta'} tone={tone} />
          </div>
          <Button variant="primary" type="submit" isLoading={saving} icon={<Plus size={14} />}>
            {editingTag ? 'Guardar cambios' : 'Agregar etiqueta'}
          </Button>
        </div>
      </form>

      <div className="stack-sm">
        <div className="row-between">
          <h3 className="card-title">Catálogo de etiquetas del negocio</h3>
          <StatusBadge label={`${tags.length} / 50`} tone="gray" />
        </div>

        {tags.length === 0 ? (
          <EmptyState
            title="Sin etiquetas configuradas"
            description="Crea etiquetas consistentes para segmentar tu cartera de clientes. Tus colaboradores solo podrán seleccionar las etiquetas de este catálogo."
            icon={<Tag size={20} />}
          />
        ) : (
          <div className="client-cf-list">
            {tags.map((t) => (
              <div key={t.id} className="client-tag-item">
                <div className="row-sm min-w-0">
                  <StatusBadge label={t.name} tone={t.tone} />
                </div>
                <div className="row-xs">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Pencil size={13} />}
                    onClick={() => startEdit(t)}
                    aria-label={`Editar etiqueta ${t.name}`}
                  />
                  <Button
                    variant="danger"
                    size="sm"
                    icon={<Trash2 size={13} />}
                    onClick={() => handleDelete(t)}
                    disabled={busyDeleteId === t.id}
                    isLoading={busyDeleteId === t.id}
                    aria-label={`Eliminar etiqueta ${t.name}`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface CustomizeClientSchemaDrawerProps {
  initialFields: ClientCustomField[];
  initialTags: ClientTag[];
  onFieldsUpdated: (next: ClientCustomField[]) => void;
  onTagsUpdated: (next: ClientTag[], renamed?: boolean) => void;
}

function CustomizeClientSchemaDrawer({
  initialFields,
  initialTags,
  onFieldsUpdated,
  onTagsUpdated,
}: CustomizeClientSchemaDrawerProps) {
  const [tab, setTab] = useState<'fields' | 'tags'>('fields');

  return (
    <div className="stack-md">
      <div className="tabs" role="tablist" aria-label="Personalización de ficha de clientes">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'fields'}
          className={`tab-btn ${tab === 'fields' ? 'active' : ''}`}
          onClick={() => setTab('fields')}
        >
          Campos personalizados
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'tags'}
          className={`tab-btn ${tab === 'tags' ? 'active' : ''}`}
          onClick={() => setTab('tags')}
        >
          Etiquetas
        </button>
      </div>

      {tab === 'fields' ? (
        <CustomFieldsTab initialFields={initialFields} onUpdated={onFieldsUpdated} />
      ) : (
        <ClientTagsTab initialTags={initialTags} onUpdated={onTagsUpdated} />
      )}
    </div>
  );
}

// ============================================================================
// Client Create / Edit Drawer Form
// ============================================================================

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

function buildInitialCustomValues(
  customFields: ClientCustomField[],
  metadata?: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {};
  const meta = metadata ?? {};
  for (const def of customFields) {
    const raw = meta[def.key];
    if (raw === undefined || raw === null) {
      result[def.key] = '';
    } else if (def.field_type === 'boolean') {
      result[def.key] =
        raw === true || raw === 'true'
          ? 'true'
          : raw === false || raw === 'false'
            ? 'false'
            : '';
    } else if (typeof raw === 'object') {
      result[def.key] = JSON.stringify(raw);
    } else {
      result[def.key] = String(raw);
    }
  }
  return result;
}

interface ClientFormProps {
  initialClient: Client | null;
  customFields: ClientCustomField[];
  clientTags: ClientTag[];
  isAdmin: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

function ClientDrawerForm({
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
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

// ============================================================================
// Client 360 Drawer (Quick Actions, Readable Custom Fields, Bookings & Timeline)
// ============================================================================

interface Client360DrawerProps {
  client: Client;
  customFields: ClientCustomField[];
  tagToneMap: Map<string, TagTone>;
  showActivity: boolean;
  showBookings: boolean;
  canScheduleBooking: boolean;
  onEdit?: () => void;
  onScheduleBooking?: (client: Client) => void;
}

function Client360Drawer({
  client,
  customFields,
  tagToneMap,
  showActivity,
  showBookings,
  canScheduleBooking,
  onEdit,
  onScheduleBooking,
}: Client360DrawerProps) {
  const { toast } = useToast();
  const [timeline, setTimeline] = useState<TelemetryEvent[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(showActivity);
  const [bookingsHistory, setBookingsHistory] = useState<ClientBookingsHistory | null>(null);
  const [loadingBookings, setLoadingBookings] = useState(showBookings);

  useEffect(() => {
    if (!showActivity) {
      setTimeline([]);
      setLoadingTimeline(false);
      return;
    }
    let active = true;
    setLoadingTimeline(true);
    bffClient
      .getClientTimeline(client.id, { page: 1, limit: 20 }, { silent: true })
      .then((res) => {
        if (active) setTimeline(res.data ?? []);
      })
      .catch(() => {
        if (active) setTimeline([]);
      })
      .finally(() => {
        if (active) setLoadingTimeline(false);
      });
    return () => {
      active = false;
    };
  }, [client.id, showActivity]);

  useEffect(() => {
    if (!showBookings) {
      setBookingsHistory(null);
      setLoadingBookings(false);
      return;
    }
    let active = true;
    setLoadingBookings(true);
    bffClient
      .getClientBookings(client.id, { silent: true })
      .then((res) => {
        if (active) setBookingsHistory(res);
      })
      .catch(() => {
        if (active) setBookingsHistory(null);
      })
      .finally(() => {
        if (active) setLoadingBookings(false);
      });
    return () => {
      active = false;
    };
  }, [client.id, showBookings]);

  const whatsappUrl = toWhatsAppUrl(client.phone);

  const handleCopy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copiado al portapapeles.`);
    } catch {
      toast.error(`No pudimos copiar el ${label.toLowerCase()}.`);
    }
  };

  const definedFieldEntries = useMemo(() => {
    const meta = client.metadata ?? {};
    return customFields
      .filter((def) => isPresentMetadataValue(meta[def.key]))
      .map((def) => ({
        key: def.key,
        label: def.label,
        value: formatCustomFieldDisplayValue(meta[def.key], def),
      }));
  }, [client.metadata, customFields]);

  const historicalEntries = useMemo(() => {
    const activeKeys = new Set(customFields.map((f) => f.key));
    return Object.entries(client.metadata ?? {}).filter(
      ([k, v]) => !activeKeys.has(k) && isPresentMetadataValue(v),
    );
  }, [client.metadata, customFields]);

  const renderBookingRow = (b: ClientBookingCompactItem) => {
    const servicesText =
      b.items.length > 0
        ? b.items
            .map((i) => (i.quantity > 1 ? `${i.name_snapshot} ×${i.quantity}` : i.name_snapshot))
            .join(', ')
        : b.booking_code;

    return (
      <div key={b.id} className="client-booking-row">
        <div className="row-between row-wrap">
          <span className="text-sm font-semibold">{servicesText}</span>
          <StatusBadge label={BOOKING_STATUS_LABEL[b.status]} tone={bookingStatusTone(b.status)} />
        </div>
        <div className="row-between row-wrap text-xs text-muted">
          <span>
            {formatDateTime(b.starts_at)}
            {b.calendar_name ? ` · ${b.calendar_name}` : ''}
          </span>
          <span className="font-semibold">{formatMoney(b.total_price, b.currency)}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="stack-lg">
      <div className="card card-compact stack-md">
        <div className="row-between row-wrap">
          <div className="stack-xs">
            <span className="font-bold">{client.full_name}</span>
            <div className="row-xs row-wrap">
              <StatusBadge
                label={client.is_active ? 'Activo' : 'Inactivo'}
                tone={client.is_active ? 'green' : 'gray'}
              />
              {(client.tags ?? []).map((tag) => (
                <StatusBadge key={tag} label={tag} tone={resolveTagTone(tag, tagToneMap)} />
              ))}
            </div>
          </div>
          {onEdit && (
            <Button variant="secondary" size="sm" icon={<Pencil size={13} />} onClick={onEdit}>
              Editar ficha
            </Button>
          )}
        </div>

        {(whatsappUrl || (canScheduleBooking && onScheduleBooking)) && (
          <div className="client-quick-actions">
            {whatsappUrl && (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                <MessageCircle size={14} />
                <span>WhatsApp</span>
              </a>
            )}
            {canScheduleBooking && onScheduleBooking && (
              <Button
                variant="primary"
                size="sm"
                icon={<CalendarPlus size={14} />}
                onClick={() => onScheduleBooking(client)}
              >
                Agendar reserva
              </Button>
            )}
          </div>
        )}

        <div className="detail-list">
          <div className="detail-row">
            <span className="text-muted">RUT / Documento</span>
            <span>{client.tax_id ?? '—'}</span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Correo</span>
            {client.email ? (
              <span className="client-copy-row">
                <span>{client.email}</span>
                <button
                  type="button"
                  className="client-copy-btn"
                  onClick={() => void handleCopy(client.email ?? '', 'Correo')}
                  aria-label="Copiar correo"
                  title="Copiar correo"
                >
                  <Copy size={13} />
                </button>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="detail-row">
            <span className="text-muted">Teléfono</span>
            {client.phone ? (
              <span className="client-copy-row">
                <span>{client.phone}</span>
                <button
                  type="button"
                  className="client-copy-btn"
                  onClick={() => void handleCopy(client.phone ?? '', 'Teléfono')}
                  aria-label="Copiar teléfono"
                  title="Copiar teléfono"
                >
                  <Copy size={13} />
                </button>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="detail-row">
            <span className="text-muted">Dirección</span>
            <span>{client.address ?? '—'}</span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Registrado</span>
            <span className="text-xs">{formatDateTime(client.created_at)}</span>
          </div>
        </div>

        {client.notes && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Notas internas</span>
            <p className="text-sm">{client.notes}</p>
          </div>
        )}

        {definedFieldEntries.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Campos personalizados</span>
            <div className="detail-list">
              {definedFieldEntries.map((entry) => (
                <div key={entry.key} className="detail-row">
                  <span className="text-muted">{entry.label}</span>
                  <span>{entry.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {historicalEntries.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Otros datos históricos</span>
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
      </div>

      {showBookings && (
        <div className="stack-sm">
          <div className="row-between row-wrap">
            <h3 className="card-title">Reservas</h3>
            {bookingsHistory && (
              <div className="row-xs row-wrap">
                <StatusBadge
                  label={`Asistidas: ${bookingsHistory.summary.completed}`}
                  tone="green"
                />
                <StatusBadge
                  label={`No asistió: ${bookingsHistory.summary.no_show}`}
                  tone={bookingsHistory.summary.no_show > 0 ? 'red' : 'gray'}
                />
              </div>
            )}
          </div>

          {loadingBookings ? (
            <div className="stack-sm">
              <Skeleton variant="line" />
              <Skeleton variant="line-sm" />
            </div>
          ) : !bookingsHistory ||
            (bookingsHistory.upcoming.length === 0 && bookingsHistory.recent.length === 0) ? (
            <EmptyState
              title="Sin reservas registradas"
              description="Las reservas próximas y pasadas de este cliente aparecerán aquí."
              icon={<CalendarDays size={20} />}
            />
          ) : (
            <div className="stack-md">
              {bookingsHistory.upcoming.length > 0 && (
                <div className="stack-xs">
                  <span className="text-xs font-semibold text-muted">Próximas</span>
                  {bookingsHistory.upcoming.map(renderBookingRow)}
                </div>
              )}
              {bookingsHistory.recent.length > 0 && (
                <div className="stack-xs">
                  <span className="text-xs font-semibold text-muted">Recientes</span>
                  {bookingsHistory.recent.map(renderBookingRow)}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showActivity && (
        <div className="stack-sm">
          <div className="row-between">
            <h3 className="card-title">Historial de actividad</h3>
            <StatusBadge label={`${timeline.length} registros`} tone="blue" />
          </div>

          {loadingTimeline ? (
            <div className="stack-sm">
              <Skeleton variant="line" />
              <Skeleton variant="line" />
              <Skeleton variant="line-sm" />
            </div>
          ) : timeline.length === 0 ? (
            <EmptyState
              title="Sin actividad registrada"
              description="Las reservas e interacciones de este cliente aparecerán aquí."
              icon={<Activity size={20} />}
            />
          ) : (
            <div className="timeline-list">
              {timeline.map((ev) => (
                <div key={ev.id} className="timeline-item">
                  <span className="timeline-dot" />
                  <div className="row-between">
                    <span className="text-sm font-semibold">{humanEventLabel(ev.event_name)}</span>
                    <StatusBadge
                      label={ev.kind === 'AUDIT' ? 'Cambio' : 'Interacción'}
                      tone={ev.kind === 'AUDIT' ? 'amber' : 'blue'}
                    />
                  </div>
                  <span className="text-xs text-muted">{formatDateTime(ev.occurred_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Main View
// ============================================================================

export interface ClientsViewProps {
  user: AuthUser;
  health?: BffHealth | null;
  onScheduleBooking?: (client: Client) => void;
}

export function ClientsView({ user, health, onScheduleBooking }: ClientsViewProps) {
  const { settings } = useTheme();
  const { can, isAdmin } = usePermissions(user);
  const canWrite = can('crm:write');
  const canRead = can('crm:read');
  const effectiveFeatures = resolveEffectiveFeatures(settings.features, health);
  const canExport = effectiveFeatures.crm && canRead;
  const canImport = effectiveFeatures.crm && canWrite;
  const canViewActivity = effectiveFeatures.telemetry && can('telemetry:read');
  const canViewBookings = effectiveFeatures.bookings && can('bookings:read');
  const canScheduleBooking =
    effectiveFeatures.bookings && can('bookings:write') && can('events:write');

  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [clients, setClients] = useState<Client[]>([]);
  const [customFields, setCustomFields] = useState<ClientCustomField[]>([]);
  const [clientTags, setClientTags] = useState<ClientTag[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);

  const tagToneMap = useMemo(() => {
    const map = new Map<string, TagTone>();
    for (const t of clientTags) {
      map.set(t.name.trim().toLowerCase(), t.tone);
    }
    return map;
  }, [clientTags]);

  const loadSchemaCatalogs = useCallback(async () => {
    const [fieldsRes, tagsRes] = await Promise.allSettled([
      bffClient.listClientCustomFields({ silent: true }),
      bffClient.listClientTags({ silent: true }),
    ]);
    if (fieldsRes.status === 'fulfilled') {
      setCustomFields(fieldsRes.value);
    }
    if (tagsRes.status === 'fulfilled') {
      setClientTags(tagsRes.value);
    }
  }, []);

  useEffect(() => {
    void loadSchemaCatalogs();
  }, [loadSchemaCatalogs]);

  const loadClients = useCallback(
    async (query: string, tagFilter: string, targetPage: number) => {
      setLoading(true);
      setError(null);
      try {
        const trimmed = query.trim();
        const criteria: Criteria = {
          orderBy: [{ field: 'created_at', direction: 'desc' }],
          pagination: { page: targetPage, limit: 10 },
        };

        const andRules: Array<
          { field: string; operator: string; value?: unknown } | Record<string, unknown>
        > = [];
        if (trimmed) {
          andRules.push({
            or: [
              { field: 'full_name', operator: 'contains', value: trimmed },
              { field: 'email', operator: 'contains', value: trimmed },
              { field: 'tax_id', operator: 'contains', value: trimmed },
            ],
          });
        }
        if (tagFilter) {
          andRules.push({ field: 'tags', operator: 'contains', value: tagFilter });
        }

        if (andRules.length > 0) {
          criteria.filter = { and: andRules };
        }

        const res = await bffClient.searchClients(criteria);
        setClients(res.data);
        setPagination(res.pagination);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No pudimos cargar la lista de clientes.');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadClients(searchTerm, selectedTag, page);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchTerm, selectedTag, page, loadClients]);

  const openCustomizeDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Personalizar ficha',
      subtitle:
        'Administra los campos personalizados y el catálogo de etiquetas compartidos por todo tu equipo.',
      size: 'md',
      content: (
        <CustomizeClientSchemaDrawer
          initialFields={customFields}
          initialTags={clientTags}
          onFieldsUpdated={(next) => setCustomFields(next)}
          onTagsUpdated={(next, renamed) => {
            setClientTags(next);
            if (renamed) {
              setSelectedTag('');
              void loadClients(searchTerm, '', page);
            }
          }}
        />
      ),
    });
  }, [openDrawer, customFields, clientTags, loadClients, searchTerm, page]);

  const openClientDrawer = useCallback(
    (client: Client | null) => {
      dirtyRef.current = false;
      openDrawer({
        title: client ? 'Editar cliente' : 'Nuevo cliente',
        subtitle: client ? client.full_name : 'Registra los datos de contacto del cliente.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <ClientDrawerForm
            initialClient={client}
            customFields={customFields}
            clientTags={clientTags}
            isAdmin={isAdmin}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadClients(searchTerm, selectedTag, page);
            }}
          />
        ),
      });
    },
    [
      openDrawer,
      closeDrawer,
      customFields,
      clientTags,
      isAdmin,
      loadClients,
      searchTerm,
      selectedTag,
      page,
    ],
  );

  const openClientProfile = useCallback(
    (client: Client) => {
      dirtyRef.current = false;
      openDrawer({
        title: 'Ficha del cliente',
        subtitle: client.full_name,
        size: 'md',
        content: (
          <Client360Drawer
            client={client}
            customFields={customFields}
            tagToneMap={tagToneMap}
            showActivity={canViewActivity}
            showBookings={canViewBookings}
            canScheduleBooking={canScheduleBooking}
            onEdit={canWrite ? () => openClientDrawer(client) : undefined}
            onScheduleBooking={onScheduleBooking}
          />
        ),
      });
    },
    [
      openDrawer,
      customFields,
      tagToneMap,
      canViewActivity,
      canViewBookings,
      canScheduleBooking,
      canWrite,
      openClientDrawer,
      onScheduleBooking,
    ],
  );

  const handleDelete = useCallback(
    async (client: Client) => {
      if (busyClientId === client.id) return;
      const ok = await confirm({
        title: 'Eliminar cliente',
        message: `¿Estás seguro de eliminar a "${client.full_name}"? Esta acción no se puede deshacer.`,
        variant: 'danger',
        confirmLabel: 'Eliminar',
      });
      if (!ok) return;

      setBusyClientId(client.id);
      try {
        await bffClient.deleteClient(client.id);
        toast.success(`Cliente "${client.full_name}" eliminado.`);
        await loadClients(searchTerm, selectedTag, page);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando cliente');
        }
      } finally {
        setBusyClientId((prev) => (prev === client.id ? null : prev));
      }
    },
    [busyClientId, confirm, toast, loadClients, searchTerm, selectedTag, page],
  );

  const columns = useMemo<DataTableColumn<Client>[]>(
    () => [
      {
        key: 'full_name',
        header: 'Nombre',
        sortable: true,
        sortValue: (c) => c.full_name,
        render: (c) => (
          <div className="stack-xs">
            <span className="font-semibold">{c.full_name}</span>
            {c.address && <span className="text-xs text-muted">{c.address}</span>}
          </div>
        ),
      },
      {
        key: 'tax_id',
        header: 'RUT / Documento',
        sortable: true,
        sortValue: (c) => c.tax_id ?? '',
        render: (c) => c.tax_id ?? '—',
      },
      {
        key: 'contact',
        header: 'Contacto',
        render: (c) => (
          <div className="stack-xs">
            <span>{c.email ?? '—'}</span>
            {c.phone && <span className="text-xs text-muted">{c.phone}</span>}
          </div>
        ),
      },
      {
        key: 'tags',
        header: 'Etiquetas',
        hideOnMobile: true,
        render: (c) => {
          const tags = c.tags ?? [];
          if (tags.length === 0) {
            return <span className="text-muted">—</span>;
          }
          return (
            <div className="chip-list">
              {tags.map((tag) => (
                <StatusBadge key={tag} label={tag} tone={resolveTagTone(tag, tagToneMap)} />
              ))}
            </div>
          );
        },
      },
      {
        key: 'status',
        header: 'Estado',
        sortable: true,
        sortValue: (c) => (c.is_active ? 'Activo' : 'Inactivo'),
        render: (c) => (
          <StatusBadge
            label={c.is_active ? 'Activo' : 'Inactivo'}
            tone={c.is_active ? 'green' : 'gray'}
          />
        ),
      },
      {
        key: 'actions',
        header: 'Acciones',
        align: 'right',
        render: (c) => (
          <div className="row-end">
            <Button
              variant="ghost"
              size="sm"
              icon={<Eye size={14} />}
              onClick={() => openClientProfile(c)}
              aria-label={`Ver ficha de ${c.full_name}`}
              title="Ver ficha"
            />
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Pencil size={13} />}
                  onClick={() => openClientDrawer(c)}
                  aria-label={`Editar ${c.full_name}`}
                  title="Editar"
                />
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Trash2 size={13} />}
                  onClick={() => handleDelete(c)}
                  disabled={busyClientId === c.id}
                  isLoading={busyClientId === c.id}
                  aria-label={`Eliminar ${c.full_name}`}
                  title="Eliminar"
                />
              </>
            )}
          </div>
        ),
      },
    ],
    [busyClientId, canWrite, tagToneMap, openClientProfile, openClientDrawer, handleDelete],
  );

  const clientImportFields = useMemo<ImportFieldDefinition[]>(() => {
    const base: ImportFieldDefinition[] = [
      {
        key: 'full_name',
        label: 'Nombre completo',
        required: true,
        example: 'Sofía González',
        aliases: ['nombre', 'nombre completo', 'full_name', 'full name', 'name', 'cliente'],
      },
      {
        key: 'email',
        label: 'Correo electrónico',
        example: 'sofia@ejemplo.cl',
        aliases: ['correo', 'email', 'e-mail', 'correo electronico', 'mail'],
      },
      {
        key: 'tax_id',
        label: 'RUT / Tax ID',
        example: '12.345.678-9',
        aliases: ['rut', 'tax_id', 'tax id', 'dni', 'nit', 'cuit', 'identificacion'],
      },
      {
        key: 'phone',
        label: 'Teléfono',
        example: '+56912345678',
        aliases: ['telefono', 'phone', 'celular', 'movil', 'whatsapp'],
      },
      {
        key: 'address',
        label: 'Dirección',
        example: 'Av. Providencia 1234',
        aliases: ['direccion', 'address', 'domicilio'],
      },
      {
        key: 'tags',
        label: 'Etiquetas',
        hint: 'Separadas por coma (deben existir en el catálogo de etiquetas)',
        example: clientTags[0]?.name ?? 'VIP',
        aliases: ['etiquetas', 'tags', 'tag', 'etiqueta'],
      },
      {
        key: 'notes',
        label: 'Notas',
        example: 'Cliente preferencial',
        aliases: ['notas', 'notes', 'observaciones', 'comentarios'],
      },
      {
        key: 'is_active',
        label: 'Activo',
        hint: 'Sí / No (por defecto Sí)',
        example: 'Sí',
        aliases: ['activo', 'is_active', 'estado', 'active'],
      },
    ];

    const dynamicFields: ImportFieldDefinition[] = customFields.map((cf) => ({
      key: `cf:${cf.key}`,
      label: cf.label,
      required: cf.is_required,
      hint:
        cf.field_type === 'select' && cf.options.length > 0
          ? `Opciones: ${cf.options.join(', ')}`
          : cf.field_type === 'date'
            ? 'Formato YYYY-MM-DD'
            : undefined,
      example:
        cf.field_type === 'select'
          ? (cf.options[0] ?? '')
          : cf.field_type === 'boolean'
            ? 'Sí'
            : cf.field_type === 'date'
              ? '2026-01-15'
              : cf.field_type === 'number'
                ? '10'
                : (cf.placeholder ?? ''),
      aliases: [cf.key, cf.label],
    }));

    return [...base, ...dynamicFields];
  }, [customFields, clientTags]);

  const openImportDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Importar clientes desde Excel / CSV',
      subtitle: 'Sube una planilla para crear o actualizar clientes en lotes de hasta 200 filas.',
      size: 'lg',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ExcelImportDrawer<BulkClientInput>
          entityLabel="clientes"
          templateFileName="plantilla-clientes"
          templateSheetName="Clientes"
          fields={clientImportFields}
          duplicateKeyHint="Los duplicados se detectan dentro de tu cuenta por Correo electrónico o RUT/Tax ID. Las filas sin correo ni RUT siempre crean un cliente nuevo."
          buildRowPayload={(values, rowNumber) => {
            const fullName = (values.full_name ?? '').trim();
            if (!fullName) {
              return { error: { field: 'full_name', message: 'El nombre completo es obligatorio.' } };
            }

            const email = (values.email ?? '').trim() || null;
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
              return { error: { field: 'email', message: `Correo inválido: ${email}` } };
            }

            const rawActive = (values.is_active ?? '').trim().toLowerCase();
            let isActive: boolean | undefined;
            if (rawActive) {
              if (['si', 'sí', 'true', '1', 'activo', 'yes'].includes(rawActive)) {
                isActive = true;
              } else if (['no', 'false', '0', 'inactivo'].includes(rawActive)) {
                isActive = false;
              } else {
                return {
                  error: { field: 'is_active', message: 'Estado Activo debe ser Sí o No.' },
                };
              }
            }

            const rawTags = (values.tags ?? '').trim();
            const tags = rawTags
              ? rawTags
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined;

            const cfObj: Record<string, unknown> = {};
            for (const cf of customFields) {
              const rawVal = (values[`cf:${cf.key}`] ?? '').trim();
              if (!rawVal) continue;
              cfObj[cf.key] = rawVal;
            }

            return {
              payload: {
                row_number: rowNumber,
                full_name: fullName,
                email,
                tax_id: (values.tax_id ?? '').trim() || null,
                phone: (values.phone ?? '').trim() || null,
                address: (values.address ?? '').trim() || null,
                notes: (values.notes ?? '').trim() || null,
                is_active: isActive,
                tags,
                custom_fields: Object.keys(cfObj).length > 0 ? cfObj : undefined,
              },
            };
          }}
          submitChunk={(chunk, duplicateMode) =>
            bffClient.bulkImportClients({ duplicate_mode: duplicateMode, items: chunk })
          }
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCompleted={() => {
            void loadClients(searchTerm, selectedTag, 1);
          }}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  }, [openDrawer, closeDrawer, clientImportFields, customFields, loadClients, searchTerm, selectedTag]);

  const handleExportClients = useCallback(
    async (format: 'xlsx' | 'csv') => {
      if (exporting) return;
      setExporting(true);
      try {
        const res = await bffClient.exportClients({
          search: searchTerm,
          tag: selectedTag,
        });
        const headers = [
          'Nombre completo',
          'Correo electrónico',
          'RUT / Tax ID',
          'Teléfono',
          'Dirección',
          'Etiquetas',
          'Notas',
          'Estado',
          ...customFields.map((cf) => cf.label),
        ];
        const rows = res.data.map((client) => [
          client.full_name,
          client.email ?? '',
          client.tax_id ?? '',
          client.phone ?? '',
          client.address ?? '',
          (client.tags ?? []).join(', '),
          client.notes ?? '',
          client.is_active ? 'Activo' : 'Inactivo',
          ...customFields.map((cf) => {
            const val = client.metadata?.[cf.key];
            if (!isPresentMetadataValue(val)) return '';
            return formatCustomFieldDisplayValue(val, cf);
          }),
        ]);
        const dateStamp = new Date().toISOString().slice(0, 10);
        await downloadSpreadsheet({
          fileName: `clientes-${dateStamp}`,
          format,
          sheetName: 'Clientes',
          headers,
          rows,
        });

        if (res.truncated) {
          toast.warning(
            `Se exportaron los primeros ${res.data.length.toLocaleString('es-CL')} clientes de ${res.total_available.toLocaleString('es-CL')}. Aplica filtros para exportar el resto.`,
            {
              title: `Exportación limitada a ${res.max_rows.toLocaleString('es-CL')} registros`,
            },
          );
        } else {
          toast.success(
            `Se descargaron ${res.data.length.toLocaleString('es-CL')} clientes en formato .${format}.`,
            { title: 'Exportación completada' },
          );
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo completar la exportación.',
          { title: 'Error al exportar clientes' },
        );
      } finally {
        setExporting(false);
      }
    },
    [exporting, searchTerm, selectedTag, customFields, toast],
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Clientes</h1>
          <p className="page-subtitle">
            {canViewActivity
              ? 'Administra tu cartera de clientes, datos de contacto e historial de actividad.'
              : 'Administra tu cartera de clientes y sus datos de contacto.'}
          </p>
        </div>
        {(isAdmin || canWrite || canExport) && (
          <div className="page-actions row-wrap">
            {canExport && (
              <ExportMenuButton onExport={handleExportClients} isLoading={exporting} />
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
            {isAdmin && (
              <Button
                variant="secondary"
                icon={<SlidersHorizontal size={15} />}
                onClick={openCustomizeDrawer}
              >
                Personalizar ficha
              </Button>
            )}
            {canWrite && (
              <Button
                variant="primary"
                icon={<Plus size={15} />}
                onClick={() => openClientDrawer(null)}
              >
                Nuevo cliente
              </Button>
            )}
          </div>
        )}
      </div>

      {clientTags.length > 0 && (
        <div className="client-tag-filter-bar" role="group" aria-label="Filtrar por etiqueta">
          <span className="text-xs font-semibold text-muted">Etiqueta:</span>
          <div className="filter-pills">
            <button
              type="button"
              className={`pill-btn ${selectedTag === '' ? 'active' : ''}`}
              onClick={() => {
                setSelectedTag('');
                setPage(1);
              }}
            >
              Todas
            </button>
            {clientTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className={`pill-btn ${selectedTag === tag.name ? 'active' : ''}`}
                onClick={() => {
                  setSelectedTag(tag.name);
                  setPage(1);
                }}
              >
                {tag.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      <DataTable<Client>
        columns={columns}
        data={clients}
        rowKey={(c) => c.id}
        isLoading={loading}
        searchValue={searchTerm}
        onSearchChange={(val) => {
          setSearchTerm(val);
          setPage(1);
        }}
        searchPlaceholder="Buscar por nombre, correo o RUT..."
        page={pagination?.page ?? page}
        totalPages={pagination?.total_pages ?? 1}
        total={pagination?.total_items}
        onPageChange={setPage}
        emptyTitle="No se encontraron clientes"
        emptyDescription={
          selectedTag
            ? `No hay clientes con la etiqueta "${selectedTag}".`
            : canWrite
              ? 'Prueba con otro término de búsqueda o agrega tu primer cliente.'
              : 'No hay clientes registrados que coincidan con tu búsqueda.'
        }
        emptyIcon={<Users size={22} />}
        emptyAction={
          selectedTag ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSelectedTag('');
                setPage(1);
              }}
            >
              Limpiar filtro
            </Button>
          ) : canWrite ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => openClientDrawer(null)}
            >
              Nuevo cliente
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
