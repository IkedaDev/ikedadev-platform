import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  History,
  Image as ImageIcon,
  Plus,
  RotateCcw,
  Save,
  Send,
  Tag,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  Article,
  ArticleRevision,
  ArticleStatus,
  ContentCategory,
  ContentTag,
} from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  Select,
  StatusBadge,
  Textarea,
  formatDateTime,
  useToast,
  type StatusTone,
} from '../../ui';
import { sanitizeImageUrl } from '../../utils/url';
import { useMediaPicker } from '../shared/MediaPickerModal';
import { MediaDropzone } from '../shared/MediaDropzone';
import { filterDroppedFiles, uploadPreparedMediaFile } from '../../utils/mediaUpload';
import { filterMatchingTags, findExactNormalizedTag } from '../../utils/tagMatcher';
import { RichTextEditor } from './RichTextEditor';

export interface ArticleEditorDrawerProps {
  article: Article | null;
  categories: ContentCategory[];
  tags: ContentTag[];
  authorName: string;
  canWrite: boolean;
  canPublish: boolean;
  canManageTags?: boolean;
  canUploadMedia?: boolean;
  onTagCreated?: (tag: ContentTag) => void;
  onRefreshTags?: () => Promise<ContentTag[]>;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => void;
  onClose: (force?: boolean) => void;
}

const STATUS_BADGE_MAP: Record<ArticleStatus, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Borrador', tone: 'gray' },
  SCHEDULED: { label: 'Programado', tone: 'blue' },
  PUBLISHED: { label: 'Publicado', tone: 'emerald' },
  ARCHIVED: { label: 'Archivado', tone: 'amber' },
};

export function ArticleEditorDrawer({
  article,
  categories,
  tags,
  authorName,
  canWrite,
  canPublish,
  canManageTags = false,
  canUploadMedia = false,
  onTagCreated,
  onRefreshTags,
  onDirtyChange,
  onSaved,
  onClose,
}: ArticleEditorDrawerProps) {
  const { toast } = useToast();
  const { openMediaPicker } = useMediaPicker();
  const isLockedForStaff =
    !canWrite || Boolean(article && article.status !== 'DRAFT' && !canPublish);

  const [title, setTitle] = useState(article?.title ?? '');
  const [slug, setSlug] = useState(article?.slug ?? '');
  const [excerpt, setExcerpt] = useState(article?.excerpt ?? '');
  const [categoryId, setCategoryId] = useState(article?.category_id ?? '');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    article?.tags?.map((t) => t.id) ?? [],
  );
  const [tagQuery, setTagQuery] = useState('');
  const [tagDropdownOpen, setTagDropdownOpen] = useState(false);
  const [isCreatingTag, setIsCreatingTag] = useState(false);
  const [coverImageUrl, setCoverImageUrl] = useState(article?.cover_image_url ?? '');
  const [coverBroken, setCoverBroken] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const canDropImages = !isLockedForStaff && canUploadMedia;

  const handleCoverDrop = async (files: File[]) => {
    if (!canDropImages || uploadingCover) return;
    const filtered = filterDroppedFiles(files, {
      multiple: false,
      disabled: !canDropImages,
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
      toast.success('Imagen de portada subida correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo subir la imagen de portada.');
      }
    } finally {
      setUploadingCover(false);
    }
  };
  const [contentJson, setContentJson] = useState<Record<string, unknown>>(
    article?.content_json ?? { type: 'doc', content: [] },
  );
  const [contentHtml, setContentHtml] = useState(article?.content_html ?? '');
  const [isDirty, setIsDirty] = useState(false);

  // SEO & Scheduling
  const [seoOpen, setSeoOpen] = useState(false);
  const [metaTitle, setMetaTitle] = useState(article?.seo?.meta_title ?? '');
  const [metaDescription, setMetaDescription] = useState(article?.seo?.meta_description ?? '');
  const [canonicalUrl, setCanonicalUrl] = useState(article?.seo?.canonical_url ?? '');
  const [ogImageUrl, setOgImageUrl] = useState(article?.seo?.og_image_url ?? '');
  const [noindex, setNoindex] = useState(Boolean(article?.seo?.noindex));
  const [scheduledFor, setScheduledFor] = useState(
    article?.scheduled_for ? article.scheduled_for.slice(0, 16) : '',
  );

  // Revisions
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [revisions, setRevisions] = useState<ArticleRevision[]>([]);
  const [revisionsLoading, setRevisionsLoading] = useState(false);

  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    if (isLockedForStaff) return;
    const dirtyNow =
      title !== (article?.title ?? '') ||
      slug !== (article?.slug ?? '') ||
      excerpt !== (article?.excerpt ?? '') ||
      categoryId !== (article?.category_id ?? '') ||
      coverImageUrl !== (article?.cover_image_url ?? '') ||
      contentHtml !== (article?.content_html ?? '') ||
      metaTitle !== (article?.seo?.meta_title ?? '') ||
      metaDescription !== (article?.seo?.meta_description ?? '') ||
      canonicalUrl !== (article?.seo?.canonical_url ?? '') ||
      ogImageUrl !== (article?.seo?.og_image_url ?? '') ||
      noindex !== Boolean(article?.seo?.noindex);
    setIsDirty(dirtyNow);
    onDirtyChange?.(dirtyNow);
  }, [
    onDirtyChange,
    isLockedForStaff,
    title,
    slug,
    excerpt,
    categoryId,
    coverImageUrl,
    contentHtml,
    metaTitle,
    metaDescription,
    canonicalUrl,
    ogImageUrl,
    noindex,
    article,
  ]);

  useEffect(() => {
    if (!article || !revisionsOpen) return;
    let active = true;
    setRevisionsLoading(true);
    bffClient
      .listArticleRevisions(article.id)
      .then((list) => {
        if (active) setRevisions(list);
      })
      .catch(() => {
        // handled by global notifier
      })
      .finally(() => {
        if (active) setRevisionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [article, revisionsOpen]);

  const canCreateInlineTag = canManageTags && !isLockedForStaff;

  const selectedTags = useMemo(() => {
    const byId = new Map(tags.map((t) => [t.id, t]));
    return selectedTagIds
      .map((id) => byId.get(id))
      .filter((t): t is ContentTag => Boolean(t));
  }, [tags, selectedTagIds]);

  const matchingTags = useMemo(
    () => filterMatchingTags(tags, tagQuery, selectedTagIds),
    [tags, tagQuery, selectedTagIds],
  );

  const trimmedTagQuery = tagQuery.trim();
  const exactTagMatch = useMemo(
    () => findExactNormalizedTag(tags, trimmedTagQuery),
    [tags, trimmedTagQuery],
  );
  const canOfferInlineCreate =
    canCreateInlineTag &&
    trimmedTagQuery.length > 0 &&
    trimmedTagQuery.length <= 100 &&
    !exactTagMatch;

  const selectTagById = (tagId: string) => {
    setSelectedTagIds((prev) => (prev.includes(tagId) ? prev : [...prev, tagId]));
    setTagQuery('');
    setTagDropdownOpen(false);
  };

  const removeTagById = (tagId: string) => {
    setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
  };

  const handleCreateTagInline = async (rawName: string) => {
    const cleanName = rawName.trim();
    if (!canCreateInlineTag || !cleanName || isCreatingTag) return;

    const existing = findExactNormalizedTag(tags, cleanName);
    if (existing) {
      selectTagById(existing.id);
      return;
    }

    setIsCreatingTag(true);
    try {
      const created = await bffClient.createContentTag({ name: cleanName });
      onTagCreated?.(created);
      selectTagById(created.id);
      toast.success(`Etiqueta "#${created.name}" creada y asignada.`);
    } catch (err) {
      if (err instanceof BffApiError && err.status === 409) {
        const refreshed = onRefreshTags ? await onRefreshTags().catch(() => tags) : tags;
        const collided = findExactNormalizedTag(refreshed, cleanName);
        if (collided) {
          selectTagById(collided.id);
          toast.info(`La etiqueta "#${collided.name}" ya existía y fue seleccionada.`);
        } else if (!err.notified) {
          toast.error('Ya existe una etiqueta con un nombre o slug equivalente.');
        }
      } else if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear la etiqueta.');
      }
    } finally {
      setIsCreatingTag(false);
    }
  };

  const handleTagInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setTagDropdownOpen(false);
      return;
    }
    if (e.key !== 'Enter') return;

    // Always prevent Enter inside the tag combobox from submitting the article form.
    e.preventDefault();
    if (isLockedForStaff || isCreatingTag) return;

    if (exactTagMatch) {
      selectTagById(exactTagMatch.id);
      return;
    }
    if (matchingTags.length > 0 && trimmedTagQuery.length > 0) {
      selectTagById(matchingTags[0].id);
      return;
    }
    if (canOfferInlineCreate) {
      void handleCreateTagInline(trimmedTagQuery);
    }
  };

  const buildPayload = () => ({
    title: title.trim(),
    slug: slug.trim() || undefined,
    excerpt: excerpt.trim() || null,
    category_id: categoryId || null,
    tag_ids: selectedTagIds,
    cover_image_url: coverImageUrl.trim() || null,
    content_json: contentJson,
    content_html: contentHtml,
    ...(article ? {} : { author_name_snapshot: authorName }),
    seo: {
      meta_title: metaTitle.trim() || null,
      meta_description: metaDescription.trim() || null,
      canonical_url: canonicalUrl.trim() || null,
      og_image_url: ogImageUrl.trim() || null,
      noindex,
    },
  });

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || isLockedForStaff) return;

    setSaving(true);
    try {
      if (article) {
        await bffClient.updateArticle(article.id, buildPayload());
        toast.success('Artículo guardado');
      } else {
        await bffClient.createArticle(buildPayload());
        toast.success('Borrador creado');
      }
      onSaved();
      onClose(true);
    } catch {
      // global toast handles error
    } finally {
      setSaving(false);
    }
  };

  const handlePublishNow = async () => {
    if (!article || !canPublish) return;
    setBusyAction('publish');
    try {
      await bffClient.updateArticleStatus(article.id, { status: 'PUBLISHED' });
      toast.success('Artículo publicado');
      onSaved();
      onClose(true);
    } catch {
      // handled
    } finally {
      setBusyAction(null);
    }
  };

  const handleSchedule = async () => {
    if (!article || !canPublish || !scheduledFor) return;
    setBusyAction('schedule');
    try {
      const iso = new Date(scheduledFor).toISOString();
      await bffClient.updateArticleStatus(article.id, {
        status: 'SCHEDULED',
        scheduled_for: iso,
      });
      toast.success('Publicación programada');
      onSaved();
      onClose(true);
    } catch {
      // handled
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreRevision = async (revisionId: string) => {
    if (!article || !canPublish) return;
    setBusyAction(revisionId);
    try {
      await bffClient.restoreArticleRevision(article.id, revisionId);
      toast.success('Revisión restaurada');
      onSaved();
      onClose(true);
    } catch {
      // handled
    } finally {
      setBusyAction(null);
    }
  };

  const isBusy = saving || busyAction !== null;
  const statusInfo = article
    ? STATUS_BADGE_MAP[article.status]
    : { label: 'Borrador nuevo', tone: 'gray' as StatusTone };
  const safeCover = sanitizeImageUrl(coverImageUrl);

  return (
    <form className="editor-workspace" onSubmit={handleSave}>
      {/* Sticky Workspace Header */}
      <div className="editor-workspace-bar">
        <div className="editor-workspace-bar-left">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<ArrowLeft size={15} />}
            onClick={() => onClose(false)}
            disabled={isBusy}
          >
            Volver a Blog
          </Button>
          <div className="editor-workspace-heading">
            <h1 className="editor-workspace-title truncate">
              {title.trim() || (article ? article.title : 'Nuevo artículo')}
            </h1>
            <div className="row-xs row-wrap">
              <StatusBadge label={statusInfo.label} tone={statusInfo.tone} />
              {article && (
                <span className="text-xs text-muted">
                  {article.word_count} palabras · {article.reading_time_minutes} min lectura
                </span>
              )}
              {isDirty && !isLockedForStaff && (
                <span className="editor-unsaved-badge">Cambios sin guardar</span>
              )}
            </div>
          </div>
        </div>

        <div className="editor-workspace-bar-actions">
          {article && canPublish && article.status !== 'PUBLISHED' && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Send size={14} />}
              isLoading={busyAction === 'publish'}
              disabled={isBusy}
              onClick={handlePublishNow}
            >
              Publicar ahora
            </Button>
          )}
          {!isLockedForStaff && (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Save size={14} />}
              isLoading={saving}
              disabled={!title.trim() || isBusy}
            >
              {article ? 'Guardar cambios' : 'Crear borrador'}
            </Button>
          )}
        </div>
      </div>

      {isLockedForStaff && (
        <div className="alert-banner alert-banner-info" role="status">
          <div className="alert-banner-body">
            Este artículo está en estado <strong>{statusInfo.label}</strong>. Solo un administrador
            o editor con permiso de publicación puede modificar artículos ya publicados, programados
            o archivados.
          </div>
        </div>
      )}

      {/* 2-Column Workspace */}
      <div className="editor-workspace-grid">
        {/* Main Editorial Column */}
        <div className="editor-workspace-main stack-md">
          <section className="editor-workspace-card stack-md">
            <Input
              label="Título del artículo"
              required
              disabled={isLockedForStaff}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej: Cómo escalar arquitectura multi-tenant en Rust"
            />

            <Textarea
              label="Extracto / bajada"
              rows={2}
              disabled={isLockedForStaff}
              value={excerpt}
              onChange={(e) => setExcerpt(e.target.value)}
              placeholder="Resumen breve para tarjetas y listados de blog..."
            />

            <div className="field">
              <span className="field-label">Contenido editorial</span>
              <RichTextEditor
                initialContentJson={article?.content_json}
                initialContentHtml={article?.content_html}
                disabled={isLockedForStaff}
                allowImageUpload={canDropImages}
                onChange={({ json, html }) => {
                  setContentJson(json);
                  setContentHtml(html);
                }}
              />
            </div>
          </section>
        </div>

        {/* Right Sidebar: Cover, Organization, Scheduling, SEO & Revisions */}
        <aside className="editor-workspace-sidebar stack-md">
          <MediaDropzone
            variant="overlay"
            multiple={false}
            disabled={!canDropImages}
            isUploading={uploadingCover}
            uploadingLabel="Optimizando y subiendo portada..."
            overlayLabel="Suelta aquí la imagen de portada"
            onFilesSelected={(files) => {
              void handleCoverDrop(files);
            }}
          >
            <section className="editor-workspace-card stack-sm">
              <h2 className="text-sm font-semibold">Imagen de portada</h2>
              {safeCover && !coverBroken ? (
                <div className="gallery-cover-preview">
                  <img
                    src={safeCover}
                    alt={title || 'Portada del artículo'}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    onError={() => setCoverBroken(true)}
                  />
                </div>
              ) : (
                <div className="gallery-cover-empty">
                  <ImageIcon size={20} />
                  <span>
                    {canDropImages
                      ? 'Arrastra una imagen aquí o elige una portada'
                      : 'Sin imagen de portada'}
                  </span>
                </div>
              )}
              <div className="input-action-row">
                <Input
                  label="URL de portada"
                  disabled={isLockedForStaff}
                  value={coverImageUrl}
                  onChange={(e) => {
                    setCoverImageUrl(e.target.value);
                    setCoverBroken(false);
                  }}
                  placeholder="https://media.ejemplo.com/portada.webp"
                />
                {!isLockedForStaff && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="input-action-btn"
                    icon={<ImageIcon size={14} />}
                    disabled={uploadingCover}
                    onClick={() =>
                      openMediaPicker({
                        context: 'content',
                        title: 'Elegir imagen de portada',
                        allowUpload: canUploadMedia,
                        onSelect: (url) => {
                          setCoverImageUrl(url);
                          setCoverBroken(false);
                        },
                      })
                    }
                  >
                    Elegir
                  </Button>
                )}
              </div>
            </section>
          </MediaDropzone>

          <section className="editor-workspace-card stack-sm">
            <h2 className="text-sm font-semibold">Organización y publicación</h2>
            <Input
              label="Slug (URL)"
              disabled={isLockedForStaff}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="se-genera-automaticamente"
            />
            <Select
              label="Categoría"
              disabled={isLockedForStaff}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">Sin categoría</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>

            <div className="field">
              <span className="field-label">Etiquetas</span>

              {selectedTags.length > 0 && (
                <div className="chip-list">
                  {selectedTags.map((tag) => (
                    <span key={tag.id} className="tag-chip">
                      <Tag size={12} aria-hidden="true" />
                      <span>{tag.name}</span>
                      {!isLockedForStaff && (
                        <button
                          type="button"
                          className="tag-chip-del"
                          onClick={() => removeTagById(tag.id)}
                          aria-label={`Quitar etiqueta ${tag.name}`}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}

              {tags.length === 0 && !canCreateInlineTag ? (
                <p className="text-xs text-muted">
                  Aún no hay etiquetas creadas. Un administrador puede crear etiquetas para el blog.
                </p>
              ) : !isLockedForStaff ? (
                <div className="tag-combobox">
                  <Input
                    value={tagQuery}
                    disabled={isCreatingTag}
                    onFocus={() => setTagDropdownOpen(true)}
                    onBlur={() => {
                      window.setTimeout(() => setTagDropdownOpen(false), 150);
                    }}
                    onChange={(e) => {
                      setTagQuery(e.target.value);
                      setTagDropdownOpen(true);
                    }}
                    onKeyDown={handleTagInputKeyDown}
                    placeholder={
                      canCreateInlineTag
                        ? tags.length === 0
                          ? 'Escribe para crear la primera etiqueta...'
                          : 'Buscar o crear etiqueta...'
                        : 'Buscar etiqueta existente...'
                    }
                    hint={
                      canCreateInlineTag
                        ? 'Escribe para buscar o presiona Enter para crear una etiqueta nueva.'
                        : undefined
                    }
                    aria-label="Buscar o agregar etiquetas del artículo"
                  />

                  {tagDropdownOpen &&
                    (matchingTags.length > 0 ||
                      canOfferInlineCreate ||
                      trimmedTagQuery.length > 0) && (
                      <div
                        className="tag-suggestions"
                        role="listbox"
                        aria-label="Sugerencias de etiquetas"
                      >
                        {matchingTags.slice(0, 8).map((tag) => (
                          <button
                            key={tag.id}
                            type="button"
                            role="option"
                            aria-selected={false}
                            className="tag-suggestion-item"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              selectTagById(tag.id);
                            }}
                          >
                            <Tag size={12} aria-hidden="true" />
                            <span className="truncate">{tag.name}</span>
                            <span className="text-xs text-muted">/{tag.slug}</span>
                          </button>
                        ))}

                        {canOfferInlineCreate && (
                          <button
                            type="button"
                            className="tag-suggestion-item tag-suggestion-create"
                            disabled={isCreatingTag}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              void handleCreateTagInline(trimmedTagQuery);
                            }}
                          >
                            <Plus size={13} aria-hidden="true" />
                            <span className="truncate">
                              {isCreatingTag
                                ? 'Creando etiqueta...'
                                : `Crear "${trimmedTagQuery}"`}
                            </span>
                          </button>
                        )}

                        {matchingTags.length === 0 &&
                          !canOfferInlineCreate &&
                          trimmedTagQuery.length > 0 && (
                            <div className="tag-suggestion-empty">
                              {exactTagMatch && selectedTagIds.includes(exactTagMatch.id)
                                ? `La etiqueta "#${exactTagMatch.name}" ya está asignada.`
                                : 'No se encontraron etiquetas coincidentes.'}
                            </div>
                          )}
                      </div>
                    )}
                </div>
              ) : (
                selectedTags.length === 0 && (
                  <p className="text-xs text-muted">Sin etiquetas asignadas.</p>
                )
              )}
            </div>

            {article && canPublish && (
              <div className="input-action-row">
                <Input
                  label="Programar publicación"
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="input-action-btn"
                  icon={<Clock size={14} />}
                  isLoading={busyAction === 'schedule'}
                  disabled={!scheduledFor || isBusy}
                  onClick={handleSchedule}
                >
                  Programar
                </Button>
              </div>
            )}
          </section>

          {/* Collapsible SEO Panel */}
          <div className="content-collapsible">
            <button
              type="button"
              className="content-collapsible-trigger"
              aria-expanded={seoOpen}
              onClick={() => setSeoOpen((v) => !v)}
            >
              <span>SEO &amp; Redes Sociales</span>
              {seoOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {seoOpen && (
              <div className="content-collapsible-body stack-sm">
                <Input
                  label="Meta Title (SEO)"
                  disabled={isLockedForStaff}
                  value={metaTitle}
                  onChange={(e) => setMetaTitle(e.target.value)}
                  maxLength={160}
                />
                <Textarea
                  label="Meta Description (SEO)"
                  rows={2}
                  disabled={isLockedForStaff}
                  value={metaDescription}
                  onChange={(e) => setMetaDescription(e.target.value)}
                  maxLength={320}
                />
                <Input
                  label="Canonical URL"
                  disabled={isLockedForStaff}
                  value={canonicalUrl}
                  onChange={(e) => setCanonicalUrl(e.target.value)}
                  placeholder="https://mi-sitio.com/blog/..."
                />
                <Input
                  label="OG Image URL"
                  disabled={isLockedForStaff}
                  value={ogImageUrl}
                  onChange={(e) => setOgImageUrl(e.target.value)}
                  placeholder="https://..."
                />
                <Checkbox
                  disabled={isLockedForStaff}
                  checked={noindex}
                  onChange={(e) => setNoindex(e.target.checked)}
                  label="No indexar en buscadores (noindex)"
                />
              </div>
            )}
          </div>

          {/* Revisions History */}
          {article && (
            <div className="content-collapsible">
              <button
                type="button"
                className="content-collapsible-trigger"
                aria-expanded={revisionsOpen}
                onClick={() => setRevisionsOpen((v) => !v)}
              >
                <span className="row-xs">
                  <History size={15} />
                  <span>Historial de Revisiones</span>
                </span>
                {revisionsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
              {revisionsOpen && (
                <div className="content-collapsible-body stack-xs">
                  {revisionsLoading ? (
                    <p className="text-sm text-muted">Cargando revisiones...</p>
                  ) : revisions.length === 0 ? (
                    <p className="text-sm text-muted">
                      Aún no hay revisiones guardadas. Se crea una versión automáticamente al editar
                      un artículo publicado.
                    </p>
                  ) : (
                    revisions.map((rev) => (
                      <div key={rev.id} className="revision-row">
                        <div>
                          <div className="row-xs">
                            <StatusBadge label={`v${rev.version_number}`} tone="blue" />
                            <strong className="text-sm">{rev.title}</strong>
                          </div>
                          <span className="text-xs text-muted">
                            {formatDateTime(rev.created_at)}
                          </span>
                        </div>
                        {canPublish && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            icon={<RotateCcw size={13} />}
                            disabled={busyAction !== null}
                            onClick={() => handleRestoreRevision(rev.id)}
                          >
                            Restaurar
                          </Button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </form>
  );
}
