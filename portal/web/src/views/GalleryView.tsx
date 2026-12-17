import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Images,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { can } from '../auth/permissions';
import { WebhooksTab } from '../components/content/WebhooksTab';
import { GalleryEditorDrawer } from '../components/gallery/GalleryEditorDrawer';
import { PendingPublishBanner } from '../components/shared/PendingPublishBanner';
import type { AuthUser, Gallery, GalleryStatus, PublishWebhook } from '../types/api';
import {
  Button,
  EmptyState,
  Skeleton,
  StatusBadge,
  useDrawer,
  useModal,
  useToast,
} from '../ui';
import { sanitizeImageUrl } from '../utils/url';

export interface GalleryViewProps {
  user: AuthUser;
}

type GalleryTab = 'galleries' | 'webhooks';
type StatusFilter = 'ALL' | GalleryStatus;

export function GalleryView({ user }: GalleryViewProps) {
  const { toast } = useToast();
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const drawerDirtyRef = useRef(false);

  const canWrite = can(user, 'content:gallery:write');
  const canPublish = can(user, 'content:gallery:publish');
  const canReadWebhooks = can(user, 'content:webhooks:read');
  const canWriteWebhooks = can(user, 'content:webhooks:write');

  const [tab, setTab] = useState<GalleryTab>('galleries');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [galleries, setGalleries] = useState<Gallery[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [copiedSlugId, setCopiedSlugId] = useState<string | null>(null);
  const [brokenCoverIds, setBrokenCoverIds] = useState<Record<string, boolean>>({});

  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);

  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const loadGalleries = useCallback(async () => {
    setLoading(true);
    try {
      const data = await bffClient.listGalleries();
      setGalleries(data);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las galerías.');
      }
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadWebhooks = useCallback(
    async (silent = false) => {
      if (!canReadWebhooks) return;
      if (!silent) setWebhooksLoading(true);
      try {
        const data = await bffClient.listContentWebhooks();
        setWebhooks(data);
      } catch (err) {
        if (!silent && !(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudieron cargar los Deploy Hooks.',
          );
        }
      } finally {
        if (!silent) setWebhooksLoading(false);
      }
    },
    [canReadWebhooks, toast],
  );

  const refreshWebhooksAfterMutation = useCallback(() => {
    if (!canReadWebhooks) return;
    void loadWebhooks(true);
    const t1 = window.setTimeout(() => void loadWebhooks(true), 450);
    const t2 = window.setTimeout(() => void loadWebhooks(true), 1400);
    timersRef.current.push(t1, t2);
  }, [canReadWebhooks, loadWebhooks]);

  useEffect(() => {
    void loadGalleries();
    if (canReadWebhooks) {
      void loadWebhooks();
    }
  }, [loadGalleries, loadWebhooks, canReadWebhooks]);

  const filteredGalleries = useMemo(() => {
    if (statusFilter === 'ALL') return galleries;
    return galleries.filter((g) => g.status === statusFilter);
  }, [galleries, statusFilter]);

  const handleOpenEditor = (gallery?: Gallery) => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: gallery ? gallery.title : 'Nueva galería',
      subtitle: gallery ? `Slug: ${gallery.slug}` : 'Crea un álbum fotográfico en borrador',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <GalleryEditorDrawer
          user={user}
          galleryId={gallery?.id}
          onDirtyChange={(dirty) => {
            drawerDirtyRef.current = dirty;
          }}
          onSaved={() => {
            void loadGalleries();
            refreshWebhooksAfterMutation();
          }}
          onClose={() => {
            drawerDirtyRef.current = false;
            closeDrawer(true);
          }}
        />
      ),
    });
  };

  const handleToggleStatus = async (gallery: Gallery) => {
    if (!canPublish || busyRowId) return;
    const nextStatus: GalleryStatus = gallery.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    setBusyRowId(gallery.id);
    try {
      await bffClient.updateGalleryStatus(gallery.id, nextStatus);
      toast.success(
        nextStatus === 'PUBLISHED'
          ? 'Galería publicada correctamente.'
          : 'Galería pasada a borrador.',
      );
      await loadGalleries();
      refreshWebhooksAfterMutation();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (gallery: Gallery) => {
    if (!canPublish || busyRowId) return;
    const ok = await confirm({
      title: 'Eliminar galería',
      message: `¿Seguro que deseas eliminar la galería "${gallery.title}"? Las imágenes originales se mantendrán en tu Biblioteca de Medios.`,
      variant: 'danger',
      confirmLabel: 'Eliminar galería',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyRowId(gallery.id);
    try {
      await bffClient.deleteGallery(gallery.id);
      toast.success('Galería eliminada.');
      await loadGalleries();
      refreshWebhooksAfterMutation();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar la galería.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleCopySlug = async (gallery: Gallery) => {
    try {
      await navigator.clipboard.writeText(gallery.slug);
      setCopiedSlugId(gallery.id);
      toast.success('Slug copiado al portapapeles.');
      const t = window.setTimeout(() => {
        setCopiedSlugId((curr) => (curr === gallery.id ? null : curr));
      }, 1800);
      timersRef.current.push(t);
    } catch {
      toast.error('No se pudo copiar el slug.');
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Galería</h1>
          <p className="page-subtitle">
            Administra álbumes fotográficos públicos, orden de imágenes y despliegues de tu sitio.
          </p>
        </div>
        <div className="page-actions row-wrap">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={15} />}
            onClick={() => {
              void loadGalleries();
              if (canReadWebhooks) void loadWebhooks();
            }}
            disabled={loading}
          >
            Actualizar
          </Button>
          {canWrite && (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={15} />}
              onClick={() => handleOpenEditor()}
            >
              Nueva galería
            </Button>
          )}
        </div>
      </div>

      {canReadWebhooks && (
        <PendingPublishBanner
          webhooks={webhooks}
          canPublish={canWriteWebhooks}
          scopeLabel="de contenido"
          onFlushAll={() => bffClient.flushContentWebhooks()}
          onFlushed={() => void loadWebhooks(true)}
        />
      )}

      {canReadWebhooks && (
        <div className="content-tabs" role="tablist" aria-label="Secciones de Galería">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'galleries'}
            className={`content-tab ${tab === 'galleries' ? 'is-active' : ''}`}
            onClick={() => setTab('galleries')}
          >
            <Images size={15} />
            <span>Galerías ({galleries.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'webhooks'}
            className={`content-tab ${tab === 'webhooks' ? 'is-active' : ''}`}
            onClick={() => setTab('webhooks')}
          >
            <Webhook size={15} />
            <span>Deploy Hooks ({webhooks.length})</span>
          </button>
        </div>
      )}

      {tab === 'webhooks' && canReadWebhooks ? (
        <WebhooksTab
          webhooks={webhooks}
          loading={webhooksLoading}
          canWrite={canWriteWebhooks}
          onRefresh={() => void loadWebhooks()}
        />
      ) : (
        <div className="stack-md">
          <div className="row-between row-wrap">
            <div className="row-xs row-wrap" role="group" aria-label="Filtrar por estado">
              {(
                [
                  { id: 'ALL', label: `Todas (${galleries.length})` },
                  {
                    id: 'PUBLISHED',
                    label: `Publicadas (${galleries.filter((g) => g.status === 'PUBLISHED').length})`,
                  },
                  {
                    id: 'DRAFT',
                    label: `Borradores (${galleries.filter((g) => g.status === 'DRAFT').length})`,
                  },
                ] as const
              ).map((f) => (
                <Button
                  key={f.id}
                  type="button"
                  size="sm"
                  variant={statusFilter === f.id ? 'primary' : 'secondary'}
                  onClick={() => setStatusFilter(f.id)}
                >
                  {f.label}
                </Button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="gallery-grid">
              {[1, 2, 3].map((k) => (
                <div key={k} className="card stack-sm">
                  <Skeleton variant="line-lg" />
                  <Skeleton variant="line" />
                  <Skeleton variant="line-sm" />
                </div>
              ))}
            </div>
          ) : filteredGalleries.length === 0 ? (
            <EmptyState
              icon={<Images size={32} />}
              title={
                statusFilter === 'ALL'
                  ? 'Aún no tienes galerías'
                  : 'No hay galerías en este estado'
              }
              description={
                statusFilter === 'ALL'
                  ? 'Crea tu primer álbum fotográfico para mostrarlo en tu sitio web.'
                  : 'Cambia el filtro para ver otras galerías.'
              }
              action={
                statusFilter === 'ALL' && canWrite ? (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus size={15} />}
                    onClick={() => handleOpenEditor()}
                  >
                    Nueva galería
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="gallery-grid">
              {filteredGalleries.map((gallery) => {
                const safeCover = sanitizeImageUrl(gallery.cover_image_url);
                const coverBroken = brokenCoverIds[gallery.id];
                const isBusy = busyRowId === gallery.id;
                const isPublished = gallery.status === 'PUBLISHED';
                const canEditThis = canWrite && (!isPublished || canPublish);

                return (
                  <article key={gallery.id} className="gallery-card">
                    <div className="gallery-card-cover">
                      {safeCover && !coverBroken ? (
                        <img
                          src={safeCover}
                          alt={gallery.title}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          onError={() =>
                            setBrokenCoverIds((prev) => ({ ...prev, [gallery.id]: true }))
                          }
                        />
                      ) : (
                        <div className="gallery-card-cover-placeholder">
                          <ImageIcon size={26} />
                          <span>Sin portada</span>
                        </div>
                      )}
                    </div>

                    <div className="gallery-card-body">
                      <div className="gallery-card-meta">
                        <StatusBadge
                          label={isPublished ? 'Publicada' : 'Borrador'}
                          tone={isPublished ? 'emerald' : 'amber'}
                        />
                        <span className="text-xs text-muted">
                          {gallery.items_count}{' '}
                          {gallery.items_count === 1 ? 'imagen' : 'imágenes'}
                        </span>
                      </div>

                      <div className="stack-2xs min-w-0">
                        <h3 className="text-base font-semibold truncate">{gallery.title}</h3>
                        {gallery.description && (
                          <p className="text-xs text-secondary">{gallery.description}</p>
                        )}
                      </div>

                      <div>
                        <button
                          type="button"
                          className="gallery-slug-pill"
                          onClick={() => void handleCopySlug(gallery)}
                          title="Copiar slug para Astro"
                        >
                          <span className="gallery-slug-text">{gallery.slug}</span>
                          {copiedSlugId === gallery.id ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="gallery-card-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Pencil size={14} />}
                        onClick={() => handleOpenEditor(gallery)}
                        disabled={isBusy}
                      >
                        {canEditThis ? 'Editar' : 'Ver'}
                      </Button>

                      {canPublish && (
                        <div className="row-xs">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            icon={isPublished ? <EyeOff size={14} /> : <Eye size={14} />}
                            isLoading={isBusy}
                            disabled={Boolean(busyRowId)}
                            onClick={() => void handleToggleStatus(gallery)}
                          >
                            {isPublished ? 'Despublicar' : 'Publicar'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 size={14} />}
                            aria-label={`Eliminar galería ${gallery.title}`}
                            disabled={Boolean(busyRowId)}
                            onClick={() => void handleDelete(gallery)}
                          />
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
