import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Pencil,
  Plus,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import { can } from '../../auth/permissions';
import type {
  AuthUser,
  Gallery,
  GalleryItem,
  GalleryItemMetadata,
  GallerySeo,
  GalleryStatus,
} from '../../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Skeleton,
  StatusBadge,
  Textarea,
  useModal,
  useToast,
} from '../../ui';
import { sanitizeImageUrl } from '../../utils/url';
import { useMediaPicker } from '../shared/MediaPickerModal';
import { MediaDropzone } from '../shared/MediaDropzone';
import { filterDroppedFiles, uploadPreparedMediaFile } from '../../utils/mediaUpload';

export interface GalleryEditorDrawerProps {
  user: AuthUser;
  galleryId?: string;
  onSaved: () => void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function slugifyTitle(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function readMetaString(
  metadata: GalleryItemMetadata | undefined,
  key: 'credit' | 'location',
): string {
  const val = metadata?.[key];
  return typeof val === 'string' ? val : '';
}

export function GalleryEditorDrawer({
  user,
  galleryId,
  onSaved,
  onClose,
  onDirtyChange,
}: GalleryEditorDrawerProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const { openMediaPicker } = useMediaPicker();

  const canPublish = can(user, 'content:gallery:publish');
  const canWrite = can(user, 'content:gallery:write');
  const canUploadMedia = can(user, 'media:write');

  const [loading, setLoading] = useState(Boolean(galleryId));
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [items, setItems] = useState<GalleryItem[]>([]);

  // Album fields
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [coverImageUrl, setCoverImageUrl] = useState('');
  const [coverBroken, setCoverBroken] = useState(false);
  const [displayOrder, setDisplayOrder] = useState('0');
  const [eventDate, setEventDate] = useState('');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [location, setLocation] = useState('');
  const [credit, setCredit] = useState('');
  const [isFeatured, setIsFeatured] = useState(false);

  // SEO fields
  const [seoOpen, setSeoOpen] = useState(false);
  const [metaTitle, setMetaTitle] = useState('');
  const [metaDescription, setMetaDescription] = useState('');
  const [ogImageUrl, setOgImageUrl] = useState('');
  const [canonicalUrl, setCanonicalUrl] = useState('');
  const [noindex, setNoindex] = useState(false);

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const [itemBusyId, setItemBusyId] = useState<string | null>(null);
  const [addingItem, setAddingItem] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingOg, setUploadingOg] = useState(false);

  // Inline item editor
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemTitle, setEditItemTitle] = useState('');
  const [editItemCaption, setEditItemCaption] = useState('');
  const [editItemAlt, setEditItemAlt] = useState('');
  const [editItemCredit, setEditItemCredit] = useState('');
  const [editItemLocation, setEditItemLocation] = useState('');
  const [brokenItemIds, setBrokenItemIds] = useState<Record<string, boolean>>({});

  const isPublished = gallery?.status === 'PUBLISHED';
  const isReadOnly = !canWrite || (isPublished && !canPublish);

  useEffect(() => {
    onDirtyChange?.(dirty && !isReadOnly);
  }, [dirty, isReadOnly, onDirtyChange]);

  const hydrateFromGallery = useCallback((data: Gallery) => {
    setGallery(data);
    setTitle(data.title);
    setSlug(data.slug);
    setSlugTouched(true);
    setDescription(data.description ?? '');
    setCoverImageUrl(data.cover_image_url ?? '');
    setCoverBroken(false);
    setDisplayOrder(String(data.display_order ?? 0));
    setEventDate(data.event_date ?? '');
    setCategory(data.category ?? '');
    setTags(Array.isArray(data.tags) ? data.tags : []);
    setLocation(data.location ?? '');
    setCredit(data.credit ?? '');
    setIsFeatured(Boolean(data.is_featured));
    setMetaTitle(data.seo?.meta_title ?? '');
    setMetaDescription(data.seo?.meta_description ?? '');
    setOgImageUrl(data.seo?.og_image_url ?? '');
    setCanonicalUrl(data.seo?.canonical_url ?? '');
    setNoindex(Boolean(data.seo?.noindex));
    setItems(data.items ?? []);
    setDirty(false);
  }, []);

  const loadGallery = useCallback(async () => {
    if (!galleryId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await bffClient.getGallery(galleryId);
      hydrateFromGallery(data);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cargar la galería.');
      }
      onClose();
    } finally {
      setLoading(false);
    }
  }, [galleryId, hydrateFromGallery, onClose, toast]);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!slugTouched) {
      setSlug(slugifyTitle(value));
    }
    setDirty(true);
  };

  const handleAddTag = () => {
    const cleaned = tagInput.trim().toLowerCase().slice(0, 50);
    if (!cleaned) return;
    if (tags.length >= 20) {
      toast.info('Puedes agregar hasta 20 etiquetas por álbum.');
      return;
    }
    if (!tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned]);
      setDirty(true);
    }
    setTagInput('');
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      handleAddTag();
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
    setDirty(true);
  };

  const handlePickCover = () => {
    if (isReadOnly) return;
    openMediaPicker({
      context: 'content',
      title: 'Seleccionar imagen de portada',
      allowUpload: canUploadMedia,
      onSelect: (url) => {
        setCoverImageUrl(url);
        setCoverBroken(false);
        setDirty(true);
      },
    });
  };

  const handlePickOgImage = () => {
    if (isReadOnly) return;
    openMediaPicker({
      context: 'content',
      title: 'Seleccionar imagen Open Graph (SEO)',
      allowUpload: canUploadMedia,
      onSelect: (url) => {
        setOgImageUrl(url);
        setDirty(true);
      },
    });
  };

  const handleSaveGallery = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isReadOnly || saving) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error('El título de la galería es obligatorio.');
      return;
    }

    const trimmedCover = coverImageUrl.trim();
    if (trimmedCover && !sanitizeImageUrl(trimmedCover)) {
      toast.error('La URL de portada debe ser una URL HTTPS válida.');
      return;
    }

    const trimmedOg = ogImageUrl.trim();
    if (trimmedOg && !sanitizeImageUrl(trimmedOg)) {
      toast.error('La URL de imagen OG debe ser una URL HTTPS válida.');
      return;
    }

    const trimmedCanonical = canonicalUrl.trim();
    if (trimmedCanonical && !sanitizeImageUrl(trimmedCanonical)) {
      toast.error('La URL canónica debe ser una URL HTTPS válida.');
      return;
    }

    const parsedOrder = Number.parseInt(displayOrder, 10);
    const safeOrder = Number.isFinite(parsedOrder) ? parsedOrder : 0;

    const seoPayload: GallerySeo = {
      meta_title: metaTitle.trim() || null,
      meta_description: metaDescription.trim() || null,
      og_image_url: trimmedOg || null,
      canonical_url: trimmedCanonical || null,
      noindex,
    };

    const sharedPayload = {
      title: trimmedTitle,
      slug: slug.trim() || undefined,
      description: description.trim() ? description.trim() : null,
      cover_image_url: trimmedCover ? trimmedCover : null,
      display_order: safeOrder,
      event_date: eventDate.trim() ? eventDate.trim() : null,
      category: category.trim() ? category.trim() : null,
      tags,
      location: location.trim() ? location.trim() : null,
      credit: credit.trim() ? credit.trim() : null,
      is_featured: isFeatured,
      seo: seoPayload,
    };

    setSaving(true);
    try {
      if (gallery) {
        const updated = await bffClient.updateGallery(gallery.id, sharedPayload);
        setGallery(updated);
        setSlug(updated.slug);
        setItems(updated.items ?? items);
        setDirty(false);
        onDirtyChange?.(false);
        toast.success('Galería actualizada correctamente.');
        onSaved();
      } else {
        const created = await bffClient.createGallery(sharedPayload);
        setGallery(created);
        setSlug(created.slug);
        setSlugTouched(true);
        setItems(created.items ?? []);
        setDirty(false);
        onDirtyChange?.(false);
        toast.success('Galería creada en borrador. Ya puedes agregar imágenes.');
        onSaved();
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar la galería.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!gallery || !canPublish || statusBusy) return;
    const nextStatus: GalleryStatus = gallery.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    setStatusBusy(true);
    try {
      const updated = await bffClient.updateGalleryStatus(gallery.id, nextStatus);
      setGallery(updated);
      toast.success(
        nextStatus === 'PUBLISHED'
          ? 'Galería publicada correctamente.'
          : 'Galería pasada a borrador.',
      );
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
      }
    } finally {
      setStatusBusy(false);
    }
  };

  const canDropMedia = !isReadOnly && canUploadMedia;

  const handleDropCover = async (files: File[]) => {
    if (!canDropMedia || saving || uploadingCover) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canDropMedia,
      isUploading: uploadingCover,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('La portada acepta 1 sola imagen; se subirá la primera imagen válida.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'Archivo no válido.');
      return;
    }

    setUploadingCover(true);
    try {
      const { asset } = await uploadPreparedMediaFile(filtered.accepted[0], 'content');
      setCoverImageUrl(asset.public_url);
      setCoverBroken(false);
      setDirty(true);
      toast.success('Portada del álbum subida correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la portada.');
      }
    } finally {
      setUploadingCover(false);
    }
  };

  const handleDropOgImage = async (files: File[]) => {
    if (!canDropMedia || saving || uploadingOg) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canDropMedia,
      isUploading: uploadingOg,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('La imagen Open Graph acepta 1 sola imagen; se subirá la primera imagen válida.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'Archivo no válido.');
      return;
    }

    setUploadingOg(true);
    try {
      const { asset } = await uploadPreparedMediaFile(filtered.accepted[0], 'content');
      setOgImageUrl(asset.public_url);
      setDirty(true);
      toast.success('Imagen Open Graph subida correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la imagen Open Graph.');
      }
    } finally {
      setUploadingOg(false);
    }
  };

  const handleDropAlbumItems = async (files: File[]) => {
    if (!gallery || !canDropMedia || addingItem || reordering) return;
    const filtered = filterDroppedFiles(files, {
      multiple: true,
      maxFiles: 50,
      disabled: !canDropMedia,
      isUploading: addingItem,
    });
    if (filtered.ignoredExtraCount > 0) {
      toast.info('Se subirán las primeras 50 imágenes del lote.');
    }
    if (filtered.accepted.length === 0) {
      toast.error(filtered.rejected[0]?.reason ?? 'No se detectaron imágenes válidas.');
      return;
    }

    setAddingItem(true);
    const failures: string[] = filtered.rejected.map((r) => r.reason);
    const uploadedPayload: Array<{
      image_url: string;
      title: string | null;
      alt_text: string | null;
    }> = [];

    try {
      for (const file of filtered.accepted) {
        try {
          const { asset } = await uploadPreparedMediaFile(file, 'content');
          uploadedPayload.push({
            image_url: asset.public_url,
            title: asset.file_name.replace(/\.[^.]+$/, '') || null,
            alt_text: asset.alt_text ?? null,
          });
        } catch (err) {
          if (!(err instanceof BffApiError && err.notified)) {
            failures.push(err instanceof Error ? err.message : `${file.name}: error al subir.`);
          } else {
            failures.push(err.message);
          }
        }
      }

      if (uploadedPayload.length > 0) {
        const added = await bffClient.addGalleryItemsBatch(gallery.id, uploadedPayload);
        setItems((prev) => [...prev, ...added]);
        if (!coverImageUrl.trim() && added.length > 0) {
          setCoverImageUrl(added[0].image_url);
          setCoverBroken(false);
          setGallery((prev) =>
            prev ? { ...prev, cover_image_url: added[0].image_url } : prev,
          );
        }
        if (failures.length === 0) {
          toast.success(
            added.length === 1
              ? '1 imagen subida y agregada a la galería.'
              : `${added.length} imágenes subidas y agregadas a la galería.`,
          );
        } else {
          toast.info(
            `Se agregaron ${added.length} imagen(es) y ${failures.length} fallaron: ${failures[0]}`,
          );
        }
        onSaved();
      } else if (failures.length > 0) {
        toast.error(failures[0]);
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudieron agregar las imágenes al álbum.',
        );
      }
    } finally {
      setAddingItem(false);
    }
  };

  const handleAddImages = () => {
    if (!gallery || isReadOnly || addingItem) return;
    openMediaPicker({
      context: 'content',
      title: 'Agregar imágenes a la galería',
      allowUpload: canUploadMedia,
      multiple: true,
      onSelectMultiple: (selected) => {
        if (selected.length === 0) return;
        void (async () => {
          setAddingItem(true);
          try {
            const payload = selected.map((entry) => ({
              image_url: entry.url,
              title: entry.asset?.file_name?.replace(/\.[^.]+$/, '') ?? null,
              alt_text: entry.asset?.alt_text ?? null,
            }));
            const added = await bffClient.addGalleryItemsBatch(gallery.id, payload);
            setItems((prev) => [...prev, ...added]);
            if (!coverImageUrl.trim() && added.length > 0) {
              setCoverImageUrl(added[0].image_url);
              setCoverBroken(false);
              setGallery((prev) =>
                prev ? { ...prev, cover_image_url: added[0].image_url } : prev,
              );
            }
            toast.success(
              added.length === 1
                ? '1 imagen agregada a la galería.'
                : `${added.length} imágenes agregadas a la galería.`,
            );
            onSaved();
          } catch (err) {
            if (!(err instanceof BffApiError && err.notified)) {
              toast.error(
                err instanceof Error ? err.message : 'No se pudieron agregar las imágenes.',
              );
            }
          } finally {
            setAddingItem(false);
          }
        })();
      },
    });
  };

  const handleUseAsCover = async (item: GalleryItem) => {
    if (!gallery || isReadOnly || itemBusyId) return;
    setItemBusyId(item.id);
    try {
      const updated = await bffClient.updateGallery(gallery.id, {
        cover_image_url: item.image_url,
      });
      setGallery(updated);
      setCoverImageUrl(updated.cover_image_url ?? item.image_url);
      setCoverBroken(false);
      toast.success('Portada del álbum actualizada.');
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo actualizar la portada.');
      }
    } finally {
      setItemBusyId(null);
    }
  };

  const startEditItem = (item: GalleryItem) => {
    setEditingItemId(item.id);
    setEditItemTitle(item.title ?? '');
    setEditItemCaption(item.caption ?? '');
    setEditItemAlt(item.alt_text ?? '');
    setEditItemCredit(readMetaString(item.metadata, 'credit'));
    setEditItemLocation(readMetaString(item.metadata, 'location'));
  };

  const handleSaveItemEdit = async (item: GalleryItem) => {
    if (!gallery || isReadOnly || itemBusyId) return;
    setItemBusyId(item.id);
    try {
      const mergedMetadata: GalleryItemMetadata = { ...(item.metadata ?? {}) };
      const trimmedCredit = editItemCredit.trim();
      const trimmedLocation = editItemLocation.trim();
      if (trimmedCredit) {
        mergedMetadata.credit = trimmedCredit;
      } else {
        delete mergedMetadata.credit;
      }
      if (trimmedLocation) {
        mergedMetadata.location = trimmedLocation;
      } else {
        delete mergedMetadata.location;
      }

      const updated = await bffClient.updateGalleryItem(gallery.id, item.id, {
        title: editItemTitle.trim() ? editItemTitle.trim() : null,
        caption: editItemCaption.trim() ? editItemCaption.trim() : null,
        alt_text: editItemAlt.trim() ? editItemAlt.trim() : null,
        metadata: mergedMetadata,
      });
      setItems((prev) => prev.map((it) => (it.id === item.id ? updated : it)));
      setEditingItemId(null);
      toast.success('Imagen actualizada.');
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo actualizar la imagen.');
      }
    } finally {
      setItemBusyId(null);
    }
  };

  const handleMoveItem = async (index: number, direction: -1 | 1) => {
    if (!gallery || isReadOnly || reordering) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= items.length) return;

    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);

    setReordering(true);
    try {
      const reordered = await bffClient.reorderGalleryItems(
        gallery.id,
        next.map((it) => it.id),
      );
      setItems(reordered);
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo reordenar la galería.');
      }
    } finally {
      setReordering(false);
    }
  };

  const handleRemoveItem = async (item: GalleryItem) => {
    if (!gallery || isReadOnly || itemBusyId) return;
    const ok = await confirm({
      title: 'Quitar imagen',
      message:
        '¿Deseas quitar esta imagen de la galería? El archivo original permanecerá en tu Biblioteca de Medios.',
      variant: 'danger',
      confirmLabel: 'Quitar imagen',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setItemBusyId(item.id);
    try {
      await bffClient.deleteGalleryItem(gallery.id, item.id);
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      if (editingItemId === item.id) setEditingItemId(null);
      toast.success('Imagen quitada de la galería.');
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo quitar la imagen.');
      }
    } finally {
      setItemBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className="editor-workspace stack-md">
        <Skeleton variant="line-lg" />
        <Skeleton variant="line" />
        <Skeleton variant="card" />
      </div>
    );
  }

  const safeCover = sanitizeImageUrl(coverImageUrl);

  return (
    <form className="editor-workspace" onSubmit={handleSaveGallery}>
      {/* Sticky Workspace Header */}
      <div className="editor-workspace-bar">
        <div className="editor-workspace-bar-left">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<ArrowLeft size={15} />}
            onClick={onClose}
            disabled={saving || statusBusy}
          >
            Volver a Galería
          </Button>
          <div className="editor-workspace-heading">
            <h1 className="editor-workspace-title truncate">
              {title.trim() || (gallery ? gallery.title : 'Nueva galería')}
            </h1>
            <div className="row-xs row-wrap">
              {gallery ? (
                <StatusBadge
                  label={gallery.status === 'PUBLISHED' ? 'Publicada' : 'Borrador'}
                  tone={gallery.status === 'PUBLISHED' ? 'emerald' : 'amber'}
                />
              ) : (
                <StatusBadge label="Borrador nuevo" tone="gray" />
              )}
              {dirty && !isReadOnly && (
                <span className="editor-unsaved-badge">Cambios sin guardar</span>
              )}
            </div>
          </div>
        </div>

        <div className="editor-workspace-bar-actions">
          {gallery && canPublish && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={isPublished ? <EyeOff size={14} /> : <Eye size={14} />}
              isLoading={statusBusy}
              disabled={saving || statusBusy}
              onClick={() => void handleToggleStatus()}
            >
              {isPublished ? 'Despublicar' : 'Publicar'}
            </Button>
          )}
          {!isReadOnly && (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Save size={14} />}
              isLoading={saving}
              disabled={saving || statusBusy || !title.trim()}
            >
              {gallery ? 'Guardar cambios' : 'Crear galería'}
            </Button>
          )}
        </div>
      </div>

      {isReadOnly && (
        <div className="alert-banner alert-banner-info" role="status">
          <div className="alert-banner-body">
            Esta galería está <strong>Publicada</strong> y solo un usuario con permiso de
            publicación puede modificarla o editar sus imágenes.
          </div>
        </div>
      )}

      {/* 2-Column Workspace */}
      <div className="editor-workspace-grid">
        {/* Main Column: Album Essentials + Full-Width Photo Grid */}
        <div className="editor-workspace-main stack-lg">
          <section className="editor-workspace-card stack-md">
            <h2 className="text-base font-semibold">Información principal</h2>
            <Input
              label="Título del álbum"
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              placeholder="Ej. Acto Fiestas Patrias 2026"
              required
              disabled={isReadOnly || saving}
            />
            <Textarea
              label="Descripción"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
              placeholder="Breve descripción del álbum que se mostrará en tu sitio web..."
              rows={3}
              disabled={isReadOnly || saving}
            />
          </section>

          <MediaDropzone
            variant="overlay"
            multiple
            disabled={!gallery || !canDropMedia || reordering}
            isUploading={addingItem}
            uploadingLabel="Optimizando y agregando imágenes al álbum..."
            overlayLabel="Suelta imágenes aquí para agregarlas al álbum"
            onFilesSelected={(files) => {
              void handleDropAlbumItems(files);
            }}
          >
            <section className="editor-workspace-card stack-md">
            <div className="row-between row-wrap gap-sm">
              <div className="stack-2xs">
                <h2 className="text-base font-semibold">Imágenes del álbum ({items.length})</h2>
                <span className="text-xs text-muted">
                  {gallery
                    ? 'Agrega varias fotos a la vez, define la portada en 1 clic, edita textos o reordena.'
                    : 'Crea primero el álbum con "Crear galería" para comenzar a cargar imágenes.'}
                </span>
              </div>
              {gallery && !isReadOnly && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<Plus size={15} />}
                  isLoading={addingItem}
                  disabled={addingItem || reordering}
                  onClick={handleAddImages}
                >
                  Agregar imágenes
                </Button>
              )}
            </div>

            {!gallery ? (
              <EmptyState
                icon={<ImageIcon size={28} />}
                title="Guarda el álbum primero"
                description="Al crear el álbum en borrador podrás seleccionar o subir múltiples fotografías a la vez."
              />
            ) : items.length === 0 ? (
              <EmptyState
                icon={<ImageIcon size={28} />}
                title="Sin imágenes todavía"
                description="Agrega una o varias fotos a la vez desde tu Biblioteca de Medios."
                action={
                  !isReadOnly ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      icon={<Plus size={15} />}
                      onClick={handleAddImages}
                      isLoading={addingItem}
                    >
                      Agregar imágenes
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="gallery-items-grid-wide">
                {items.map((item, idx) => {
                  const safeUrl = sanitizeImageUrl(item.image_url);
                  const isBroken = brokenItemIds[item.id];
                  const isEditing = editingItemId === item.id;
                  const isBusy = itemBusyId === item.id || reordering;
                  const isCurrentCover =
                    Boolean(coverImageUrl.trim()) && coverImageUrl.trim() === item.image_url;
                  const itemCredit = readMetaString(item.metadata, 'credit');
                  const itemLocation = readMetaString(item.metadata, 'location');

                  return (
                    <div key={item.id} className="gallery-item-card">
                      <div className="gallery-item-thumb">
                        {safeUrl && !isBroken ? (
                          <img
                            src={safeUrl}
                            alt={item.alt_text || item.title || `Imagen ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            onError={() =>
                              setBrokenItemIds((prev) => ({ ...prev, [item.id]: true }))
                            }
                          />
                        ) : (
                          <div className="gallery-card-cover-placeholder">
                            <ImageIcon size={22} />
                            <span>Vista previa no disponible</span>
                          </div>
                        )}
                        {isCurrentCover && (
                          <span className="gallery-item-cover-badge">Portada</span>
                        )}
                      </div>

                      <div className="gallery-item-body">
                        {isEditing ? (
                          <div className="stack-xs">
                            <Input
                              label="Título"
                              value={editItemTitle}
                              onChange={(e) => setEditItemTitle(e.target.value)}
                              placeholder="Título opcional"
                              disabled={isBusy}
                            />
                            <Input
                              label="Texto alternativo (alt)"
                              value={editItemAlt}
                              onChange={(e) => setEditItemAlt(e.target.value)}
                              placeholder="Descripción accesible"
                              disabled={isBusy}
                            />
                            <Textarea
                              label="Pie de foto"
                              value={editItemCaption}
                              onChange={(e) => setEditItemCaption(e.target.value)}
                              placeholder="Descripción opcional"
                              rows={2}
                              disabled={isBusy}
                            />
                            <Input
                              label="Crédito / Fotógrafo"
                              value={editItemCredit}
                              onChange={(e) => setEditItemCredit(e.target.value)}
                              placeholder="Autor de esta foto (opcional)"
                              disabled={isBusy}
                            />
                            <Input
                              label="Ubicación"
                              value={editItemLocation}
                              onChange={(e) => setEditItemLocation(e.target.value)}
                              placeholder="Lugar de esta foto (opcional)"
                              disabled={isBusy}
                            />
                            <div className="row-end row-xs">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                icon={<X size={14} />}
                                onClick={() => setEditingItemId(null)}
                                disabled={isBusy}
                              >
                                Cancelar
                              </Button>
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                icon={<Check size={14} />}
                                isLoading={itemBusyId === item.id}
                                onClick={() => void handleSaveItemEdit(item)}
                              >
                                Guardar
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="row-between">
                              <span className="font-semibold text-sm truncate">
                                {item.title || `Imagen #${idx + 1}`}
                              </span>
                              <span className="text-xs text-muted">#{idx + 1}</span>
                            </div>
                            {item.caption && (
                              <p className="text-xs text-secondary">{item.caption}</p>
                            )}
                            {item.alt_text && (
                              <span className="text-xs text-muted">Alt: {item.alt_text}</span>
                            )}
                            {(itemCredit || itemLocation) && (
                              <span className="text-xs text-muted">
                                {[itemCredit, itemLocation].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      {!isReadOnly && !isEditing && (
                        <div className="gallery-item-footer">
                          <div className="row-xs">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              icon={<ArrowUp size={14} />}
                              aria-label="Subir imagen"
                              disabled={idx === 0 || isBusy}
                              onClick={() => void handleMoveItem(idx, -1)}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              icon={<ArrowDown size={14} />}
                              aria-label="Bajar imagen"
                              disabled={idx === items.length - 1 || isBusy}
                              onClick={() => void handleMoveItem(idx, 1)}
                            />
                          </div>
                          <div className="row-xs">
                            {!isCurrentCover && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                icon={<Star size={14} />}
                                aria-label="Usar como portada"
                                title="Usar como portada"
                                disabled={isBusy}
                                onClick={() => void handleUseAsCover(item)}
                              />
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              icon={<Pencil size={14} />}
                              aria-label="Editar texto de la imagen"
                              disabled={isBusy}
                              onClick={() => startEditItem(item)}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              icon={<Trash2 size={14} />}
                              aria-label="Quitar imagen"
                              isLoading={itemBusyId === item.id}
                              disabled={isBusy}
                              onClick={() => void handleRemoveItem(item)}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            </section>
          </MediaDropzone>
        </div>

        {/* Right Sidebar: Properties, Cover, Tags & SEO */}
        <aside className="editor-workspace-sidebar stack-md">
          <MediaDropzone
            variant="overlay"
            multiple={false}
            disabled={!canDropMedia || saving}
            isUploading={uploadingCover}
            uploadingLabel="Optimizando y subiendo portada..."
            overlayLabel="Suelta aquí la portada del álbum"
            onFilesSelected={(files) => {
              void handleDropCover(files);
            }}
          >
            <section className="editor-workspace-card stack-sm">
              <h2 className="text-sm font-semibold">Portada del álbum</h2>
              {safeCover && !coverBroken ? (
                <div className="gallery-cover-preview">
                  <img
                    src={safeCover}
                    alt={title || 'Portada de galería'}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    onError={() => setCoverBroken(true)}
                  />
                </div>
              ) : (
                <div className="gallery-cover-empty">
                  <ImageIcon size={20} />
                  <span>
                    {canDropMedia
                      ? 'Arrastra una portada aquí o usa la 1.ª foto'
                      : 'Sin portada manual (usará la 1.ª foto)'}
                  </span>
                </div>
              )}
              <div className="input-action-row">
                <Input
                  label="URL de portada (HTTPS)"
                  value={coverImageUrl}
                  onChange={(e) => {
                    setCoverImageUrl(e.target.value);
                    setCoverBroken(false);
                    setDirty(true);
                  }}
                  placeholder="https://..."
                  disabled={isReadOnly || saving}
                />
                {!isReadOnly && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="input-action-btn"
                    icon={<ImageIcon size={14} />}
                    onClick={handlePickCover}
                    disabled={saving || uploadingCover}
                  >
                    Elegir
                  </Button>
                )}
              </div>
            </section>
          </MediaDropzone>

          <section className="editor-workspace-card stack-sm">
            <h2 className="text-sm font-semibold">Organización y detalles</h2>
            <Input
              label="Slug público (URL)"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                setSlugTouched(true);
                setDirty(true);
              }}
              placeholder="acto-fiestas-patrias-2026"
              disabled={isReadOnly || saving}
            />
            <Input
              label="Categoría"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setDirty(true);
              }}
              placeholder="Ej. Actos Escolares, Retratos"
              disabled={isReadOnly || saving}
            />
            <Input
              label="Fecha del evento"
              type="date"
              value={eventDate}
              onChange={(e) => {
                setEventDate(e.target.value);
                setDirty(true);
              }}
              disabled={isReadOnly || saving}
            />
            <Input
              label="Ubicación"
              value={location}
              onChange={(e) => {
                setLocation(e.target.value);
                setDirty(true);
              }}
              placeholder="Ej. Gimnasio Central"
              disabled={isReadOnly || saving}
            />
            <Input
              label="Crédito / Fotógrafo"
              value={credit}
              onChange={(e) => {
                setCredit(e.target.value);
                setDirty(true);
              }}
              placeholder="Ej. Estudio Luz Natural"
              disabled={isReadOnly || saving}
            />
            <Input
              label="Orden de visualización"
              type="number"
              value={displayOrder}
              onChange={(e) => {
                setDisplayOrder(e.target.value);
                setDirty(true);
              }}
              disabled={isReadOnly || saving}
            />

            <div className="stack-xs">
              <div className="input-action-row">
                <Input
                  label={`Etiquetas (${tags.length}/20)`}
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleTagKeyDown}
                  placeholder="Enter para agregar..."
                  disabled={isReadOnly || saving || tags.length >= 20}
                />
                {!isReadOnly && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="input-action-btn"
                    onClick={handleAddTag}
                    disabled={saving || !tagInput.trim() || tags.length >= 20}
                  >
                    +
                  </Button>
                )}
              </div>
              {tags.length > 0 && (
                <div className="gallery-tag-chips">
                  {tags.map((tag) => (
                    <span key={tag} className="gallery-tag-chip">
                      <span>#{tag}</span>
                      {!isReadOnly && (
                        <button
                          type="button"
                          className="gallery-tag-chip-remove"
                          aria-label={`Quitar etiqueta ${tag}`}
                          onClick={() => handleRemoveTag(tag)}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <Checkbox
              label="Destacar álbum en portada / inicio"
              checked={isFeatured}
              onChange={(e) => {
                setIsFeatured(e.target.checked);
                setDirty(true);
              }}
              disabled={isReadOnly || saving}
            />
          </section>

          {/* Collapsible SEO Panel */}
          <div className="gallery-seo-panel">
            <button
              type="button"
              className="gallery-seo-toggle"
              aria-expanded={seoOpen}
              onClick={() => setSeoOpen((prev) => !prev)}
            >
              <span className="text-sm font-semibold">SEO &amp; Redes Sociales</span>
              {seoOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {seoOpen && (
              <div className="gallery-seo-body stack-sm">
                <Input
                  label="Meta título"
                  value={metaTitle}
                  onChange={(e) => {
                    setMetaTitle(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Título para buscadores"
                  disabled={isReadOnly || saving}
                />
                <Textarea
                  label="Meta descripción"
                  value={metaDescription}
                  onChange={(e) => {
                    setMetaDescription(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Descripción para resultados de búsqueda..."
                  rows={2}
                  disabled={isReadOnly || saving}
                />
                <MediaDropzone
                  variant="overlay"
                  multiple={false}
                  disabled={!canDropMedia || saving}
                  isUploading={uploadingOg}
                  uploadingLabel="Subiendo imagen Open Graph..."
                  overlayLabel="Suelta aquí la imagen Open Graph"
                  onFilesSelected={(files) => {
                    void handleDropOgImage(files);
                  }}
                >
                  <div className="input-action-row">
                    <Input
                      label="Imagen Open Graph"
                      value={ogImageUrl}
                      onChange={(e) => {
                        setOgImageUrl(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="https://..."
                      disabled={isReadOnly || saving}
                    />
                    {!isReadOnly && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="input-action-btn"
                        icon={<ImageIcon size={14} />}
                        onClick={handlePickOgImage}
                        disabled={saving || uploadingOg}
                      >
                        Elegir
                      </Button>
                    )}
                  </div>
                </MediaDropzone>
                <Input
                  label="URL canónica"
                  value={canonicalUrl}
                  onChange={(e) => {
                    setCanonicalUrl(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="https://tusitio.cl/galeria/..."
                  disabled={isReadOnly || saving}
                />
                <Checkbox
                  label="Ocultar de buscadores (noindex)"
                  checked={noindex}
                  onChange={(e) => {
                    setNoindex(e.target.checked);
                    setDirty(true);
                  }}
                  disabled={isReadOnly || saving}
                />
              </div>
            )}
          </div>
        </aside>
      </div>
    </form>
  );
}
