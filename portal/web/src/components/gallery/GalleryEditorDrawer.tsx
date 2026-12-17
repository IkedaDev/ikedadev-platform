import {
  ArrowDown,
  ArrowUp,
  Check,
  Image as ImageIcon,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import { can } from '../../auth/permissions';
import type { AuthUser, Gallery, GalleryItem } from '../../types/api';
import { Button, EmptyState, Input, Skeleton, StatusBadge, Textarea, useModal, useToast } from '../../ui';
import { sanitizeImageUrl } from '../../utils/url';
import { useMediaPicker } from '../shared/MediaPickerModal';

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

  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [coverImageUrl, setCoverImageUrl] = useState('');
  const [coverBroken, setCoverBroken] = useState(false);
  const [displayOrder, setDisplayOrder] = useState('0');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [itemBusyId, setItemBusyId] = useState<string | null>(null);
  const [addingItem, setAddingItem] = useState(false);
  const [reordering, setReordering] = useState(false);

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemTitle, setEditItemTitle] = useState('');
  const [editItemCaption, setEditItemCaption] = useState('');
  const [editItemAlt, setEditItemAlt] = useState('');
  const [brokenItemIds, setBrokenItemIds] = useState<Record<string, boolean>>({});

  const isPublished = gallery?.status === 'PUBLISHED';
  const isReadOnly = !canWrite || (isPublished && !canPublish);

  useEffect(() => {
    onDirtyChange?.(dirty && !isReadOnly);
  }, [dirty, isReadOnly, onDirtyChange]);

  const loadGallery = useCallback(async () => {
    if (!galleryId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await bffClient.getGallery(galleryId);
      setGallery(data);
      setTitle(data.title);
      setSlug(data.slug);
      setSlugTouched(true);
      setDescription(data.description ?? '');
      setCoverImageUrl(data.cover_image_url ?? '');
      setCoverBroken(false);
      setDisplayOrder(String(data.display_order ?? 0));
      setItems(data.items ?? []);
      setDirty(false);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cargar la galería.');
      }
      onClose();
    } finally {
      setLoading(false);
    }
  }, [galleryId, onClose, toast]);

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

  const handleSaveGallery = async (e: React.FormEvent) => {
    e.preventDefault();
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

    const parsedOrder = Number.parseInt(displayOrder, 10);
    const safeOrder = Number.isFinite(parsedOrder) ? parsedOrder : 0;

    setSaving(true);
    try {
      if (gallery) {
        const updated = await bffClient.updateGallery(gallery.id, {
          title: trimmedTitle,
          slug: slug.trim() || undefined,
          description: description.trim() ? description.trim() : null,
          cover_image_url: trimmedCover ? trimmedCover : null,
          display_order: safeOrder,
        });
        setGallery(updated);
        setSlug(updated.slug);
        setItems(updated.items ?? items);
        setDirty(false);
        onDirtyChange?.(false);
        toast.success('Galería actualizada correctamente.');
        onSaved();
      } else {
        const created = await bffClient.createGallery({
          title: trimmedTitle,
          slug: slug.trim() || undefined,
          description: description.trim() ? description.trim() : null,
          cover_image_url: trimmedCover ? trimmedCover : null,
          display_order: safeOrder,
        });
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

  const handleAddImage = () => {
    if (!gallery || isReadOnly || addingItem) return;
    openMediaPicker({
      context: 'content',
      title: 'Agregar imagen a la galería',
      allowUpload: canUploadMedia,
      onSelect: (url, asset) => {
        void (async () => {
          setAddingItem(true);
          try {
            const added = await bffClient.addGalleryItem(gallery.id, {
              image_url: url,
              title: asset?.file_name ?? null,
              alt_text: asset?.alt_text ?? null,
            });
            setItems((prev) => [...prev, added]);
            toast.success('Imagen agregada a la galería.');
            onSaved();
          } catch (err) {
            if (!(err instanceof BffApiError && err.notified)) {
              toast.error(err instanceof Error ? err.message : 'No se pudo agregar la imagen.');
            }
          } finally {
            setAddingItem(false);
          }
        })();
      },
    });
  };

  const startEditItem = (item: GalleryItem) => {
    setEditingItemId(item.id);
    setEditItemTitle(item.title ?? '');
    setEditItemCaption(item.caption ?? '');
    setEditItemAlt(item.alt_text ?? '');
  };

  const handleSaveItemEdit = async (itemId: string) => {
    if (!gallery || isReadOnly || itemBusyId) return;
    setItemBusyId(itemId);
    try {
      const updated = await bffClient.updateGalleryItem(gallery.id, itemId, {
        title: editItemTitle.trim() ? editItemTitle.trim() : null,
        caption: editItemCaption.trim() ? editItemCaption.trim() : null,
        alt_text: editItemAlt.trim() ? editItemAlt.trim() : null,
      });
      setItems((prev) => prev.map((it) => (it.id === itemId ? updated : it)));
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
      message: '¿Deseas quitar esta imagen de la galería? El archivo original permanecerá en tu Biblioteca de Medios.',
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
      <div className="stack-md">
        <Skeleton variant="line-lg" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
        <Skeleton variant="line-sm" />
      </div>
    );
  }

  const safeCover = sanitizeImageUrl(coverImageUrl);

  return (
    <div className="stack-lg">
      {isReadOnly && (
        <div className="banner-info" role="status">
          <span className="text-sm">
            Esta galería está <strong>Publicada</strong> y solo un usuario con permiso de
            publicación puede modificarla o editar sus imágenes.
          </span>
        </div>
      )}

      <form className="stack-md" onSubmit={handleSaveGallery}>
        <div className="row-between row-wrap">
          <h3 className="text-base font-semibold">Datos de la galería</h3>
          {gallery && (
            <StatusBadge
              label={gallery.status === 'PUBLISHED' ? 'Publicada' : 'Borrador'}
              tone={gallery.status === 'PUBLISHED' ? 'emerald' : 'amber'}
            />
          )}
        </div>

        <div className="form-grid-2">
          <Input
            label="Título"
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            placeholder="Ej. Eventos 2026"
            required
            disabled={isReadOnly || saving}
          />
          <Input
            label="Slug público (para Astro)"
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value);
              setSlugTouched(true);
              setDirty(true);
            }}
            placeholder="eventos-2026"
            disabled={isReadOnly || saving}
          />
        </div>

        <Textarea
          label="Descripción"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            setDirty(true);
          }}
          placeholder="Breve descripción de la galería..."
          rows={3}
          disabled={isReadOnly || saving}
        />

        <div className="form-grid-2">
          <div className="stack-xs">
            <div className="input-action-row">
              <Input
                label="Imagen de portada (URL HTTPS)"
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
                  icon={<ImageIcon size={14} />}
                  onClick={handlePickCover}
                  disabled={saving}
                >
                  Elegir
                </Button>
              )}
            </div>
          </div>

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
        </div>

        {safeCover && !coverBroken && (
          <div className="gallery-cover-preview">
            <img
              src={safeCover}
              alt={title || 'Portada de galería'}
              referrerPolicy="no-referrer"
              loading="lazy"
              onError={() => setCoverBroken(true)}
            />
          </div>
        )}

        {!isReadOnly && (
          <div className="row-end row-wrap">
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cerrar
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon={<Save size={15} />}
              isLoading={saving}
              disabled={saving}
            >
              {gallery ? 'Guardar cambios' : 'Crear galería'}
            </Button>
          </div>
        )}
      </form>

      <div className="divider" />

      <div className="stack-md">
        <div className="row-between row-wrap">
          <div className="stack-2xs">
            <h3 className="text-base font-semibold">Imágenes ({items.length})</h3>
            <span className="text-xs text-muted">
              {gallery
                ? 'Agrega, edita o reordena las fotos que se mostrarán en esta galería.'
                : 'Guarda primero los datos básicos para comenzar a agregar imágenes.'}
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
              onClick={handleAddImage}
            >
              Agregar imagen
            </Button>
          )}
        </div>

        {!gallery ? (
          <EmptyState
            icon={<ImageIcon size={28} />}
            title="Guarda la galería primero"
            description="Una vez creada la galería podrás seleccionar o subir imágenes desde la Biblioteca de Medios."
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<ImageIcon size={28} />}
            title="Sin imágenes todavía"
            description="Agrega la primera foto desde tu Biblioteca de Medios."
            action={
              !isReadOnly ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<Plus size={15} />}
                  onClick={handleAddImage}
                  isLoading={addingItem}
                >
                  Agregar imagen
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="gallery-items-grid">
            {items.map((item, idx) => {
              const safeUrl = sanitizeImageUrl(item.image_url);
              const isBroken = brokenItemIds[item.id];
              const isEditing = editingItemId === item.id;
              const isBusy = itemBusyId === item.id || reordering;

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
                            onClick={() => void handleSaveItemEdit(item.id)}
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
      </div>
    </div>
  );
}
