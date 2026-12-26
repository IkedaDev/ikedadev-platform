import { AlertTriangle, Eye, RefreshCw, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { ResolvedEmailTemplate, TemplatePreviewResult } from '../../types/api';
import { Button, Input, StatusBadge, Textarea, useModal, useToast } from '../../ui';

export interface EmailTemplateEditorDrawerProps {
  /** Null when creating a new custom template. */
  template: ResolvedEmailTemplate | null;
  canEdit: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onClose: () => void;
}

const TEMPLATE_KEY_RE = /^[a-zA-Z0-9._-]{1,100}$/;

function extractPresentVariables(text: string): Set<string> {
  const vars = new Set<string>();
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    vars.add(match[1]);
    match = re.exec(text);
  }
  return vars;
}

function buildSandboxedEmailDocument(bodyHtml: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    word-break: break-word;
  }
  body { padding: 18px; }
  h1, h2, h3, h4 { margin: 0 0 12px; color: #0f172a; }
  p { margin: 0 0 12px; }
  a { color: #059669; font-weight: 600; }
  ul, ol { padding-left: 20px; margin: 0 0 12px; }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; max-width: 100%; }
</style>
</head>
<body>${bodyHtml}</body>
</html>`;
}

export function EmailTemplateEditorDrawer({
  template,
  canEdit,
  onDirtyChange,
  onSaved,
  onClose,
}: EmailTemplateEditorDrawerProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const isNew = template === null;
  const isSystem = template?.is_system ?? false;
  const isCustomized = template?.is_customized ?? false;

  const initialKey = template?.key ?? '';
  const initialName = template?.name ?? '';
  const initialSubject = template?.subject ?? '';
  const initialHtml = template?.html_body ?? '<p>Hola {{customer_name}},</p>\n<p>Escribe tu mensaje aquí.</p>';
  const initialText = template?.text_body ?? '';

  const [templateKey, setTemplateKey] = useState(initialKey);
  const [name, setName] = useState(initialName);
  const [subject, setSubject] = useState(initialSubject);
  const [htmlBody, setHtmlBody] = useState(initialHtml);
  const [textBody, setTextBody] = useState(initialText);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Live preview state
  const [preview, setPreview] = useState<TemplatePreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Track last focused text field to insert variable chips at cursor
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const htmlTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeFieldRef = useRef<'subject' | 'html'>('html');

  const isDirty = useMemo(() => {
    return (
      templateKey !== initialKey ||
      name !== initialName ||
      subject !== initialSubject ||
      htmlBody !== initialHtml ||
      textBody !== initialText
    );
  }, [
    templateKey,
    initialKey,
    name,
    initialName,
    subject,
    initialSubject,
    htmlBody,
    initialHtml,
    textBody,
    initialText,
  ]);

  useEffect(() => {
    onDirtyChange(isDirty);
    return () => onDirtyChange(false);
  }, [isDirty, onDirtyChange]);

  const missingRequiredVariables = useMemo(() => {
    if (!template || template.required_variables.length === 0) return [];
    const present = extractPresentVariables(`${subject}\n${htmlBody}`);
    return template.required_variables.filter((v) => !present.has(v));
  }, [template, subject, htmlBody]);

  const refreshPreview = useCallback(async () => {
    if (!subject.trim() && !htmlBody.trim()) {
      setPreview(null);
      return;
    }
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const res = await bffClient.previewEmailTemplate({
        ...(template?.key ? { template_key: template.key } : {}),
        subject: subject.trim() || '(Sin asunto)',
        html_body: htmlBody.trim() || '<p></p>',
        text_body: textBody.trim() || null,
        variables: template?.sample_variables ?? {
          customer_name: 'Camila Rojas',
          tenant_name: 'Mi Negocio',
        },
      });
      setPreview(res);
    } catch (err) {
      setPreviewError(
        err instanceof Error ? err.message : 'No se pudo generar la vista previa.',
      );
    } finally {
      setLoadingPreview(false);
    }
  }, [template, subject, htmlBody, textBody]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshPreview();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [refreshPreview]);

  const handleInsertVariable = (variableName: string) => {
    if (!canEdit) return;
    const token = `{{${variableName}}}`;

    if (activeFieldRef.current === 'subject' && subjectInputRef.current) {
      const el = subjectInputRef.current;
      const start = el.selectionStart ?? subject.length;
      const end = el.selectionEnd ?? subject.length;
      const next = `${subject.slice(0, start)}${token}${subject.slice(end)}`;
      setSubject(next);
      window.requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
      return;
    }

    const el = htmlTextareaRef.current;
    if (el) {
      const start = el.selectionStart ?? htmlBody.length;
      const end = el.selectionEnd ?? htmlBody.length;
      const next = `${htmlBody.slice(0, start)}${token}${htmlBody.slice(end)}`;
      setHtmlBody(next);
      window.requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else {
      setHtmlBody((prev) => `${prev}${token}`);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;

    const cleanKey = templateKey.trim();
    if (!TEMPLATE_KEY_RE.test(cleanKey) || cleanKey.toLowerCase() === 'preview') {
      toast.error(
        'La clave debe contener solo letras, números, puntos, guiones o guiones bajos (y no puede ser "preview").',
      );
      return;
    }

    if (missingRequiredVariables.length > 0) {
      toast.error(
        `Faltan variables obligatorias: ${missingRequiredVariables.map((v) => `{{${v}}}`).join(', ')}`,
      );
      return;
    }

    setSaving(true);
    try {
      await bffClient.upsertEmailTemplate(cleanKey, {
        name: name.trim() || undefined,
        subject: subject.trim(),
        html_body: htmlBody.trim(),
        text_body: textBody.trim() || null,
        editor_mode: template?.editor_mode ?? 'SIMPLE',
      });
      onDirtyChange(false);
      toast.success(
        isSystem
          ? 'Plantilla del sistema personalizada correctamente.'
          : isNew
            ? 'Plantilla creada correctamente.'
            : 'Plantilla guardada correctamente.',
      );
      onSaved();
      onClose();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar la plantilla.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreOrDelete = async () => {
    if (!canEdit || !template || deleting) return;
    const confirmed = await confirm(
      isSystem
        ? {
            title: 'Restaurar plantilla por defecto',
            message:
              'Se eliminará tu personalización y el sistema volverá a usar la plantilla original de plataforma. ¿Deseas continuar?',
            variant: 'danger',
            confirmLabel: 'Restaurar por defecto',
            cancelLabel: 'Cancelar',
          }
        : {
            title: 'Eliminar plantilla',
            message: `Se eliminará la plantilla "${template.name}" (${template.key}). Esta acción no se puede deshacer.`,
            variant: 'danger',
            confirmLabel: 'Eliminar',
            cancelLabel: 'Cancelar',
          },
    );
    if (!confirmed) return;

    setDeleting(true);
    try {
      await bffClient.deleteEmailTemplate(template.key);
      onDirtyChange(false);
      toast.success(
        isSystem
          ? 'Plantilla restaurada al diseño por defecto.'
          : 'Plantilla eliminada correctamente.',
      );
      onSaved();
      onClose();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : isSystem
              ? 'No se pudo restaurar la plantilla.'
              : 'No se pudo eliminar la plantilla.',
        );
      }
    } finally {
      setDeleting(false);
    }
  };

  const previewSrcDoc = useMemo(
    () => buildSandboxedEmailDocument(preview?.body_html ?? ''),
    [preview?.body_html],
  );

  return (
    <form className="stack-md" onSubmit={(e) => void handleSubmit(e)}>
      {template && (
        <div className="row-between row-wrap">
          <div className="row-sm row-wrap">
            <span className="section-key-chip">{template.key}</span>
            {isSystem && (
              <StatusBadge
                label={isCustomized ? 'Personalizada' : 'Por defecto'}
                tone={isCustomized ? 'blue' : 'gray'}
              />
            )}
          </div>
          {template.description && (
            <p className="text-xs text-muted">{template.description}</p>
          )}
        </div>
      )}

      {isNew && (
        <Input
          label="Clave de plantilla (template_key)"
          required
          placeholder="ej. promo.bienvenida"
          hint="Solo letras, números, puntos, guiones y guiones bajos. Sin espacios."
          value={templateKey}
          onChange={(e) => setTemplateKey(e.target.value)}
          disabled={!canEdit || saving}
        />
      )}

      <div className="form-grid-2">
        <Input
          label="Nombre visible"
          required={!isSystem}
          placeholder="Ej. Bienvenida de cliente"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={!canEdit || saving}
        />
        <Input
          label="Asunto del correo"
          required
          placeholder="Ej. ¡Bienvenido/a a {{tenant_name}}!"
          value={subject}
          onFocus={(e) => {
            activeFieldRef.current = 'subject';
            subjectInputRef.current = e.currentTarget;
          }}
          onChange={(e) => setSubject(e.target.value)}
          disabled={!canEdit || saving}
        />
      </div>

      {template &&
        (template.required_variables.length > 0 || template.optional_variables.length > 0) && (
          <div className="template-vars-panel stack-xs">
            <div className="row-between row-wrap">
              <span className="text-xs font-semibold">
                Variables disponibles (haz clic para insertar)
              </span>
              <span className="text-xs text-muted">* Obligatorias en asunto o cuerpo</span>
            </div>
            <div className="template-var-chips">
              {template.required_variables.map((v) => {
                const isMissing = missingRequiredVariables.includes(v);
                return (
                  <button
                    key={v}
                    type="button"
                    className={`template-var-chip is-required${isMissing ? ' is-missing' : ''}`}
                    disabled={!canEdit}
                    onClick={() => handleInsertVariable(v)}
                    title={`Insertar {{${v}}} (obligatoria)`}
                  >
                    {`{{${v}}}`} *
                  </button>
                );
              })}
              {template.optional_variables.map((v) => (
                <button
                  key={v}
                  type="button"
                  className="template-var-chip"
                  disabled={!canEdit}
                  onClick={() => handleInsertVariable(v)}
                  title={`Insertar {{${v}}} (opcional)`}
                >
                  {`{{${v}}}`}
                </button>
              ))}
            </div>
            {missingRequiredVariables.length > 0 && (
              <div className="template-missing-alert">
                <AlertTriangle size={14} />
                <span>
                  Faltan variables obligatorias:{' '}
                  {missingRequiredVariables.map((v) => `{{${v}}}`).join(', ')}
                </span>
              </div>
            )}
          </div>
        )}

      <Textarea
        label="Cuerpo HTML"
        required
        rows={9}
        className="template-code-textarea"
        placeholder="<p>Hola {{customer_name}},</p>"
        hint="Se sanitiza automáticamente en el servidor bloqueando scripts y eventos peligrosos."
        value={htmlBody}
        onFocus={(e) => {
          activeFieldRef.current = 'html';
          htmlTextareaRef.current = e.currentTarget;
        }}
        onChange={(e) => setHtmlBody(e.target.value)}
        disabled={!canEdit || saving}
      />

      <Textarea
        label="Texto plano alternativo (opcional)"
        rows={3}
        placeholder="Si lo dejas vacío, se genera automáticamente desde el HTML."
        value={textBody}
        onChange={(e) => setTextBody(e.target.value)}
        disabled={!canEdit || saving}
      />

      <div className="email-template-preview-shell stack-xs">
        <div className="row-between row-wrap">
          <div className="row-xs">
            <Eye size={15} />
            <span className="text-sm font-semibold">Vista previa en vivo</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={13} />}
            isLoading={loadingPreview}
            onClick={() => void refreshPreview()}
          >
            Actualizar
          </Button>
        </div>

        {previewError ? (
          <p className="text-xs text-muted">{previewError}</p>
        ) : (
          <>
            <div className="email-template-preview-subject">
              <span className="text-xs text-muted">Asunto:</span>{' '}
              <span className="text-sm font-semibold">{preview?.subject ?? subject}</span>
            </div>
            <iframe
              sandbox=""
              srcDoc={previewSrcDoc}
              title="Vista previa segura de la plantilla de correo"
              className="email-template-preview-frame"
            />
          </>
        )}
      </div>

      <div className="drawer-footer-actions row-between row-wrap">
        <div>
          {canEdit && isSystem && isCustomized && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RotateCcw size={14} />}
              isLoading={deleting}
              onClick={() => void handleRestoreOrDelete()}
            >
              Restaurar por defecto
            </Button>
          )}
          {canEdit && !isSystem && !isNew && (
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 size={14} />}
              isLoading={deleting}
              onClick={() => void handleRestoreOrDelete()}
            >
              Eliminar plantilla
            </Button>
          )}
        </div>

        <div className="row-sm row-wrap">
          <Button type="button" variant="ghost" onClick={onClose}>
            {canEdit ? 'Cancelar' : 'Cerrar'}
          </Button>
          {canEdit && (
            <Button
              type="submit"
              variant="primary"
              icon={<Save size={14} />}
              isLoading={saving}
              disabled={missingRequiredVariables.length > 0}
            >
              Guardar plantilla
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
