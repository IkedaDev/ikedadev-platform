import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  FileJson,
  Globe,
  Layers,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  Send,
  Sliders,
  Trash2,
  Undo2,
  Upload,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { WebhooksTab } from '../components/content/WebhooksTab';
import { SectionBlueprintImportDrawer } from '../components/sections/SectionBlueprintImportDrawer';
import { SectionContentDrawer } from '../components/sections/SectionContentDrawer';
import { SectionSchemaDrawer } from '../components/sections/SectionSchemaDrawer';
import { SiteSettingsTab } from '../components/sections/SiteSettingsTab';
import { PendingPublishBanner } from '../components/shared/PendingPublishBanner';
import type { AuthUser, PublishWebhook, SectionStatus, SiteSection } from '../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
} from '../ui';

export interface SiteSectionsViewProps {
  user: AuthUser;
}

type SectionsTab = 'sections' | 'design' | 'webhooks';

export function SiteSectionsView({ user }: SiteSectionsViewProps) {
  const { can, canWriteMediaContext, isPlatformAdmin } = usePermissions(user);
  const canWrite = can('content:sections:write');
  const canPublish = can('content:sections:publish');
  const canUploadMedia = can('media:write');
  const canReadWebhooks = can('content:webhooks:read');
  const canManageWebhooks = can('content:webhooks:write');

  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm, openModal, closeModal } = useModal();
  const { toast } = useToast();
  const drawerDirtyRef = useRef(false);
  const webhookRetryTimersRef = useRef<number[]>([]);

  const [tab, setTab] = useState<SectionsTab>('sections');
  const [settingsRefreshKey, setSettingsRefreshKey] = useState(0);
  const [sections, setSections] = useState<SiteSection[]>([]);
  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'ALL' | SectionStatus>('ALL');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [blueprintMenuOpen, setBlueprintMenuOpen] = useState(false);
  const blueprintMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!blueprintMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (blueprintMenuRef.current && !blueprintMenuRef.current.contains(e.target as Node)) {
        setBlueprintMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBlueprintMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [blueprintMenuOpen]);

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
        const data = await bffClient.listContentWebhooks();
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

  const loadSections = useCallback(
    async (opts?: { afterMutation?: boolean }) => {
      setLoading(true);
      try {
        const data = await bffClient.listSiteSections();
        setSections(data);
        if (canReadWebhooks) {
          if (opts?.afterMutation) {
            refreshWebhooksAfterMutation();
          } else {
            void loadWebhooks();
          }
        }
      } catch {
        // handled globally
      } finally {
        setLoading(false);
      }
    },
    [canReadWebhooks, loadWebhooks, refreshWebhooksAfterMutation],
  );

  useEffect(() => {
    void loadSections();
  }, [loadSections]);

  const stats = useMemo(() => {
    const published = sections.filter((s) => s.status === 'PUBLISHED').length;
    const draft = sections.filter((s) => s.status === 'DRAFT').length;
    return { total: sections.length, published, draft };
  }, [sections]);

  const visibleSections = useMemo(
    () =>
      statusFilter === 'ALL'
        ? sections
        : sections.filter((section) => section.status === statusFilter),
    [sections, statusFilter],
  );

  const handleCopyKey = async (key: string) => {
    try {
      await navigator.clipboard.writeText(key);
      setCopiedKey(key);
      toast.success(`Clave "${key}" copiada al portapapeles`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      toast.error('No se pudo copiar la clave al portapapeles.');
    }
  };

  const openImportBlueprintDrawer = () => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: 'Importar blueprint de secciones',
      subtitle: 'Crea secciones faltantes o sincroniza la estructura sin perder el contenido del cliente.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <SectionBlueprintImportDrawer
          existingSections={sections}
          onImported={() => {
            setSettingsRefreshKey((k) => k + 1);
            void loadSections({ afterMutation: true });
          }}
          onClose={() => closeDrawer(true)}
          onDirtyChange={(d) => {
            drawerDirtyRef.current = d;
          }}
        />
      ),
    });
  };

  const openExportBlueprintModal = () => {
    let includeContentChoice = true;
    let exporting = false;

    const ExportDialogContent = () => {
      const [includeContent, setIncludeContent] = useState(true);
      const [busy, setBusy] = useState(false);

      const handleDownload = async () => {
        if (exporting || busy) return;
        exporting = true;
        setBusy(true);
        try {
          const blueprint = await bffClient.exportSiteSectionsBlueprint(includeContentChoice);
          const blob = new Blob([JSON.stringify(blueprint, null, 2)], {
            type: 'application/json;charset=utf-8',
          });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'sections.blueprint.json';
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
          toast.success(
            `Blueprint exportado (${blueprint.sections.length} ${blueprint.sections.length === 1 ? 'sección' : 'secciones'}).`,
          );
          closeModal(modalId);
        } catch (err) {
          if (!(err instanceof BffApiError && err.notified)) {
            toast.error(err instanceof Error ? err.message : 'No se pudo exportar el blueprint.');
          }
        } finally {
          exporting = false;
          setBusy(false);
        }
      };

      return (
        <div className="stack-md">
          <p className="text-sm text-secondary">
            Descarga el archivo <code>sections.blueprint.json</code> (<code>schema_version: 1</code>)
            con la estructura de todas las secciones dinámicas del negocio activo.
          </p>
          <Checkbox
            label="Incluir contenido actual de las secciones"
            description="Desmarca esta opción si solo deseas exportar la estructura (fields_schema) como plantilla limpia."
            checked={includeContent}
            onChange={(e) => {
              includeContentChoice = e.target.checked;
              setIncludeContent(e.target.checked);
            }}
            disabled={busy}
          />
          <div className="row-end row-wrap gap-sm">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => closeModal(modalId)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<Download size={14} />}
              isLoading={busy}
              onClick={() => void handleDownload()}
            >
              Descargar JSON
            </Button>
          </div>
        </div>
      );
    };

    const modalId = openModal({
      title: 'Exportar blueprint JSON',
      size: 'sm',
      content: <ExportDialogContent />,
    });
  };

  const openCreateSchema = () => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: 'Nueva sección del sitio web',
      subtitle: 'Define una plantilla o construye los campos dinámicos para Astro.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <SectionSchemaDrawer
          isPlatformAdmin={isPlatformAdmin}
          onSaved={() => void loadSections({ afterMutation: true })}
          onClose={() => closeDrawer(true)}
          onDirtyChange={(d) => {
            drawerDirtyRef.current = d;
          }}
        />
      ),
    });
  };

  const openEditSchema = (section: SiteSection) => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: `Configurar campos: ${section.title}`,
      subtitle: 'Ajusta la estructura, orden y campos editables de esta sección.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <SectionSchemaDrawer
          section={section}
          isPlatformAdmin={isPlatformAdmin}
          onSaved={() => void loadSections({ afterMutation: true })}
          onClose={() => closeDrawer(true)}
          onDirtyChange={(d) => {
            drawerDirtyRef.current = d;
          }}
        />
      ),
    });
  };

  const openEditContent = (section: SiteSection) => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: section.title,
      subtitle: 'Completa el contenido visible de esta sección en tu sitio web.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <SectionContentDrawer
          section={section}
          canWrite={canWrite}
          canPublish={canPublish}
          canUploadMedia={canUploadMedia}
          onSaved={() => void loadSections({ afterMutation: true })}
          onClose={() => closeDrawer(true)}
          onDirtyChange={(d) => {
            drawerDirtyRef.current = d;
          }}
        />
      ),
    });
  };

  const handleToggleStatus = async (section: SiteSection) => {
    if (!canPublish || busyRowId) return;
    const nextStatus: SectionStatus = section.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    if (nextStatus === 'DRAFT' && section.is_structure_locked && !isPlatformAdmin) return;

    if (nextStatus === 'DRAFT') {
      const ok = await confirm({
        title: 'Despublicar sección',
        message: `¿Deseas volver "${section.title}" a borrador? Dejará de estar disponible en el sitio público hasta que la publiques nuevamente.`,
        confirmLabel: 'Pasar a borrador',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;
    }

    setBusyRowId(section.id);
    try {
      await bffClient.updateSiteSectionStatus(section.id, nextStatus);
      toast.success(
        nextStatus === 'PUBLISHED'
          ? 'Sección publicada. Se sincronizará la web vía Deploy Hook si está configurado.'
          : 'Sección movida a borrador.',
      );
      await loadSections({ afterMutation: true });
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (section: SiteSection) => {
    if (!canPublish || busyRowId) return;
    if (section.is_structure_locked && !isPlatformAdmin) return;

    const ok = await confirm({
      title: 'Eliminar sección',
      message: `¿Seguro que deseas eliminar "${section.title}" (${section.section_key})? Esta acción la ocultará del sitio web.`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyRowId(section.id);
    try {
      await bffClient.deleteSiteSection(section.id);
      toast.success('Sección eliminada');
      await loadSections({ afterMutation: true });
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-header-copy">
          <h1 className="page-title">Mi Sitio Web</h1>
          <p className="page-subtitle">
            Administra las secciones dinámicas de tu sitio público (Portada, Nosotros, Contacto,
            FAQs) de forma independiente al Blog.
          </p>
        </div>
        <div className="row-xs row-wrap">
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={15} className={loading ? 'btn-spinner' : ''} />}
            onClick={() => void loadSections()}
            disabled={loading}
            title="Actualizar secciones"
            aria-label="Actualizar secciones"
          />
          {isPlatformAdmin && (
            <div className="action-menu-wrap" ref={blueprintMenuRef}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<FileJson size={15} />}
                onClick={() => setBlueprintMenuOpen((prev) => !prev)}
                disabled={loading}
                aria-expanded={blueprintMenuOpen}
                aria-haspopup="menu"
              >
                <span>Blueprint</span>
                <ChevronDown size={14} aria-hidden="true" />
              </Button>
              {blueprintMenuOpen && (
                <div className="action-menu-dropdown" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="action-menu-item"
                    onClick={() => {
                      setBlueprintMenuOpen(false);
                      openImportBlueprintDrawer();
                    }}
                  >
                    <Upload size={15} aria-hidden="true" />
                    <span className="action-menu-item-copy">
                      <span className="action-menu-item-title">Importar JSON</span>
                      <span className="action-menu-item-desc">
                        Cargar o sincronizar estructura
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="action-menu-item"
                    onClick={() => {
                      setBlueprintMenuOpen(false);
                      openExportBlueprintModal();
                    }}
                  >
                    <Download size={15} aria-hidden="true" />
                    <span className="action-menu-item-copy">
                      <span className="action-menu-item-title">Exportar JSON</span>
                      <span className="action-menu-item-desc">
                        Descargar sections.blueprint.json
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
          {canPublish && (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={15} />}
              onClick={openCreateSchema}
            >
              Nueva sección
            </Button>
          )}
        </div>
      </div>

      <PendingPublishBanner
        webhooks={webhooks}
        canPublish={canManageWebhooks}
        onFlushAll={() => bffClient.flushContentWebhooks()}
        onFlushed={() => void loadWebhooks()}
        scopeLabel="de tu sitio web"
      />

      <div className="content-tabs" role="tablist" aria-label="Secciones de Mi Sitio Web">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sections'}
          className={`content-tab ${tab === 'sections' ? 'is-active' : ''}`}
          onClick={() => setTab('sections')}
        >
          <Globe size={15} />
          <span>Secciones</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'design'}
          className={`content-tab ${tab === 'design' ? 'is-active' : ''}`}
          onClick={() => setTab('design')}
        >
          <Palette size={15} />
          <span>Diseño y SEO</span>
        </button>
        {canReadWebhooks && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'webhooks'}
            className={`content-tab ${tab === 'webhooks' ? 'is-active' : ''}`}
            onClick={() => setTab('webhooks')}
          >
            <Webhook size={15} />
            <span>Deploy Hooks (SSG)</span>
          </button>
        )}
      </div>

      {tab === 'design' ? (
        <SiteSettingsTab
          canPublish={canPublish}
          canWriteMediaContext={canWriteMediaContext}
          isPlatformAdmin={isPlatformAdmin}
          refreshSignal={settingsRefreshKey}
          onSaved={refreshWebhooksAfterMutation}
          onOpenImportBlueprint={isPlatformAdmin ? openImportBlueprintDrawer : undefined}
        />
      ) : tab === 'webhooks' && canReadWebhooks ? (
        <WebhooksTab
          webhooks={webhooks}
          loading={webhooksLoading}
          canWrite={canManageWebhooks}
          onRefresh={() => void loadWebhooks()}
        />
      ) : (
        <>
          <div className="row-between row-wrap gap-sm">
        <div className="row-xs row-wrap" role="tablist" aria-label="Filtrar secciones por estado">
          {(
            [
              { id: 'ALL', label: `Todas (${stats.total})` },
              { id: 'PUBLISHED', label: `Publicadas (${stats.published})` },
              { id: 'DRAFT', label: `Borradores (${stats.draft})` },
            ] as const
          ).map((tab) => (
            <Button
              key={tab.id}
              type="button"
              size="sm"
              variant={statusFilter === tab.id ? 'primary' : 'secondary'}
              onClick={() => setStatusFilter(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="sections-grid">
          {[1, 2, 3].map((n) => (
            <div key={n} className="section-card">
              <Skeleton variant="line-lg" />
              <Skeleton variant="line-sm" />
              <Skeleton variant="card" />
            </div>
          ))}
        </div>
      ) : visibleSections.length === 0 ? (
        <EmptyState
          icon={<Globe size={32} />}
          title={
            sections.length === 0
              ? 'Aún no hay secciones configuradas'
              : statusFilter === 'PUBLISHED'
                ? 'No hay secciones publicadas'
                : 'No hay borradores'
          }
          description={
            sections.length === 0
              ? 'Crea la primera sección dinámica de tu sitio web (como Portada, Sobre Nosotros o Contacto) usando una plantilla o campos personalizados.'
              : 'Cambia el filtro de estado para ver el resto de las secciones.'
          }
          action={
            sections.length === 0 && canPublish ? (
              <Button variant="primary" icon={<Plus size={16} />} onClick={openCreateSchema}>
                Crear primera sección
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="sections-grid">
          {visibleSections.map((section) => {
            const isBusy = busyRowId === section.id;
            const canEditContentForRow =
              canWrite && (canPublish || section.status === 'DRAFT');
            const canToggleStatusForRow =
              canPublish &&
              (section.status === 'DRAFT' || !section.is_structure_locked || isPlatformAdmin);
            const canDeleteForRow =
              canPublish && (!section.is_structure_locked || isPlatformAdmin);

            return (
              <article key={section.id} className="section-card">
                <div className="row-between row-wrap gap-xs">
                  <div className="row-xs min-w-0">
                    <h3 className="section-card-title truncate">{section.title}</h3>
                    {section.is_structure_locked && (
                      <span
                        className="section-lock-pill"
                        title="Estructura protegida por plataforma"
                      >
                        <Lock size={12} />
                        <span>Bloqueada</span>
                      </span>
                    )}
                  </div>
                  <StatusBadge
                    label={section.status === 'PUBLISHED' ? 'Publicada' : 'Borrador'}
                    tone={section.status === 'PUBLISHED' ? 'emerald' : 'amber'}
                  />
                </div>

                <div className="row-between row-wrap gap-xs">
                  <button
                    type="button"
                    className="section-key-copy-btn"
                    onClick={() => void handleCopyKey(section.section_key)}
                    title="Copiar clave para conectar en Astro"
                  >
                    <code>{section.section_key}</code>
                    {copiedKey === section.section_key ? (
                      <Check size={13} />
                    ) : (
                      <Copy size={13} />
                    )}
                  </button>
                  <span className="section-meta-pill">
                    <Layers size={13} />
                    <span>
                      {section.fields_schema.length}{' '}
                      {section.fields_schema.length === 1 ? 'campo' : 'campos'}
                    </span>
                  </span>
                </div>

                {section.description && (
                  <p className="section-card-desc">{section.description}</p>
                )}

                {canPublish && section.is_structure_locked && !isPlatformAdmin && (
                  <p className="text-xs text-muted">
                    Sección protegida para el sitio público: puedes editar y publicar contenido,
                    pero solo plataforma puede despublicarla o eliminarla.
                  </p>
                )}

                <div className="section-card-footer">
                  <span className="text-muted text-xs">
                    Actualizada {formatDateTime(section.updated_at)}
                  </span>

                  <div className="row-xs row-wrap">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      icon={<Edit3 size={14} />}
                      disabled={isBusy}
                      onClick={() => openEditContent(section)}
                    >
                      {canEditContentForRow ? 'Editar contenido' : 'Ver contenido'}
                    </Button>

                    {canPublish && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Sliders size={14} />}
                        disabled={isBusy}
                        onClick={() => openEditSchema(section)}
                      >
                        Configurar campos
                      </Button>
                    )}

                    {canToggleStatusForRow && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={
                          section.status === 'PUBLISHED' ? (
                            <Undo2 size={14} />
                          ) : (
                            <Send size={14} />
                          )
                        }
                        isLoading={isBusy}
                        disabled={busyRowId !== null}
                        onClick={() => void handleToggleStatus(section)}
                      >
                        {section.status === 'PUBLISHED' ? 'Despublicar' : 'Publicar'}
                      </Button>
                    )}

                    {canDeleteForRow && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 size={14} />}
                        disabled={busyRowId !== null}
                        onClick={() => void handleDelete(section)}
                        aria-label={`Eliminar ${section.title}`}
                      />
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}
