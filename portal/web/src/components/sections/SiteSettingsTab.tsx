import {
  AlertTriangle,
  Image as ImageIcon,
  Lock,
  Palette,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  MediaContext,
  SiteSettingFieldDefinition,
  SiteSettings,
} from '../../types/api';
import { Button, EmptyState, Input, Select, Skeleton, Textarea, useToast } from '../../ui';
import { sanitizeImageUrl } from '../../utils/url';
import { useMediaPicker } from '../shared/MediaPickerModal';

export interface SiteSettingsTabProps {
  canPublish: boolean;
  canWriteMediaContext: (context: MediaContext) => boolean;
  isPlatformAdmin: boolean;
  refreshSignal?: number;
  onSaved?: () => void;
  onOpenImportBlueprint?: () => void;
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function countUnicodeChars(value: string): number {
  return Array.from(value).length;
}

function shouldShowSeoPreview(groupName: string, fields: SiteSettingFieldDefinition[]): boolean {
  if (groupName.trim().toLowerCase() === 'seo') return true;
  return fields.some(
    (f) => f.key === 'seo_default_title' || f.key === 'seo_default_description',
  );
}

function expandHexForColorInput(raw: string, fallback = '#000000'): string {
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function buildInitialDraft(settings: SiteSettings): Record<string, unknown> {
  const draft: Record<string, unknown> = {};
  for (const field of settings.settings_schema) {
    if (Object.prototype.hasOwnProperty.call(settings.values, field.key)) {
      draft[field.key] = settings.values[field.key];
    } else if (field.default !== undefined) {
      draft[field.key] = field.default;
    } else if (field.type === 'boolean') {
      draft[field.key] = false;
    } else {
      draft[field.key] = null;
    }
  }
  return draft;
}

export function SiteSettingsTab({
  canPublish,
  canWriteMediaContext,
  isPlatformAdmin,
  refreshSignal = 0,
  onSaved,
  onOpenImportBlueprint,
}: SiteSettingsTabProps) {
  const { toast } = useToast();
  const { openMediaPicker } = useMediaPicker();

  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [initialDraft, setInitialDraft] = useState<Record<string, unknown>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const readOnly = !canPublish;

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await bffClient.getSiteSettings();
      setSettings(data);
      const nextDraft = buildInitialDraft(data);
      setDraft(nextDraft);
      setInitialDraft(nextDraft);
      setFieldErrors({});
    } catch {
      // handled globally
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings, refreshSignal]);

  const groupedFields = useMemo(() => {
    if (!settings) return [];
    const map = new Map<string, SiteSettingFieldDefinition[]>();
    for (const field of settings.settings_schema) {
      const groupName = field.group?.trim() || 'General';
      const list = map.get(groupName) ?? [];
      list.push(field);
      map.set(groupName, list);
    }
    return Array.from(map.entries());
  }, [settings]);

  const changedValues = useMemo(() => {
    if (!settings) return {};
    const diff: Record<string, unknown> = {};
    for (const field of settings.settings_schema) {
      const cur = draft[field.key];
      const prev = initialDraft[field.key];
      if (JSON.stringify(cur) !== JSON.stringify(prev)) {
        diff[field.key] = cur;
      }
    }
    return diff;
  }, [settings, draft, initialDraft]);

  const hasChanges = Object.keys(changedValues).length > 0;

  const updateFieldValue = (key: string, value: unknown) => {
    if (readOnly) return;
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly || saving || !settings || !hasChanges) return;

    const errors: Record<string, string> = {};
    const payloadValues: Record<string, unknown> = {};

    for (const field of settings.settings_schema) {
      if (!Object.prototype.hasOwnProperty.call(changedValues, field.key)) continue;
      const raw = changedValues[field.key];

      if (field.type === 'color') {
        const str = typeof raw === 'string' ? raw.trim() : '';
        if (!HEX_COLOR_RE.test(str)) {
          errors[field.key] = 'Usa un color hexadecimal válido (#RRGGBB o #RGB).';
          continue;
        }
        payloadValues[field.key] = str;
      } else if (field.type === 'number') {
        const num = typeof raw === 'number' ? raw : Number(raw);
        if (raw === '' || raw === null || raw === undefined || !Number.isFinite(num)) {
          errors[field.key] = 'Ingresa un valor numérico válido.';
          continue;
        }
        if (field.min !== undefined && num < field.min) {
          errors[field.key] = `Debe ser mayor o igual a ${field.min}.`;
          continue;
        }
        if (field.max !== undefined && num > field.max) {
          errors[field.key] = `Debe ser menor o igual a ${field.max}.`;
          continue;
        }
        payloadValues[field.key] = num;
      } else if (field.type === 'boolean') {
        payloadValues[field.key] = Boolean(raw);
      } else if (field.type === 'select') {
        payloadValues[field.key] = typeof raw === 'string' ? raw : '';
      } else if (
        field.type === 'image' ||
        field.type === 'url' ||
        field.type === 'text' ||
        field.type === 'textarea'
      ) {
        if (raw === null || raw === undefined) {
          payloadValues[field.key] = null;
        } else {
          const str = String(raw);
          const isFreeText = field.type === 'text' || field.type === 'textarea';
          const normalized = isFreeText ? str : str.trim();
          if (
            isFreeText &&
            field.max_length !== undefined &&
            countUnicodeChars(normalized) > field.max_length
          ) {
            errors[field.key] = `Máximo ${field.max_length} caracteres.`;
            continue;
          }
          payloadValues[field.key] = normalized === '' ? null : normalized;
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      toast.error('Revisa los campos marcados antes de guardar.');
      return;
    }

    setSaving(true);
    try {
      const updated = await bffClient.updateSiteSettings({ values: payloadValues });
      setSettings(updated);
      const nextDraft = buildInitialDraft(updated);
      setDraft(nextDraft);
      setInitialDraft(nextDraft);
      setFieldErrors({});
      setBrokenImages({});
      toast.success('Configuración del sitio actualizada correctamente.');
      onSaved?.();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo guardar la configuración de diseño.',
        );
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="stack-md">
        {[1, 2].map((n) => (
          <div key={n} className="site-settings-group-card">
            <Skeleton variant="line-lg" />
            <Skeleton variant="line-sm" />
            <Skeleton variant="card" />
          </div>
        ))}
      </div>
    );
  }

  if (!settings || settings.settings_schema.length === 0) {
    return (
      <EmptyState
        icon={<Palette size={32} />}
        title="Sin configuración de diseño disponible"
        description={
          isPlatformAdmin
            ? 'Esta plantilla aún no tiene parámetros de diseño definidos. Puedes importar un Blueprint JSON que incluya el bloque "settings" para habilitar el formulario dinámico.'
            : 'Tu plantilla actual aún no tiene parámetros de diseño configurables. Contacta al administrador de plataforma si necesitas personalizar colores o apariencia.'
        }
        action={
          isPlatformAdmin && onOpenImportBlueprint ? (
            <Button
              variant="primary"
              icon={<Upload size={15} />}
              onClick={onOpenImportBlueprint}
            >
              Importar Blueprint JSON
            </Button>
          ) : undefined
        }
      />
    );
  }

  const renderField = (field: SiteSettingFieldDefinition) => {
    const val = draft[field.key];
    const error = fieldErrors[field.key];
    const inputId = `site-setting-${field.key}`;

    switch (field.type) {
      case 'color': {
        const strVal = typeof val === 'string' ? val : '';
        const defaultStr = typeof field.default === 'string' ? field.default : undefined;
        const swatchHex = expandHexForColorInput(strVal, expandHexForColorInput(defaultStr ?? '#1a73e8'));
        return (
          <div key={field.key} className="site-setting-field">
            <label htmlFor={inputId} className="field-label">
              {field.label}
            </label>
            <div className="site-setting-color-row">
              <input
                type="color"
                className="site-setting-color-swatch"
                value={swatchHex}
                disabled={readOnly || saving}
                aria-label={`Selector visual para ${field.label}`}
                onChange={(e) => updateFieldValue(field.key, e.target.value)}
              />
              <div className="site-setting-color-input-wrap">
                <Input
                  id={inputId}
                  value={strVal}
                  placeholder={field.placeholder ?? '#1a73e8'}
                  disabled={readOnly || saving}
                  error={error}
                  onChange={(e) => updateFieldValue(field.key, e.target.value)}
                />
              </div>
              {!readOnly && defaultStr && strVal.toLowerCase() !== defaultStr.toLowerCase() && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={<RotateCcw size={14} />}
                  disabled={saving}
                  onClick={() => updateFieldValue(field.key, defaultStr)}
                  title={`Restaurar valor por defecto (${defaultStr})`}
                >
                  Restaurar
                </Button>
              )}
            </div>
            {field.help_text && !error && <p className="field-hint">{field.help_text}</p>}
          </div>
        );
      }

      case 'select': {
        const strVal = typeof val === 'string' ? val : '';
        return (
          <div key={field.key} className="site-setting-field">
            <Select
              id={inputId}
              label={field.label}
              value={strVal}
              disabled={readOnly || saving}
              error={error}
              hint={field.help_text}
              onChange={(e) => updateFieldValue(field.key, e.target.value)}
            >
              {(field.options ?? []).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>
        );
      }

      case 'boolean': {
        const checked = Boolean(val);
        return (
          <div key={field.key} className="site-setting-field site-setting-toggle-row">
            <div className="site-setting-toggle-copy">
              <span id={`${inputId}-label`} className="field-label">
                {field.label}
              </span>
              {field.help_text && <p className="field-hint">{field.help_text}</p>}
            </div>
            <button
              id={inputId}
              type="button"
              role="switch"
              aria-checked={checked}
              aria-labelledby={`${inputId}-label`}
              disabled={readOnly || saving}
              className={`site-setting-switch ${checked ? 'is-checked' : ''}`}
              onClick={() => updateFieldValue(field.key, !checked)}
            >
              <span className="site-setting-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        );
      }

      case 'image': {
        const strVal = typeof val === 'string' ? val : '';
        const safePreview = sanitizeImageUrl(strVal);
        const showPreview = Boolean(safePreview && brokenImages[field.key] !== safePreview);
        const mediaContext: MediaContext = field.media_context ?? 'branding';
        const allowUploadForField = canWriteMediaContext(mediaContext);
        return (
          <div key={field.key} className="site-setting-field site-setting-field-full">
            <label htmlFor={inputId} className="field-label">
              {field.label}
            </label>
            <div className="site-setting-image-box">
              {showPreview && safePreview ? (
                <img
                  src={safePreview}
                  alt={field.label}
                  className="site-setting-image-preview"
                  onError={() =>
                    setBrokenImages((prev) => ({ ...prev, [field.key]: safePreview }))
                  }
                />
              ) : (
                <div className="site-setting-image-placeholder">
                  <ImageIcon size={22} aria-hidden="true" />
                  <span className="text-xs text-muted">Sin imagen seleccionada</span>
                </div>
              )}
              <div className="site-setting-image-controls">
                <Input
                  id={inputId}
                  type="url"
                  value={strVal}
                  placeholder={field.placeholder ?? 'https://...'}
                  disabled={readOnly || saving}
                  error={error}
                  onChange={(e) => updateFieldValue(field.key, e.target.value)}
                />
                {!readOnly && (
                  <div className="row-xs row-wrap">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<ImageIcon size={14} />}
                      disabled={saving}
                      onClick={() =>
                        openMediaPicker({
                          context: mediaContext,
                          title: `Elegir imagen: ${field.label}`,
                          allowUpload: allowUploadForField,
                          onSelect: (url) => updateFieldValue(field.key, url),
                        })
                      }
                    >
                      Biblioteca
                    </Button>
                    {strVal && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 size={14} />}
                        disabled={saving}
                        onClick={() => updateFieldValue(field.key, null)}
                      >
                        Quitar
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </div>
            {field.help_text && !error && <p className="field-hint">{field.help_text}</p>}
          </div>
        );
      }

      case 'number': {
        const numStr = val === null || val === undefined ? '' : String(val);
        return (
          <div key={field.key} className="site-setting-field">
            <Input
              id={inputId}
              type="number"
              label={field.label}
              value={numStr}
              min={field.min}
              max={field.max}
              placeholder={field.placeholder}
              disabled={readOnly || saving}
              error={error}
              hint={field.help_text}
              onChange={(e) => {
                const raw = e.target.value;
                updateFieldValue(field.key, raw === '' ? '' : Number(raw));
              }}
            />
          </div>
        );
      }

      case 'url': {
        const strVal = typeof val === 'string' ? val : '';
        return (
          <div key={field.key} className="site-setting-field">
            <Input
              id={inputId}
              type="url"
              label={field.label}
              value={strVal}
              placeholder={field.placeholder ?? 'https://...'}
              disabled={readOnly || saving}
              error={error}
              hint={field.help_text}
              onChange={(e) => updateFieldValue(field.key, e.target.value)}
            />
          </div>
        );
      }

      case 'textarea': {
        const strVal = typeof val === 'string' ? val : '';
        const charCount = countUnicodeChars(strVal);
        const maxLen = field.max_length;
        const counterTone =
          maxLen !== undefined
            ? charCount >= maxLen
              ? 'is-at-limit'
              : charCount >= Math.floor(maxLen * 0.85)
                ? 'is-near-limit'
                : ''
            : '';
        return (
          <div key={field.key} className="site-setting-field site-setting-field-full">
            <Textarea
              id={inputId}
              label={field.label}
              rows={3}
              value={strVal}
              maxLength={maxLen}
              placeholder={field.placeholder}
              disabled={readOnly || saving}
              error={error}
              hint={maxLen !== undefined ? undefined : field.help_text}
              onChange={(e) => updateFieldValue(field.key, e.target.value)}
            />
            {maxLen !== undefined && (
              <div className="site-setting-field-meta">
                {field.help_text && !error ? (
                  <span className="field-hint">{field.help_text}</span>
                ) : (
                  <span />
                )}
                <span className={`site-setting-char-count ${counterTone}`} aria-live="polite">
                  {charCount} / {maxLen}
                </span>
              </div>
            )}
          </div>
        );
      }

      case 'text':
      default: {
        const strVal = typeof val === 'string' ? val : '';
        const charCount = countUnicodeChars(strVal);
        const maxLen = field.max_length;
        const counterTone =
          maxLen !== undefined
            ? charCount >= maxLen
              ? 'is-at-limit'
              : charCount >= Math.floor(maxLen * 0.85)
                ? 'is-near-limit'
                : ''
            : '';
        return (
          <div key={field.key} className="site-setting-field">
            <Input
              id={inputId}
              type="text"
              label={field.label}
              value={strVal}
              maxLength={maxLen}
              placeholder={field.placeholder}
              disabled={readOnly || saving}
              error={error}
              hint={maxLen !== undefined ? undefined : field.help_text}
              onChange={(e) => updateFieldValue(field.key, e.target.value)}
            />
            {maxLen !== undefined && (
              <div className="site-setting-field-meta">
                {field.help_text && !error ? (
                  <span className="field-hint">{field.help_text}</span>
                ) : (
                  <span />
                )}
                <span className={`site-setting-char-count ${counterTone}`} aria-live="polite">
                  {charCount} / {maxLen}
                </span>
              </div>
            )}
          </div>
        );
      }
    }
  };

  return (
    <form className="stack-lg" onSubmit={(e) => void handleSubmit(e)}>
      {readOnly && (
        <div className="site-settings-readonly-banner" role="status">
          <Lock size={15} aria-hidden="true" />
          <span>
            Modo solo lectura: necesitas permisos de publicación o administración para modificar el
            diseño global del sitio web.
          </span>
        </div>
      )}

      {settings.template_id && (
        <div className="row-between row-wrap gap-xs">
          <span className="text-xs text-muted">
            Plantilla activa: <strong className="text-primary">{settings.template_id}</strong> ·
            Esquema v{settings.schema_version}
          </span>
        </div>
      )}

      {groupedFields.map(([groupName, fields]) => {
        const showSeoCard = shouldShowSeoPreview(groupName, fields);
        const seoTitle =
          typeof draft.seo_default_title === 'string' && draft.seo_default_title.trim()
            ? draft.seo_default_title.trim()
            : 'Título predeterminado de tu sitio web';
        const seoDesc =
          typeof draft.seo_default_description === 'string' &&
          draft.seo_default_description.trim()
            ? draft.seo_default_description.trim()
            : 'Agrega una descripción breve para mejorar cómo aparece tu sitio en los resultados de búsqueda.';
        const seoNoIndex = draft.seo_robots_noindex === true;

        return (
          <section key={groupName} className="site-settings-group-card">
            <h3 className="site-settings-group-title">{groupName}</h3>
            {showSeoCard && (
              <div className="site-settings-seo-preview" aria-label="Vista previa en buscadores">
                <div className="site-settings-seo-preview-header">
                  <span className="site-settings-seo-preview-label">
                    <Search size={14} aria-hidden="true" />
                    <span>Vista previa en buscadores</span>
                  </span>
                  {seoNoIndex && (
                    <span className="site-settings-seo-noindex-badge" role="status">
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>Oculto para Google (noindex)</span>
                    </span>
                  )}
                </div>
                <div className="site-settings-seo-serp">
                  <div className="site-settings-seo-url">https://tusitio.com</div>
                  <div className="site-settings-seo-title">{seoTitle}</div>
                  <p className="site-settings-seo-desc">{seoDesc}</p>
                </div>
              </div>
            )}
            <div className="site-settings-fields-grid">{fields.map(renderField)}</div>
          </section>
        );
      })}

      {!readOnly && (
        <div className="row-end row-wrap gap-sm">
          <Button
            type="submit"
            variant="primary"
            icon={<Save size={15} />}
            isLoading={saving}
            disabled={!hasChanges || saving}
          >
            Guardar cambios
          </Button>
        </div>
      )}
    </form>
  );
}
