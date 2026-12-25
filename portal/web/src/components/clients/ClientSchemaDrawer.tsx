import { Pencil, Plus, SlidersHorizontal, Tag, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { ClientCustomField, ClientTag, CustomFieldType, TagTone } from '../../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  StatusBadge,
  Tabs,
  Textarea,
  useModal,
  useToast,
} from '../../ui';
import {
  CUSTOM_FIELD_TYPE_LABELS,
  CUSTOM_FIELD_TYPE_OPTIONS,
  TAG_TONE_OPTIONS,
} from './clientHelpers';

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

export interface CustomizeClientSchemaDrawerProps {
  initialFields: ClientCustomField[];
  initialTags: ClientTag[];
  onFieldsUpdated: (next: ClientCustomField[]) => void;
  onTagsUpdated: (next: ClientTag[], renamed?: boolean) => void;
}

export function CustomizeClientSchemaDrawer({
  initialFields,
  initialTags,
  onFieldsUpdated,
  onTagsUpdated,
}: CustomizeClientSchemaDrawerProps) {
  const [tab, setTab] = useState<'fields' | 'tags'>('fields');

  return (
    <div className="stack-md">
      <Tabs<'fields' | 'tags'>
        variant="segmented"
        ariaLabel="Personalización de ficha de clientes"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'fields', label: 'Campos personalizados' },
          { id: 'tags', label: 'Etiquetas' },
        ]}
      />

      {tab === 'fields' ? (
        <CustomFieldsTab initialFields={initialFields} onUpdated={onFieldsUpdated} />
      ) : (
        <ClientTagsTab initialTags={initialTags} onUpdated={onTagsUpdated} />
      )}
    </div>
  );
}
