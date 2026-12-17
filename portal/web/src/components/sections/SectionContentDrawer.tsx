import { ArrowDown, ArrowUp, Image as ImageIcon, Plus, Send, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { SectionFieldDefinition, SiteSection } from '../../types/api';
import { Button, Checkbox, Input, StatusBadge, Textarea, useToast } from '../../ui';
import { filterDroppedFiles, uploadPreparedMediaFile } from '../../utils/mediaUpload';
import { sanitizeImageUrl } from '../../utils/url';
import { RichTextEditor } from '../content/RichTextEditor';
import { MediaDropzone } from '../shared/MediaDropzone';
import { useMediaPicker } from '../shared/MediaPickerModal';

export interface SectionContentDrawerProps {
  section: SiteSection;
  canWrite: boolean;
  canPublish: boolean;
  canUploadMedia?: boolean;
  onSaved: (section: SiteSection) => void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface RichTextValue {
  json: Record<string, unknown>;
  html: string;
}

function asRichText(val: unknown): RichTextValue {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    return {
      json:
        obj.json && typeof obj.json === 'object' && !Array.isArray(obj.json)
          ? (obj.json as Record<string, unknown>)
          : {},
      html: typeof obj.html === 'string' ? obj.html : '',
    };
  }
  if (typeof val === 'string') {
    return { json: {}, html: val };
  }
  return { json: {}, html: '' };
}

function defaultScalarValue(field: SectionFieldDefinition): unknown {
  switch (field.type) {
    case 'boolean':
      return false;
    case 'number':
      return '';
    case 'richtext':
      return { json: {}, html: '' };
    case 'repeater':
      return [];
    default:
      return '';
  }
}

export function SectionContentDrawer({
  section,
  canWrite,
  canPublish,
  canUploadMedia = false,
  onSaved,
  onClose,
  onDirtyChange,
}: SectionContentDrawerProps) {
  const { toast } = useToast();
  const { openMediaPicker } = useMediaPicker();

  const readOnly = !canWrite || (!canPublish && section.status === 'PUBLISHED');

  const [values, setValues] = useState<Record<string, unknown>>(() => ({
    ...(section.content ?? {}),
  }));
  const [savingMode, setSavingMode] = useState<'draft' | 'publish' | null>(null);
  const [dirty, setDirty] = useState(false);
  const [uploadingFieldKey, setUploadingFieldKey] = useState<string | null>(null);
  const canDropImages = !readOnly && canUploadMedia;

  const handleFieldImageDrop = async (
    fieldId: string,
    files: File[],
    onChange: (next: unknown) => void,
  ) => {
    if (!canDropImages || uploadingFieldKey !== null) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canDropImages,
      isUploading: uploadingFieldKey !== null,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('Este campo acepta 1 sola imagen; se subirá la primera imagen válida.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'Archivo no válido.');
      return;
    }

    setUploadingFieldKey(fieldId);
    try {
      const { asset } = await uploadPreparedMediaFile(filtered.accepted[0], 'content');
      onChange(asset.public_url);
      toast.success('Imagen subida correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la imagen.');
      }
    } finally {
      setUploadingFieldKey(null);
    }
  };

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const setFieldValue = (key: string, nextValue: unknown) => {
    setValues((prev) => ({ ...prev, [key]: nextValue }));
    if (!dirty) setDirty(true);
  };

  const getRepeaterItems = (key: string): Array<Record<string, unknown>> => {
    const raw = values[key];
    return Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  };

  const addRepeaterItem = (field: SectionFieldDefinition) => {
    const current = getRepeaterItems(field.key);
    if (current.length >= 100) {
      toast.error('Esta lista alcanzó el límite máximo de 100 ítems.');
      return;
    }
    const emptyItem: Record<string, unknown> = {};
    for (const sf of field.fields ?? []) {
      emptyItem[sf.key] = defaultScalarValue(sf);
    }
    setFieldValue(field.key, [...current, emptyItem]);
  };

  const updateRepeaterItemField = (
    parentKey: string,
    index: number,
    subKey: string,
    val: unknown,
  ) => {
    setValues((prev) => {
      const current = Array.isArray(prev[parentKey])
        ? [...(prev[parentKey] as Array<Record<string, unknown>>)]
        : [];
      current[index] = { ...(current[index] ?? {}), [subKey]: val };
      return { ...prev, [parentKey]: current };
    });
    if (!dirty) setDirty(true);
  };

  const moveRepeaterItem = (parentKey: string, index: number, direction: -1 | 1) => {
    const items = [...getRepeaterItems(parentKey)];
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const [moved] = items.splice(index, 1);
    items.splice(target, 0, moved);
    setFieldValue(parentKey, items);
  };

  const removeRepeaterItem = (parentKey: string, index: number) => {
    const items = getRepeaterItems(parentKey).filter((_, i) => i !== index);
    setFieldValue(parentKey, items);
  };

  const buildSanitizedPayload = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const field of section.fields_schema) {
      const raw = values[field.key];
      if (field.type === 'repeater') {
        const items = getRepeaterItems(field.key).map((item) => {
          const cleanItem: Record<string, unknown> = {};
          for (const sf of field.fields ?? []) {
            const subRaw = item[sf.key];
            if (sf.type === 'number') {
              if (subRaw !== '' && subRaw !== null && subRaw !== undefined) {
                const parsed = Number(subRaw);
                if (!Number.isNaN(parsed)) cleanItem[sf.key] = parsed;
              }
            } else if (sf.type === 'boolean') {
              cleanItem[sf.key] = Boolean(subRaw);
            } else if (sf.type === 'richtext') {
              cleanItem[sf.key] = asRichText(subRaw);
            } else if (subRaw !== undefined && subRaw !== null) {
              cleanItem[sf.key] = String(subRaw);
            }
          }
          return cleanItem;
        });
        out[field.key] = items;
      } else if (field.type === 'number') {
        if (raw !== '' && raw !== null && raw !== undefined) {
          const parsed = Number(raw);
          if (!Number.isNaN(parsed)) out[field.key] = parsed;
        }
      } else if (field.type === 'boolean') {
        out[field.key] = Boolean(raw);
      } else if (field.type === 'richtext') {
        out[field.key] = asRichText(raw);
      } else if (raw !== undefined && raw !== null) {
        out[field.key] = String(raw);
      }
    }
    return out;
  };

  const handleSave = async (publishAfter: boolean) => {
    if (savingMode || readOnly) return;
    setSavingMode(publishAfter ? 'publish' : 'draft');
    try {
      const payload = buildSanitizedPayload();
      let updated = await bffClient.updateSiteSection(section.id, { content: payload });

      if (publishAfter && canPublish && updated.status !== 'PUBLISHED') {
        updated = await bffClient.updateSiteSectionStatus(section.id, 'PUBLISHED');
        toast.success(
          'Sección guardada y publicada. Si tienes un Deploy Hook configurado, tu sitio web se actualizará automáticamente.',
        );
      } else if (publishAfter && updated.status === 'PUBLISHED') {
        toast.success(
          'Cambios publicados. Si tienes un Deploy Hook configurado, tu sitio web se sincronizará automáticamente.',
        );
      } else {
        toast.success('Contenido guardado correctamente');
      }

      setDirty(false);
      onDirtyChange?.(false);
      onSaved(updated);
      onClose();
    } catch {
      // handled globally
    } finally {
      setSavingMode(null);
    }
  };

  const renderScalarInput = (
    field: SectionFieldDefinition,
    currentVal: unknown,
    onChange: (next: unknown) => void,
    editorKey: string,
  ) => {
    const labelText = field.required ? `${field.label} *` : field.label;

    switch (field.type) {
      case 'text':
        return (
          <Input
            label={labelText}
            disabled={readOnly}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? undefined}
            hint={field.help_text ?? undefined}
          />
        );
      case 'textarea':
        return (
          <Textarea
            label={labelText}
            disabled={readOnly}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? undefined}
            hint={field.help_text ?? undefined}
          />
        );
      case 'email':
        return (
          <Input
            label={labelText}
            type="email"
            disabled={readOnly}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? 'nombre@negocio.com'}
            hint={field.help_text ?? undefined}
          />
        );
      case 'phone':
        return (
          <Input
            label={labelText}
            type="tel"
            disabled={readOnly}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? '+56 9 1234 5678'}
            hint={field.help_text ?? undefined}
          />
        );
      case 'url':
        return (
          <Input
            label={labelText}
            type="url"
            disabled={readOnly}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? 'https://...'}
            hint={field.help_text ?? 'Debe comenzar con https://'}
          />
        );
      case 'number':
        return (
          <Input
            label={labelText}
            type="number"
            disabled={readOnly}
            value={
              currentVal === undefined || currentVal === null ? '' : String(currentVal)
            }
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder ?? undefined}
            hint={field.help_text ?? undefined}
          />
        );
      case 'boolean':
        return (
          <Checkbox
            disabled={readOnly}
            checked={Boolean(currentVal)}
            onChange={(e) => onChange(e.target.checked)}
            label={labelText}
          />
        );
      case 'image': {
        const strVal = typeof currentVal === 'string' ? currentVal : '';
        const safePreview = sanitizeImageUrl(strVal);
        const dropKey = `${editorKey}-${field.key}`;
        return (
          <MediaDropzone
            variant="overlay"
            multiple={false}
            disabled={!canDropImages}
            isUploading={uploadingFieldKey === dropKey}
            uploadingLabel="Optimizando y subiendo imagen..."
            overlayLabel={`Suelta aquí la imagen para ${field.label}`}
            onFilesSelected={(files) => {
              void handleFieldImageDrop(dropKey, files, onChange);
            }}
          >
            <div className="stack-xs">
              <div className="input-action-row">
                <Input
                  label={labelText}
                  type="url"
                  disabled={readOnly}
                  value={strVal}
                  onChange={(e) => onChange(e.target.value)}
                  placeholder={field.placeholder ?? 'https://media.ejemplo.com/imagen.webp'}
                  hint={
                    field.help_text ??
                    (canDropImages
                      ? 'Arrastra una imagen aquí, elige de la galería o pega una URL.'
                      : undefined)
                  }
                />
                {!readOnly && (
                  <Button
                    type="button"
                    size="md"
                    variant="secondary"
                    className="input-action-btn"
                    icon={<ImageIcon size={15} />}
                    disabled={uploadingFieldKey === dropKey}
                    onClick={() =>
                      openMediaPicker({
                        context: 'content',
                        title: `Elegir imagen: ${field.label}`,
                        allowUpload: canUploadMedia,
                        onSelect: (url) => onChange(url),
                      })
                    }
                  >
                    Galería
                  </Button>
                )}
              </div>
              {safePreview && (
                <div className="section-image-preview">
                  <img
                    src={safePreview}
                    alt={field.label}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                  />
                </div>
              )}
            </div>
          </MediaDropzone>
        );
      }
      case 'richtext': {
        const rt = asRichText(currentVal);
        return (
          <div className="field">
            <span className="field-label">{labelText}</span>
            <RichTextEditor
              key={editorKey}
              initialContentJson={rt.json}
              initialContentHtml={rt.html}
              disabled={readOnly}
              allowImageUpload={canDropImages}
              onChange={(next) => onChange(next)}
            />
            {field.help_text && <span className="field-hint">{field.help_text}</span>}
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="stack-lg">
      <div className="row-between row-wrap gap-sm">
        <div className="row-xs row-wrap">
          <code className="section-key-chip">{section.section_key}</code>
          <StatusBadge
            label={section.status === 'PUBLISHED' ? 'Publicada' : 'Borrador'}
            tone={section.status === 'PUBLISHED' ? 'emerald' : 'amber'}
          />
        </div>
        {readOnly && (
          <span className="text-muted text-sm">
            Solo lectura: solo un administrador puede editar una sección publicada.
          </span>
        )}
      </div>

      {section.fields_schema.length === 0 ? (
        <div className="section-empty-fields">
          Esta sección no tiene campos configurados todavía. Configura su estructura primero para
          editar contenido.
        </div>
      ) : (
        <div className="stack-md">
          {section.fields_schema.map((field) => {
            if (field.type === 'repeater') {
              const items = getRepeaterItems(field.key);
              return (
                <div key={field.key} className="repeater-block">
                  <div className="row-between row-wrap gap-sm">
                    <div>
                      <h4 className="section-sub-heading">
                        {field.label} {field.required ? '*' : ''} ({items.length})
                      </h4>
                      {field.help_text && (
                        <p className="text-muted text-sm">{field.help_text}</p>
                      )}
                    </div>
                    {!readOnly && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Plus size={14} />}
                        onClick={() => addRepeaterItem(field)}
                      >
                        Agregar ítem
                      </Button>
                    )}
                  </div>

                  {items.length === 0 ? (
                    <div className="section-empty-fields">
                      Sin ítems aún. Usa "Agregar ítem" para añadir elementos a esta lista.
                    </div>
                  ) : (
                    <div className="stack-sm">
                      {items.map((item, idx) => (
                        <div key={`${field.key}_${idx}`} className="repeater-item-card">
                          <div className="row-between row-wrap gap-xs">
                            <span className="schema-field-index">Ítem #{idx + 1}</span>
                            {!readOnly && (
                              <div className="row-xs">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  icon={<ArrowUp size={14} />}
                                  disabled={idx === 0}
                                  onClick={() => moveRepeaterItem(field.key, idx, -1)}
                                  aria-label="Subir ítem"
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  icon={<ArrowDown size={14} />}
                                  disabled={idx === items.length - 1}
                                  onClick={() => moveRepeaterItem(field.key, idx, 1)}
                                  aria-label="Bajar ítem"
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  icon={<Trash2 size={14} />}
                                  onClick={() => removeRepeaterItem(field.key, idx)}
                                  aria-label="Eliminar ítem"
                                />
                              </div>
                            )}
                          </div>

                          <div className="stack-sm">
                            {(field.fields ?? []).map((sf) => (
                              <div key={sf.key}>
                                {renderScalarInput(
                                  sf,
                                  item[sf.key],
                                  (val) =>
                                    updateRepeaterItemField(field.key, idx, sf.key, val),
                                  `${section.id}:${field.key}:${idx}:${sf.key}`,
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={field.key}>
                {renderScalarInput(
                  field,
                  values[field.key],
                  (val) => setFieldValue(field.key, val),
                  `${section.id}:${field.key}`,
                )}
              </div>
            );
          })}
        </div>
      )}

      {!readOnly && section.fields_schema.length > 0 && (
        <div className="row-end row-wrap gap-sm">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          {section.status === 'DRAFT' && (
            <Button
              type="button"
              variant="secondary"
              icon={<Save size={15} />}
              isLoading={savingMode === 'draft'}
              disabled={savingMode !== null}
              onClick={() => void handleSave(false)}
            >
              Guardar borrador
            </Button>
          )}
          {canPublish && (
            <Button
              type="button"
              variant="primary"
              icon={<Send size={15} />}
              isLoading={savingMode === 'publish'}
              disabled={savingMode !== null}
              onClick={() => void handleSave(true)}
            >
              {section.status === 'PUBLISHED' ? 'Guardar y sincronizar' : 'Guardar y Publicar'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
