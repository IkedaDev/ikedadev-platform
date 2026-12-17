import {
  Calendar,
  Check,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Images,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Star,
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
  Input,
  Select,
  Skeleton,
  StatusBadge,
  useModal,
  useToast,
} from '../ui';
import { sanitizeImageUrl } from '../utils/url';

export interface GalleryViewProps {
  user: AuthUser;
}

type GalleryTab = 'galleries' | 'webhooks';
type StatusFilter = 'ALL' | GalleryStatus;

function formatEventDate(isoDate: string | null): string | null {
  if (!isoDate) return null;
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const [y, m, d] = parts;
  return `${d}/${m}/${y}`;
}

export function GalleryView({ user }: GalleryViewProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const editorDirtyRef = useRef(false);

  const canWrite = can(user, 'content:gallery:write');
  const canPublish = can(user, 'content:gallery:publish');
  const canReadWebhooks = can(user, 'content:webhooks:read');
  const canWriteWebhooks = can(user, 'content:webhooks:write');

  const [activeGalleryId, setActiveGalleryId] = useState<string | 'new' | null>(null);
  const [tab, setTab] = useState<GalleryTab>('galleries');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [featuredOnly, setFeaturedOnly] = useState(false);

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

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const g of galleries) {
      if (g.category && g.category.trim()) {
        set.add(g.category.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [galleries]);

  const filteredGalleries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return galleries.filter((g) => {
      if (statusFilter !== 'ALL' && g.status !== statusFilter) return false;
      if (featuredOnly && !g.is_featured) return false;
      if (categoryFilter && (g.category ?? '').trim() !== categoryFilter) return false;
      if (q) {
        const haystack = [
          g.title,
          g.slug,
          g.description ?? '',
          g.category ?? '',
          g.location ?? '',
          g.credit ?? '',
          ...(g.tags ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [galleries, statusFilter, featuredOnly, categoryFilter, searchQuery]);

  const hasActiveFilters =
    statusFilter !== 'ALL' || Boolean(searchQuery.trim()) || Boolean(categoryFilter) || featuredOnly;

  const handleOpenEditor = (gallery?: Gallery) => {
    editorDirtyRef.current = false;
    setActiveGalleryId(gallery ? gallery.id : 'new');
  };

  const handleCloseEditor = async () => {
    if (editorDirtyRef.current) {
      const ok = await confirm({
        title: 'Cambios sin guardar',
        message: 'Tienes cambios sin guardar en esta galería. ¿Deseas salir y descartarlos?',
        variant: 'danger',
        confirmLabel: 'Salir sin guardar',
        cancelLabel: 'Seguir editando',
      });
      if (!ok) return;
    }
    editorDirtyRef.current = false;
    setActiveGalleryId(null);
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

  if (activeGalleryId !== null) {
    return (
      <GalleryEditorDrawer
        user={user}
        galleryId={activeGalleryId === 'new' ? undefined : activeGalleryId}
        onDirtyChange={(dirty) => {
          editorDirtyRef.current = dirty;
        }}
        onSaved={() => {
          void loadGalleries();
          refreshWebhooksAfterMutation();
        }}
        onClose={() => void handleCloseEditor()}
      />
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Galería</h1>
          <p className="page-subtitle">
            Administra álbumes fotográficos públicos, categorías, eventos, portada y despliegues de tu sitio.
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
          <div className="gallery-filters-bar">
            <div className="gallery-search-box">
              <Input
                placeholder="Buscar por título, slug, categoría o etiqueta..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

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

            {categories.length > 0 && (
              <div className="gallery-category-select">
                <Select
                  aria-label="Filtrar por categoría"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                >
                  <option value="">Todas las categorías</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            <Button
              type="button"
              size="sm"
              variant={featuredOnly ? 'primary' : 'secondary'}
              icon={<Star size={14} />}
              onClick={() => setFeaturedOnly((prev) => !prev)}
            >
              Solo destacadas
            </Button>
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
                hasActiveFilters
                  ? 'No hay galerías que coincidan con los filtros'
                  : 'Aún no tienes galerías'
              }
              description={
                hasActiveFilters
                  ? 'Prueba limpiando la búsqueda o cambiando los filtros seleccionados.'
                  : 'Crea tu primer álbum fotográfico para mostrarlo en tu sitio web.'
              }
              action={
                hasActiveFilters ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setStatusFilter('ALL');
                      setSearchQuery('');
                      setCategoryFilter('');
                      setFeaturedOnly(false);
                    }}
                  >
                    Limpiar filtros
                  </Button>
                ) : canWrite ? (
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
                const formattedDate = formatEventDate(gallery.event_date);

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
                      {gallery.is_featured && (
                        <span className="gallery-featured-badge">
                          <Star size={12} />
                          Destacada
                        </span>
                      )}
                    </div>

                    <div className="gallery-card-body">
                      <div className="gallery-card-meta">
                        <div className="row-xs row-wrap">
                          <StatusBadge
                            label={isPublished ? 'Publicada' : 'Borrador'}
                            tone={isPublished ? 'emerald' : 'amber'}
                          />
                          {gallery.category && (
                            <StatusBadge label={gallery.category} tone="gray" />
                          )}
                        </div>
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

                      {(formattedDate || gallery.location) && (
                        <div className="gallery-card-details">
                          {formattedDate && (
                            <span className="gallery-card-detail-item">
                              <Calendar size={12} />
                              {formattedDate}
                            </span>
                          )}
                          {gallery.location && (
                            <span className="gallery-card-detail-item">
                              <MapPin size={12} />
                              <span className="truncate">{gallery.location}</span>
                            </span>
                          )}
                        </div>
                      )}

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
