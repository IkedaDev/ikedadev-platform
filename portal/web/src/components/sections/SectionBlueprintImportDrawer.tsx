import { AlertTriangle, FileJson, Layers, Upload } from 'lucide-react';
import { useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  SectionFieldDefinition,
  SectionImportMode,
  SiteSection,
  SiteSectionBlueprintItem,
  SiteSettingsBlueprint,
} from '../../types/api';
import { Button, Checkbox, Select, StatusBadge, Textarea, useToast } from '../../ui';

export interface SectionBlueprintImportDrawerProps {
  existingSections: SiteSection[];
  onImported: () => void;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

interface ParsedBlueprintPreview {
  schemaVersion: number;
  template?: string;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint;
}

function normalizeKeyForCompare(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function parseBlueprintJson(
  rawText: string,
): { ok: true; data: ParsedBlueprintPreview } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'Selecciona un archivo .json o pega el blueprint.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'El texto no es un JSON válido. Revisa llaves, comillas y comas.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'El blueprint debe ser un objeto JSON con schema_version y sections.' };
  }

  const obj = parsed as Record<string, unknown>;
  const rawVersion = obj.schema_version ?? obj.schemaVersion;
  const schemaVersion = typeof rawVersion === 'number' ? rawVersion : Number(rawVersion);
  if (schemaVersion !== 1) {
    return {
      ok: false,
      error: 'Versión de blueprint no soportada. Se requiere "schema_version": 1.',
    };
  }

  if (!Array.isArray(obj.sections) || obj.sections.length === 0) {
    return { ok: false, error: 'El blueprint debe incluir al menos 1 sección en "sections".' };
  }

  if (obj.sections.length > 50) {
    return { ok: false, error: 'El blueprint no puede superar las 50 secciones.' };
  }

  const seen = new Set<string>();
  const sections: SiteSectionBlueprintItem[] = [];
  for (let i = 0; i < obj.sections.length; i += 1) {
    const item = obj.sections[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `sections[${i}] debe ser un objeto.` };
    }
    const rec = item as Record<string, unknown>;
    const rawKey = typeof rec.section_key === 'string' ? rec.section_key.trim() : '';
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    if (!rawKey) {
      return { ok: false, error: `sections[${i}] requiere "section_key".` };
    }
    if (!title) {
      return { ok: false, error: `sections[${i}] ("${rawKey}") requiere "title".` };
    }
    const normKey = normalizeKeyForCompare(rawKey);
    if (!normKey) {
      return { ok: false, error: `sections[${i}]: section_key "${rawKey}" no es válido.` };
    }
    if (seen.has(normKey)) {
      return { ok: false, error: `Clave duplicada "${normKey}" dentro del mismo blueprint.` };
    }
    seen.add(normKey);

    sections.push({
      section_key: rawKey,
      title,
      description: typeof rec.description === 'string' ? rec.description : null,
      display_order: typeof rec.display_order === 'number' ? rec.display_order : i,
      fields_schema: Array.isArray(rec.fields_schema)
        ? (rec.fields_schema as SiteSectionBlueprintItem['fields_schema'])
        : [],
      content:
        rec.content && typeof rec.content === 'object' && !Array.isArray(rec.content)
          ? (rec.content as Record<string, unknown>)
          : undefined,
      status: rec.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
      is_structure_locked:
        typeof rec.is_structure_locked === 'boolean' ? rec.is_structure_locked : true,
    });
  }

  const template =
    typeof obj.template === 'string' && obj.template.trim() ? obj.template.trim() : undefined;

  let settings: SiteSettingsBlueprint | undefined;
  if (obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)) {
    const sObj = obj.settings as Record<string, unknown>;
    const rawTemplateId =
      typeof sObj.template_id === 'string' && sObj.template_id.trim()
        ? sObj.template_id.trim()
        : template ?? 'default';
    const rawSchema = Array.isArray(sObj.schema)
      ? sObj.schema
      : Array.isArray(sObj.settings_schema)
        ? sObj.settings_schema
        : [];
    settings = {
      template_id: rawTemplateId,
      ...(typeof sObj.schema_version === 'number' ? { schema_version: sObj.schema_version } : {}),
      schema: rawSchema as SiteSettingsBlueprint['schema'],
      ...(sObj.values && typeof sObj.values === 'object' && !Array.isArray(sObj.values)
        ? { values: sObj.values as Record<string, unknown> }
        : {}),
    };
  }

  return {
    ok: true,
    data: {
      schemaVersion,
      template,
      sections,
      ...(settings ? { settings } : {}),
    },
  };
}

type ContentImportStrategy = 'PLACEHOLDERS' | 'REAL_VALUES' | 'NONE';

function valueToPlaceholder(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed.slice(0, 255) : undefined;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw).slice(0, 255);
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const html = (raw as Record<string, unknown>).html;
    if (typeof html === 'string') {
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return plain ? plain.slice(0, 255) : undefined;
    }
  }
  return undefined;
}

function applyContentAsPlaceholders(
  fields: SectionFieldDefinition[],
  content: Record<string, unknown> | null | undefined,
): SectionFieldDefinition[] {
  if (!content) return fields;
  return fields.map((field) => {
    const rawVal = content[field.key];
    if (field.type === 'repeater' && Array.isArray(field.fields)) {
      const firstItem =
        Array.isArray(rawVal) &&
        rawVal.length > 0 &&
        rawVal[0] &&
        typeof rawVal[0] === 'object' &&
        !Array.isArray(rawVal[0])
          ? (rawVal[0] as Record<string, unknown>)
          : null;
      return {
        ...field,
        fields: applyContentAsPlaceholders(field.fields, firstItem),
      };
    }

    if (field.placeholder && field.placeholder.trim().length > 0) {
      return field;
    }

    const example = valueToPlaceholder(rawVal);
    if (!example) {
      return field;
    }
    return {
      ...field,
      placeholder: example,
    };
  });
}

export function SectionBlueprintImportDrawer({
  existingSections,
  onImported,
  onClose,
  onDirtyChange,
}: SectionBlueprintImportDrawerProps) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [mode, setMode] = useState<SectionImportMode>('CREATE_ONLY');
  const [contentStrategy, setContentStrategy] = useState<ContentImportStrategy>('PLACEHOLDERS');
  const [overwriteExistingContent, setOverwriteExistingContent] = useState(false);
  const [importing, setImporting] = useState(false);

  const existingKeys = useMemo(
    () => new Set(existingSections.map((s) => normalizeKeyForCompare(s.section_key))),
    [existingSections],
  );

  const parsedResult = useMemo(() => {
    if (!rawJson.trim()) return null;
    return parseBlueprintJson(rawJson);
  }, [rawJson]);

  const previewStats = useMemo(() => {
    if (!parsedResult || !parsedResult.ok) return null;
    let newCount = 0;
    let existingCount = 0;
    for (const s of parsedResult.data.sections) {
      if (existingKeys.has(normalizeKeyForCompare(s.section_key))) {
        existingCount += 1;
      } else {
        newCount += 1;
      }
    }
    return { total: parsedResult.data.sections.length, newCount, existingCount };
  }, [parsedResult, existingKeys]);

  const readFile = async (file: File) => {
    if (file.size > 1024 * 1024) {
      toast.error('El archivo JSON supera el límite máximo permitido (1 MB).');
      return;
    }
    try {
      const text = await file.text();
      setRawJson(text);
      setFileName(file.name);
      onDirtyChange(true);
    } catch {
      toast.error('No se pudo leer el archivo seleccionado.');
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void readFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void readFile(file);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (importing || !parsedResult || !parsedResult.ok) return;

    setImporting(true);
    try {
      const preparedSections =
        contentStrategy === 'PLACEHOLDERS'
          ? parsedResult.data.sections.map((sec) => ({
              ...sec,
              fields_schema: applyContentAsPlaceholders(sec.fields_schema, sec.content),
              content: undefined,
            }))
          : parsedResult.data.sections;

      const useRealValues = contentStrategy === 'REAL_VALUES';
      const result = await bffClient.importSiteSectionsBlueprint({
        schema_version: parsedResult.data.schemaVersion,
        ...(parsedResult.data.template ? { template: parsedResult.data.template } : {}),
        mode,
        include_content: useRealValues,
        overwrite_existing_content:
          useRealValues && mode === 'SYNC_SCHEMA' ? overwriteExistingContent : false,
        sections: preparedSections,
        ...(parsedResult.data.settings ? { settings: parsedResult.data.settings } : {}),
      });

      toast.success(
        `Creadas: ${result.created} · Actualizadas: ${result.updated} · Omitidas: ${result.skipped}`,
        { title: 'Blueprint importado correctamente', duration: 5000 },
      );
      onDirtyChange(false);
      onImported();
      onClose();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo importar el blueprint.');
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <form className="stack-lg" onSubmit={(e) => void handleSubmit(e)}>
      <div
        className={`blueprint-dropzone ${dragActive ? 'is-drag-active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="blueprint-file-input"
          onChange={handleFileChange}
          aria-label="Seleccionar archivo blueprint JSON"
        />
        <FileJson size={24} className="text-muted" aria-hidden="true" />
        <div className="stack-2xs">
          <span className="text-sm font-semibold">
            {fileName ? `Archivo cargado: ${fileName}` : 'Arrastra un archivo sections.blueprint.json aquí'}
          </span>
          <span className="text-xs text-muted">
            O selecciona un archivo desde tu equipo (máx. 50 secciones, schema_version: 1).
          </span>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Upload size={14} />}
          onClick={() => fileInputRef.current?.click()}
          disabled={importing}
        >
          Seleccionar archivo .json
        </Button>
      </div>

      <Textarea
        label="O pega el JSON del blueprint"
        placeholder='{ "schema_version": 1, "sections": [ ... ] }'
        rows={6}
        value={rawJson}
        onChange={(e) => {
          setRawJson(e.target.value);
          setFileName(null);
          onDirtyChange(e.target.value.trim().length > 0);
        }}
        disabled={importing}
      />

      {parsedResult && !parsedResult.ok && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span className="text-sm">{parsedResult.error}</span>
        </div>
      )}

      {parsedResult && parsedResult.ok && previewStats && (
        <div className="stack-sm">
          <div className="blueprint-summary-bar">
            <div className="row-xs row-wrap">
              <Layers size={15} className="text-muted" aria-hidden="true" />
              <span className="text-sm font-semibold">
                Vista previa ({previewStats.total}{' '}
                {previewStats.total === 1 ? 'sección' : 'secciones'})
              </span>
              {parsedResult.data.template && (
                <StatusBadge label={`Plantilla: ${parsedResult.data.template}`} tone="blue" />
              )}
            </div>
            <div className="row-xs row-wrap">
              <StatusBadge label={`${previewStats.newCount} nuevas`} tone="green" />
              <StatusBadge label={`${previewStats.existingCount} ya existen`} tone="amber" />
            </div>
          </div>

          <ul className="blueprint-preview-list">
            {parsedResult.data.sections.map((sec) => {
              const normKey = normalizeKeyForCompare(sec.section_key);
              const exists = existingKeys.has(normKey);
              return (
                <li key={normKey} className="blueprint-preview-item">
                  <div className="stack-2xs min-w-0">
                    <span className="text-sm font-semibold truncate">{sec.title}</span>
                    <span className="text-xs text-muted">
                      <code>{normKey}</code> · {sec.fields_schema.length}{' '}
                      {sec.fields_schema.length === 1 ? 'campo' : 'campos'}
                    </span>
                  </div>
                  <StatusBadge
                    label={
                      exists
                        ? mode === 'SYNC_SCHEMA'
                          ? contentStrategy === 'REAL_VALUES' && overwriteExistingContent
                            ? 'Actualizar estructura y contenido'
                            : 'Actualizar estructura'
                          : 'Omitir (existe)'
                        : 'Nueva'
                    }
                    tone={
                      exists
                        ? mode === 'SYNC_SCHEMA'
                          ? contentStrategy === 'REAL_VALUES' && overwriteExistingContent
                            ? 'amber'
                            : 'blue'
                          : 'gray'
                        : 'green'
                    }
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="stack-md">
        <Select
          label="Modo de importación"
          value={mode}
          onChange={(e) => {
            const nextMode = e.target.value as SectionImportMode;
            setMode(nextMode);
            if (nextMode !== 'SYNC_SCHEMA') {
              setOverwriteExistingContent(false);
            }
          }}
          disabled={importing}
        >
          <option value="CREATE_ONLY">Solo crear faltantes (CREATE_ONLY)</option>
          <option value="SYNC_SCHEMA">
            Sincronizar secciones existentes y crear faltantes (SYNC_SCHEMA)
          </option>
        </Select>

        <Select
          label="Uso del contenido (content) del JSON"
          value={contentStrategy}
          onChange={(e) => {
            const next = e.target.value as ContentImportStrategy;
            setContentStrategy(next);
            if (next !== 'REAL_VALUES') {
              setOverwriteExistingContent(false);
            }
          }}
          disabled={importing}
          hint={
            contentStrategy === 'PLACEHOLDERS'
              ? 'Deja el contenido real vacío y muestra los textos del JSON como valores de ejemplo (placeholders) en cada campo.'
              : contentStrategy === 'REAL_VALUES'
                ? 'Guarda los valores de "content" del JSON directamente como contenido real en las secciones nuevas.'
                : 'Ignora el bloque "content" del JSON e importa únicamente la estructura de campos.'
          }
        >
          <option value="PLACEHOLDERS">Usar como valores de ejemplo (placeholders)</option>
          <option value="REAL_VALUES">Usar como valores reales</option>
          <option value="NONE">Ignorar contenido (solo estructura)</option>
        </Select>

        {mode === 'SYNC_SCHEMA' && contentStrategy === 'REAL_VALUES' && (
          <div className="stack-sm">
            <Checkbox
              label="Aplicar también los valores del JSON en secciones existentes (sobrescribir contenido)"
              description="Reemplaza el contenido actual de las secciones que ya existen en el negocio por los valores reales del JSON."
              checked={overwriteExistingContent}
              onChange={(e) => setOverwriteExistingContent(e.target.checked)}
              disabled={importing}
            />
            {overwriteExistingContent && (
              <div className="alert-banner alert-banner-warning" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <span className="text-sm">
                  Atención: esta opción reemplazará el contenido actual de las secciones existentes
                  que coincidan con el JSON. Las secciones del negocio que no estén en el archivo no
                  se verán afectadas.
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="row-end row-wrap gap-sm">
        <Button type="button" variant="ghost" onClick={onClose} disabled={importing}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          icon={<Upload size={15} />}
          disabled={!parsedResult || !parsedResult.ok || importing}
          isLoading={importing}
        >
          Importar blueprint
        </Button>
      </div>
    </form>
  );
}
