import { FileCode2, Pencil, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { ResolvedEmailTemplate } from '../../types/api';
import {
  Button,
  EmptyState,
  Skeleton,
  StatusBadge,
  useDrawer,
  useModal,
  useToast,
} from '../../ui';
import { EmailTemplateEditorDrawer } from './EmailTemplateEditorDrawer';

export interface EmailTemplatesTabProps {
  canEdit: boolean;
}

export function EmailTemplatesTab({ canEdit }: EmailTemplatesTabProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const { openDrawer, closeDrawer } = useDrawer();

  const [templates, setTemplates] = useState<ResolvedEmailTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const dirtyRef = useRef(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const data = await bffClient.listEmailTemplates();
      setTemplates(data ?? []);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudieron cargar las plantillas de correo.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const systemTemplates = useMemo(
    () => templates.filter((t) => t.is_system),
    [templates],
  );

  const customTemplates = useMemo(
    () => templates.filter((t) => !t.is_system),
    [templates],
  );

  const openEditor = useCallback(
    (tpl: ResolvedEmailTemplate | null) => {
      dirtyRef.current = false;
      openDrawer({
        title: tpl ? tpl.name : 'Nueva plantilla de correo',
        subtitle: tpl
          ? tpl.is_system
            ? 'Personaliza el asunto y contenido respetando las variables obligatorias.'
            : 'Edita el asunto, cuerpo HTML y vista previa de tu plantilla propia.'
          : 'Crea una plantilla reutilizable para enviar correos con variables dinámicas.',
        size: 'lg',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <EmailTemplateEditorDrawer
            template={tpl}
            canEdit={canEdit}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onSaved={() => {
              void loadTemplates();
            }}
            onClose={() => closeDrawer(true)}
          />
        ),
      });
    },
    [canEdit, closeDrawer, loadTemplates, openDrawer],
  );

  const handleQuickRestoreOrDelete = async (tpl: ResolvedEmailTemplate) => {
    if (!canEdit || busyKey) return;
    const confirmed = await confirm(
      tpl.is_system
        ? {
            title: 'Restaurar plantilla por defecto',
            message: `Se revertirá "${tpl.name}" a la plantilla estándar de plataforma. ¿Deseas continuar?`,
            variant: 'danger',
            confirmLabel: 'Restaurar',
            cancelLabel: 'Cancelar',
          }
        : {
            title: 'Eliminar plantilla',
            message: `Se eliminará la plantilla "${tpl.name}" (${tpl.key}).`,
            variant: 'danger',
            confirmLabel: 'Eliminar',
            cancelLabel: 'Cancelar',
          },
    );
    if (!confirmed) return;

    setBusyKey(tpl.key);
    try {
      await bffClient.deleteEmailTemplate(tpl.key);
      toast.success(
        tpl.is_system ? 'Plantilla restaurada por defecto.' : 'Plantilla eliminada.',
      );
      void loadTemplates();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo completar la acción.');
      }
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <div className="stack-md">
        <Skeleton />
        <Skeleton />
      </div>
    );
  }

  return (
    <div className="stack-lg">
      {/* System Transactional Templates */}
      <section className="stack-md">
        <div className="row-between row-wrap">
          <div>
            <h2 className="card-title">Plantillas del sistema</h2>
            <p className="text-sm text-muted">
              Correos transaccionales automáticos de autenticación y facturación. Si no personalizas
              una plantilla, se utiliza el diseño por defecto de la plataforma.
            </p>
          </div>
        </div>

        <div className="email-templates-grid">
          {systemTemplates.map((tpl) => (
            <article key={tpl.key} className="email-template-card">
              <div className="row-between row-wrap">
                <div className="row-xs min-w-0">
                  <Sparkles size={15} className="email-template-icon" />
                  <h3 className="email-template-card-title">{tpl.name}</h3>
                </div>
                <StatusBadge
                  label={tpl.is_customized ? 'Personalizada' : 'Por defecto'}
                  tone={tpl.is_customized ? 'blue' : 'gray'}
                />
              </div>

              <span className="section-key-chip">{tpl.key}</span>

              {tpl.description && (
                <p className="email-template-card-desc">{tpl.description}</p>
              )}

              <div className="email-template-card-subject">
                <span className="text-xs text-muted">Asunto:</span>{' '}
                <span className="text-xs">{tpl.subject}</span>
              </div>

              <div className="email-template-card-actions row-between row-wrap">
                <Button
                  type="button"
                  variant={canEdit ? 'secondary' : 'ghost'}
                  size="sm"
                  icon={<Pencil size={13} />}
                  onClick={() => openEditor(tpl)}
                >
                  {canEdit ? (tpl.is_customized ? 'Editar' : 'Personalizar') : 'Ver'}
                </Button>

                {canEdit && tpl.is_customized && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<RotateCcw size={13} />}
                    isLoading={busyKey === tpl.key}
                    onClick={() => void handleQuickRestoreOrDelete(tpl)}
                  >
                    Restaurar
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Tenant Custom Templates */}
      <section className="stack-md">
        <div className="row-between row-wrap">
          <div>
            <h2 className="card-title">Plantillas propias</h2>
            <p className="text-sm text-muted">
              Crea plantillas reutilizables con variables dinámicas para tus envíos de correo.
            </p>
          </div>
          {canEdit && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<Plus size={15} />}
              onClick={() => openEditor(null)}
            >
              Nueva plantilla
            </Button>
          )}
        </div>

        {customTemplates.length === 0 ? (
          <EmptyState
            icon={<FileCode2 size={28} />}
            title="Aún no tienes plantillas propias"
            description="Crea plantillas personalizadas con variables {{variable}} para reutilizar en tus notificaciones."
            action={
              canEdit ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<Plus size={15} />}
                  onClick={() => openEditor(null)}
                >
                  Crear primera plantilla
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="email-templates-grid">
            {customTemplates.map((tpl) => (
              <article key={tpl.key} className="email-template-card">
                <div className="row-between row-wrap">
                  <h3 className="email-template-card-title">{tpl.name}</h3>
                  <StatusBadge label="Propia" tone="emerald" />
                </div>

                <span className="section-key-chip">{tpl.key}</span>

                <div className="email-template-card-subject">
                  <span className="text-xs text-muted">Asunto:</span>{' '}
                  <span className="text-xs">{tpl.subject}</span>
                </div>

                <div className="email-template-card-actions row-between row-wrap">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<Pencil size={13} />}
                    onClick={() => openEditor(tpl)}
                  >
                    {canEdit ? 'Editar' : 'Ver'}
                  </Button>

                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={13} />}
                      isLoading={busyKey === tpl.key}
                      onClick={() => void handleQuickRestoreOrDelete(tpl)}
                    >
                      Eliminar
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
