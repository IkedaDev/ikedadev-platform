import { ArrowDown, ArrowUp, Lock, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { bffClient } from '../../api/bffClient';
import type { SectionFieldDefinition, SectionFieldType, SiteSection } from '../../types/api';
import { Button, Input, Select, Textarea, useToast } from '../../ui';
import {
  FIELD_TYPE_OPTIONS,
  SECTION_TEMPLATES,
  SUBFIELD_TYPE_OPTIONS,
  slugifyFieldKey,
  slugifySectionKey,
} from './sectionTemplates';

export interface SectionSchemaDrawerProps {
  section?: SiteSection | null;
  isPlatformAdmin: boolean;
  onSaved: (section: SiteSection) => void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface EditableField extends SectionFieldDefinition {
  _uid: string;
  _keyTouched?: boolean;
  _subfields?: Array<SectionFieldDefinition & { _uid: string; _keyTouched?: boolean }>;
}

let uidCounter = 0;
function nextUid(): string {
  uidCounter += 1;
  return `fld_${uidCounter}_${Date.now()}`;
}

function toEditableFields(schema: SectionFieldDefinition[]): EditableField[] {
  return schema.map((f) => ({
    ...f,
    _uid: nextUid(),
    _keyTouched: true,
    _subfields:
      f.type === 'repeater'
        ? (f.fields ?? []).map((sf) => ({ ...sf, _uid: nextUid(), _keyTouched: true }))
        : undefined,
  }));
}

function createEmptyField(): EditableField {
  return {
    _uid: nextUid(),
    _keyTouched: false,
    key: '',
    label: '',
    type: 'text',
    required: false,
    placeholder: '',
    help_text: '',
  };
}

function createEmptySubfield(): SectionFieldDefinition & { _uid: string; _keyTouched?: boolean } {
  return {
    _uid: nextUid(),
    _keyTouched: false,
    key: '',
    label: '',
    type: 'text',
    required: false,
    placeholder: '',
    help_text: '',
  };
}

export function SectionSchemaDrawer({
  section,
  isPlatformAdmin,
  onSaved,
  onClose,
  onDirtyChange,
}: SectionSchemaDrawerProps) {
  const { toast } = useToast();
  const isEditing = Boolean(section);
  const structureLockedForUser = Boolean(section?.is_structure_locked) && !isPlatformAdmin;

  const [templateId, setTemplateId] = useState('blank');
  const [title, setTitle] = useState(section?.title ?? '');
  const [sectionKey, setSectionKey] = useState(section?.section_key ?? '');
  const [keyTouched, setKeyTouched] = useState(Boolean(section));
  const [description, setDescription] = useState(section?.description ?? '');
  const [displayOrder, setDisplayOrder] = useState(String(section?.display_order ?? 0));
  const [isStructureLocked, setIsStructureLocked] = useState(
    Boolean(section?.is_structure_locked),
  );
  const [fields, setFields] = useState<EditableField[]>(() =>
    section ? toEditableFields(section.fields_schema) : [],
  );
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const markDirty = () => {
    if (!dirty) setDirty(true);
  };

  const applyTemplate = (nextTemplateId: string) => {
    setTemplateId(nextTemplateId);
    const tpl = SECTION_TEMPLATES.find((t) => t.id === nextTemplateId);
    if (!tpl) return;
    if (!isEditing) {
      if (tpl.defaultTitle) setTitle(tpl.defaultTitle);
      if (tpl.defaultKey) {
        setSectionKey(tpl.defaultKey);
        setKeyTouched(true);
      }
    }
    setFields(toEditableFields(tpl.fields));
    markDirty();
  };

  const handleTitleChange = (val: string) => {
    setTitle(val);
    if (!keyTouched && !structureLockedForUser) {
      setSectionKey(slugifySectionKey(val));
    }
    markDirty();
  };

  const addField = () => {
    if (fields.length >= 50) {
      toast.error('Una sección puede tener como máximo 50 campos.');
      return;
    }
    setFields((prev) => [...prev, createEmptyField()]);
    markDirty();
  };

  const removeField = (uid: string) => {
    setFields((prev) => prev.filter((f) => f._uid !== uid));
    markDirty();
  };

  const moveField = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= fields.length) return;
    setFields((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
    markDirty();
  };

  const updateField = (uid: string, patch: Partial<EditableField>) => {
    setFields((prev) =>
      prev.map((f) => {
        if (f._uid !== uid) return f;
        const merged: EditableField = { ...f, ...patch };
        if (patch.type === 'repeater' && (!merged._subfields || merged._subfields.length === 0)) {
          merged._subfields = [createEmptySubfield()];
        }
        if (patch.type && patch.type !== 'repeater') {
          merged._subfields = undefined;
        }
        return merged;
      }),
    );
    markDirty();
  };

  const addSubfield = (parentUid: string) => {
    setFields((prev) =>
      prev.map((f) => {
        if (f._uid !== parentUid) return f;
        const subs = f._subfields ?? [];
        if (subs.length >= 20) {
          toast.error('Una lista repetible puede tener como máximo 20 subcampos.');
          return f;
        }
        return { ...f, _subfields: [...subs, createEmptySubfield()] };
      }),
    );
    markDirty();
  };

  const updateSubfield = (
    parentUid: string,
    subUid: string,
    patch: Partial<SectionFieldDefinition & { _keyTouched?: boolean }>,
  ) => {
    setFields((prev) =>
      prev.map((f) => {
        if (f._uid !== parentUid) return f;
        return {
          ...f,
          _subfields: (f._subfields ?? []).map((sf) =>
            sf._uid === subUid ? { ...sf, ...patch } : sf,
          ),
        };
      }),
    );
    markDirty();
  };

  const removeSubfield = (parentUid: string, subUid: string) => {
    setFields((prev) =>
      prev.map((f) => {
        if (f._uid !== parentUid) return f;
        return {
          ...f,
          _subfields: (f._subfields ?? []).filter((sf) => sf._uid !== subUid),
        };
      }),
    );
    markDirty();
  };

  const buildPayloadSchema = (): SectionFieldDefinition[] | null => {
    const seen = new Set<string>();
    const result: SectionFieldDefinition[] = [];

    for (let i = 0; i < fields.length; i += 1) {
      const f = fields[i];
      const label = f.label.trim();
      const key = slugifyFieldKey(f.key || label);
      if (!label || !key) {
        toast.error(`El campo #${i + 1} debe tener etiqueta y clave válidas.`);
        return null;
      }
      if (seen.has(key)) {
        toast.error(`La clave de campo "${key}" está duplicada.`);
        return null;
      }
      seen.add(key);

      let subfields: SectionFieldDefinition[] | undefined;
      if (f.type === 'repeater') {
        const subs = f._subfields ?? [];
        if (subs.length === 0) {
          toast.error(`La lista "${label}" debe tener al menos un subcampo.`);
          return null;
        }
        const seenSub = new Set<string>();
        subfields = [];
        for (let j = 0; j < subs.length; j += 1) {
          const sf = subs[j];
          const sLabel = sf.label.trim();
          const sKey = slugifyFieldKey(sf.key || sLabel);
          if (!sLabel || !sKey) {
            toast.error(`El subcampo #${j + 1} de "${label}" debe tener etiqueta y clave.`);
            return null;
          }
          if (seenSub.has(sKey)) {
            toast.error(`La clave de subcampo "${sKey}" está duplicada en "${label}".`);
            return null;
          }
          seenSub.add(sKey);
          subfields.push({
            key: sKey,
            label: sLabel,
            type: sf.type,
            required: Boolean(sf.required),
            placeholder: sf.placeholder?.trim() || null,
            help_text: sf.help_text?.trim() || null,
          });
        }
      }

      result.push({
        key,
        label,
        type: f.type,
        required: Boolean(f.required),
        placeholder: f.placeholder?.trim() || null,
        help_text: f.help_text?.trim() || null,
        ...(subfields ? { fields: subfields } : {}),
      });
    }

    return result;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const cleanTitle = title.trim();
    const cleanKey = slugifySectionKey(sectionKey);
    if (!cleanTitle) {
      toast.error('Ingresa un título para la sección.');
      return;
    }
    if (!cleanKey) {
      toast.error('Ingresa una clave de sección válida (letras y guiones).');
      return;
    }

    const parsedOrder = Number.parseInt(displayOrder, 10);
    const safeOrder = Number.isNaN(parsedOrder) ? 0 : parsedOrder;

    let schemaPayload: SectionFieldDefinition[] | undefined;
    if (!structureLockedForUser) {
      const built = buildPayloadSchema();
      if (!built) return;
      schemaPayload = built;
    }

    setSaving(true);
    try {
      let saved: SiteSection;
      if (section) {
        saved = await bffClient.updateSiteSection(section.id, {
          title: cleanTitle,
          description: description.trim() || null,
          display_order: safeOrder,
          ...(!structureLockedForUser
            ? {
                section_key: cleanKey,
                fields_schema: schemaPayload,
              }
            : {}),
          ...(isPlatformAdmin ? { is_structure_locked: isStructureLocked } : {}),
        });
        toast.success('Configuración de sección actualizada');
      } else {
        saved = await bffClient.createSiteSection({
          section_key: cleanKey,
          title: cleanTitle,
          description: description.trim() || null,
          display_order: safeOrder,
          fields_schema: schemaPayload ?? [],
          ...(isPlatformAdmin ? { is_structure_locked: isStructureLocked } : {}),
        });
        toast.success('Sección creada en borrador');
      }
      setDirty(false);
      onDirtyChange?.(false);
      onSaved(saved);
      onClose();
    } catch {
      // handled globally by bffClient
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-lg" onSubmit={handleSubmit}>
      {!isEditing && (
        <div className="section-template-box">
          <Select
            label="Plantilla inicial (opcional)"
            value={templateId}
            onChange={(e) => applyTemplate(e.target.value)}
          >
            {SECTION_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} — {t.description}
              </option>
            ))}
          </Select>
        </div>
      )}

      {structureLockedForUser && (
        <div className="section-lock-banner" role="status">
          <Lock size={16} />
          <span>
            La estructura de esta sección está protegida por el administrador de plataforma para
            preservar el contrato del sitio web. Puedes editar el título, descripción, orden y
            contenido, pero no sus campos ni su clave.
          </span>
        </div>
      )}

      <div className="form-grid-2">
        <Input
          label="Título de la sección"
          required
          value={title}
          onChange={(e) => handleTitleChange(e.target.value)}
          placeholder="Ej: Portada principal"
        />
        <Input
          label="Clave para Astro (section_key)"
          required
          value={sectionKey}
          disabled={structureLockedForUser}
          onChange={(e) => {
            setKeyTouched(true);
            setSectionKey(e.target.value);
            markDirty();
          }}
          placeholder="ej: hero, nosotros, contacto"
          hint="Identificador kebab-case único por negocio."
        />
      </div>

      <div className="form-grid-2">
        <Textarea
          label="Descripción interna (opcional)"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            markDirty();
          }}
          placeholder="Ayuda al equipo a identificar dónde aparece esta sección en la web."
        />
        <Input
          label="Orden de visualización"
          type="number"
          value={displayOrder}
          onChange={(e) => {
            setDisplayOrder(e.target.value);
            markDirty();
          }}
          hint="Menor número aparece primero en GET /v1/sections."
        />
      </div>

      {isPlatformAdmin && (
        <label className="checkbox-row section-lock-toggle">
          <input
            type="checkbox"
            checked={isStructureLocked}
            onChange={(e) => {
              setIsStructureLocked(e.target.checked);
              markDirty();
            }}
          />
          <span>
            <strong>Bloquear estructura para el cliente</strong> (impide que el administrador del
            negocio altere campos, cambie la clave o elimine esta sección)
          </span>
        </label>
      )}

      <div className="stack-md">
        <div className="row-between row-wrap gap-sm">
          <div>
            <h4 className="section-sub-heading">Campos de la sección ({fields.length}/50)</h4>
            <p className="text-muted text-sm">
              Define qué datos podrá editar tu equipo en el formulario dinámico.
            </p>
          </div>
          {!structureLockedForUser && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Plus size={15} />}
              onClick={addField}
            >
              Agregar campo
            </Button>
          )}
        </div>

        {fields.length === 0 ? (
          <div className="section-empty-fields">
            Esta sección aún no tiene campos definidos. Usa "Agregar campo" o elige una plantilla
            inicial.
          </div>
        ) : (
          <div className="stack-sm">
            {fields.map((field, index) => (
              <div key={field._uid} className="schema-field-card">
                <div className="row-between row-wrap gap-xs">
                  <span className="schema-field-index">Campo #{index + 1}</span>
                  {!structureLockedForUser && (
                    <div className="row-xs">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<ArrowUp size={14} />}
                        disabled={index === 0}
                        onClick={() => moveField(index, -1)}
                        aria-label="Subir campo"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<ArrowDown size={14} />}
                        disabled={index === fields.length - 1}
                        onClick={() => moveField(index, 1)}
                        aria-label="Bajar campo"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 size={14} />}
                        onClick={() => removeField(field._uid)}
                        aria-label="Eliminar campo"
                      />
                    </div>
                  )}
                </div>

                <div className="form-grid-2">
                  <Input
                    label="Etiqueta visible"
                    required
                    disabled={structureLockedForUser}
                    value={field.label}
                    onChange={(e) => {
                      const nextLabel = e.target.value;
                      updateField(field._uid, {
                        label: nextLabel,
                        ...(!field._keyTouched ? { key: slugifyFieldKey(nextLabel) } : {}),
                      });
                    }}
                    placeholder="Ej: Titular principal"
                  />
                  <Input
                    label="Clave (key)"
                    required
                    disabled={structureLockedForUser}
                    value={field.key}
                    onChange={(e) =>
                      updateField(field._uid, {
                        key: e.target.value,
                        _keyTouched: true,
                      })
                    }
                    placeholder="ej: headline"
                  />
                </div>

                <div className="form-grid-2">
                  <Select
                    label="Tipo de campo"
                    disabled={structureLockedForUser}
                    value={field.type}
                    onChange={(e) =>
                      updateField(field._uid, {
                        type: e.target.value as SectionFieldType,
                      })
                    }
                  >
                    {FIELD_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    label="Texto de ayuda / placeholder"
                    disabled={structureLockedForUser}
                    value={field.placeholder ?? ''}
                    onChange={(e) => updateField(field._uid, { placeholder: e.target.value })}
                    placeholder="Opcional"
                  />
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    disabled={structureLockedForUser}
                    checked={Boolean(field.required)}
                    onChange={(e) => updateField(field._uid, { required: e.target.checked })}
                  />
                  <span>Campo obligatorio al publicar</span>
                </label>

                {field.type === 'repeater' && (
                  <div className="schema-subfields-box">
                    <div className="row-between row-wrap gap-xs">
                      <span className="text-sm font-medium">
                        Subcampos de cada ítem ({field._subfields?.length ?? 0}/20)
                      </span>
                      {!structureLockedForUser && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          icon={<Plus size={14} />}
                          onClick={() => addSubfield(field._uid)}
                        >
                          Agregar subcampo
                        </Button>
                      )}
                    </div>

                    <div className="stack-xs">
                      {(field._subfields ?? []).map((sf, sIdx) => (
                        <div key={sf._uid} className="schema-subfield-row">
                          <div className="form-grid-2">
                            <Input
                              label={`Subcampo #${sIdx + 1} (etiqueta)`}
                              required
                              disabled={structureLockedForUser}
                              value={sf.label}
                              onChange={(e) => {
                                const nextLabel = e.target.value;
                                updateSubfield(field._uid, sf._uid, {
                                  label: nextLabel,
                                  ...(!sf._keyTouched
                                    ? { key: slugifyFieldKey(nextLabel) }
                                    : {}),
                                });
                              }}
                              placeholder="Ej: Pregunta"
                            />
                            <Input
                              label="Clave"
                              required
                              disabled={structureLockedForUser}
                              value={sf.key}
                              onChange={(e) =>
                                updateSubfield(field._uid, sf._uid, {
                                  key: e.target.value,
                                  _keyTouched: true,
                                })
                              }
                              placeholder="ej: question"
                            />
                          </div>
                          <div className="row-between row-wrap gap-sm">
                            <div className="flex-1 min-w-0">
                              <Select
                                label="Tipo"
                                disabled={structureLockedForUser}
                                value={sf.type}
                                onChange={(e) =>
                                  updateSubfield(field._uid, sf._uid, {
                                    type: e.target.value as SectionFieldType,
                                  })
                                }
                              >
                                {SUBFIELD_TYPE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </Select>
                            </div>
                            <label className="checkbox-row">
                              <input
                                type="checkbox"
                                disabled={structureLockedForUser}
                                checked={Boolean(sf.required)}
                                onChange={(e) =>
                                  updateSubfield(field._uid, sf._uid, {
                                    required: e.target.checked,
                                  })
                                }
                              />
                              <span>Obligatorio</span>
                            </label>
                            {!structureLockedForUser && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                icon={<Trash2 size={14} />}
                                onClick={() => removeSubfield(field._uid, sf._uid)}
                                aria-label="Eliminar subcampo"
                              />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          {isEditing ? 'Guardar configuración' : 'Crear sección'}
        </Button>
      </div>
    </form>
  );
}
