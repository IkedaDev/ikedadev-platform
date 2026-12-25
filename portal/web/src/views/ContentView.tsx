import {
  Archive,
  Eye,
  FilePlus2,
  FileText,
  FolderTree,
  Pencil,
  Send,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { ArticleEditorDrawer } from '../components/content/ArticleEditorDrawer';
import { TaxonomyTab } from '../components/content/TaxonomyTab';
import { usePublishStatus } from '../context/PublishStatusProvider';
import { upsertSortedTag } from '../utils/tagMatcher';
import type {
  Article,
  ArticleStatus,
  AuthUser,
  ContentCategory,
  ContentTag,
} from '../types/api';
import {
  Button,
  DataTable,
  StatusBadge,
  Tabs,
  formatDateTime,
  useModal,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

type ContentTab = 'articles' | 'taxonomy';

const STATUS_BADGE: Record<ArticleStatus, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Borrador', tone: 'gray' },
  SCHEDULED: { label: 'Programado', tone: 'blue' },
  PUBLISHED: { label: 'Publicado', tone: 'emerald' },
  ARCHIVED: { label: 'Archivado', tone: 'amber' },
};

export interface ContentViewProps {
  user: AuthUser;
}

export function ContentView({ user }: ContentViewProps) {
  const { can } = usePermissions(user);
  const canWrite = can('content:blog:write');
  const canPublish = can('content:blog:publish');
  const canUploadMedia = can('media:write');
  const { notifyContentMutated } = usePublishStatus();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [activeArticle, setActiveArticle] = useState<Article | 'new' | null>(null);
  const [tab, setTab] = useState<ContentTab>('articles');
  const [articles, setArticles] = useState<Article[]>([]);
  const [articlesLoading, setArticlesLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<ArticleStatus | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [categories, setCategories] = useState<ContentCategory[]>([]);
  const [tags, setTags] = useState<ContentTag[]>([]);

  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadArticles = useCallback(async () => {
    setArticlesLoading(true);
    try {
      const res = await bffClient.listArticles({
        page,
        limit: 15,
        status: statusFilter,
        q: debouncedSearch.trim() || undefined,
      });
      setArticles(res.data);
      setTotalPages(Math.max(1, res.pagination.total_pages));
      setTotal(res.pagination.total_items);
    } catch {
      // handled globally
    } finally {
      setArticlesLoading(false);
    }
  }, [page, statusFilter, debouncedSearch]);

  const loadTaxonomy = useCallback(async () => {
    try {
      const [cats, tgs] = await Promise.all([
        bffClient.listContentCategories(),
        bffClient.listContentTags(),
      ]);
      setCategories(cats);
      setTags(tgs);
    } catch {
      // handled
    }
  }, []);

  const refreshWebhooksAfterMutation = notifyContentMutated;

  useEffect(() => {
    void loadArticles();
  }, [loadArticles]);

  useEffect(() => {
    void loadTaxonomy();
  }, [loadTaxonomy]);

  const editorDirtyRef = useRef(false);

  const openArticleEditor = (article: Article | null) => {
    editorDirtyRef.current = false;
    setActiveArticle(article ?? 'new');
  };

  const closeArticleEditor = async (force = false) => {
    if (!force && editorDirtyRef.current) {
      const ok = await confirm({
        title: 'Cambios sin guardar',
        message: 'Tienes cambios sin guardar en este artículo. ¿Deseas salir y descartarlos?',
        variant: 'danger',
        confirmLabel: 'Salir sin guardar',
        cancelLabel: 'Seguir editando',
      });
      if (!ok) return;
    }
    editorDirtyRef.current = false;
    setActiveArticle(null);
  };

  const handleStatusChange = async (article: Article, nextStatus: ArticleStatus) => {
    if (!canPublish || busyRowId) return;
    setBusyRowId(article.id);
    try {
      await bffClient.updateArticleStatus(article.id, { status: nextStatus });
      toast.success(
        nextStatus === 'PUBLISHED'
          ? 'Artículo publicado'
          : nextStatus === 'ARCHIVED'
            ? 'Artículo archivado'
            : 'Estado actualizado',
      );
      await loadArticles();
      refreshWebhooksAfterMutation();
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const handlePreview = async (article: Article) => {
    if (busyRowId) return;
    setBusyRowId(article.id);
    try {
      const res = await bffClient.generateArticlePreviewToken(article.id);
      await navigator.clipboard.writeText(res.token).catch(() => {});
      toast.info(`Token copiado. Ruta: ${res.preview_path}`, {
        title: 'Vista previa generada (30 min)',
      });
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDeleteArticle = async (article: Article) => {
    if (!canPublish || busyRowId) return;
    const ok = await confirm({
      title: 'Eliminar artículo',
      message: `¿Eliminar "${article.title}"? Esta acción realiza un borrado lógico y notificará a tus Deploy Hooks si estaba publicado.`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
    });
    if (!ok) return;
    setBusyRowId(article.id);
    try {
      await bffClient.deleteArticle(article.id);
      toast.success('Artículo eliminado');
      await loadArticles();
      refreshWebhooksAfterMutation();
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const columns: DataTableColumn<Article>[] = [
    {
      key: 'title',
      header: 'Artículo',
      render: (row) => (
        <div className="stack-xs min-w-0">
          <strong className="truncate">{row.title}</strong>
          <span className="text-xs text-muted truncate">
            /{row.slug}
            {row.category ? ` · ${row.category.name}` : ''}
            {` · ${row.reading_time_minutes} min`}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      render: (row) => {
        const badge = STATUS_BADGE[row.status];
        return <StatusBadge label={badge.label} tone={badge.tone} />;
      },
    },
    {
      key: 'updated_at',
      header: 'Actualizado',
      hideOnMobile: true,
      render: (row) => <span className="text-sm text-muted">{formatDateTime(row.updated_at)}</span>,
    },
    {
      key: 'actions',
      header: 'Acciones',
      align: 'right',
      render: (row) => {
        const isBusy = busyRowId === row.id;
        const canEditRow = (row.status === 'DRAFT' && canWrite) || canPublish;
        return (
          <div className="row-xs row-end row-wrap">
            <Button
              size="sm"
              variant="ghost"
              icon={canEditRow ? <Pencil size={14} /> : <Eye size={14} />}
              disabled={isBusy}
              onClick={() => openArticleEditor(row)}
              title={canEditRow ? 'Editar artículo' : 'Ver artículo (solo lectura)'}
              aria-label={canEditRow ? `Editar ${row.title}` : `Ver ${row.title}`}
            />
            {canWrite && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Eye size={14} />}
                disabled={isBusy}
                isLoading={isBusy}
                onClick={() => handlePreview(row)}
                title="Generar token de vista previa"
                aria-label={`Vista previa de ${row.title}`}
              />
            )}
            {canPublish && row.status !== 'PUBLISHED' && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Send size={14} />}
                disabled={isBusy}
                onClick={() => handleStatusChange(row, 'PUBLISHED')}
                title="Publicar"
                aria-label={`Publicar ${row.title}`}
              />
            )}
            {canPublish && row.status === 'PUBLISHED' && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Archive size={14} />}
                disabled={isBusy}
                onClick={() => handleStatusChange(row, 'ARCHIVED')}
                title="Archivar"
                aria-label={`Archivar ${row.title}`}
              />
            )}
            {canPublish && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 size={14} />}
                disabled={isBusy}
                onClick={() => handleDeleteArticle(row)}
                title="Eliminar"
                aria-label={`Eliminar ${row.title}`}
              />
            )}
          </div>
        );
      },
    },
  ];

  if (activeArticle !== null) {
    return (
      <ArticleEditorDrawer
        article={activeArticle === 'new' ? null : activeArticle}
        categories={categories}
        tags={tags}
        authorName={user.name || user.email}
        canWrite={canWrite}
        canPublish={canPublish}
        canManageTags={canPublish}
        canUploadMedia={canUploadMedia}
        onTagCreated={(created) => {
          setTags((prev) => upsertSortedTag(prev, created));
        }}
        onRefreshTags={async () => {
          const fresh = await bffClient.listContentTags();
          setTags(fresh);
          return fresh;
        }}
        onDirtyChange={(dirty) => {
          editorDirtyRef.current = dirty;
        }}
        onSaved={() => {
          editorDirtyRef.current = false;
          void loadArticles();
          refreshWebhooksAfterMutation();
        }}
        onClose={(force) => void closeArticleEditor(Boolean(force))}
      />
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Contenido / Blog</h1>
          <p className="page-subtitle">
            Headless CMS multi-tenant con editor visual, vista previa SSR y Deploy Hooks SSG.
          </p>
        </div>
        {tab === 'articles' && canWrite && (
          <div className="page-actions">
            <Button
              variant="primary"
              icon={<FilePlus2 size={16} />}
              onClick={() => openArticleEditor(null)}
            >
              Nuevo artículo
            </Button>
          </div>
        )}
      </div>

      {/* Tabs */}
      <Tabs<ContentTab>
        variant="underline"
        ariaLabel="Secciones de blog"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'articles', label: 'Artículos', icon: <FileText size={15} /> },
          { id: 'taxonomy', label: 'Categorías y Etiquetas', icon: <FolderTree size={15} /> },
        ]}
      />

      {tab === 'articles' && (
        <DataTable
          columns={columns}
          data={articles}
          rowKey={(row) => row.id}
          isLoading={articlesLoading}
          searchValue={searchQuery}
          onSearchChange={(val) => {
            setPage(1);
            setSearchQuery(val);
          }}
          searchPlaceholder="Buscar artículos por título..."
          page={page}
          totalPages={totalPages}
          total={total}
          onPageChange={setPage}
          emptyTitle="Aún no hay artículos"
          emptyDescription="Crea tu primer borrador editorial con el editor visual TipTap."
          toolbar={
            <div className="filter-pills">
              {(['', 'DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED'] as const).map((st) => (
                <button
                  key={st || 'ALL'}
                  type="button"
                  className={`pill-btn ${statusFilter === st ? 'active' : ''}`}
                  onClick={() => {
                    setPage(1);
                    setStatusFilter(st);
                  }}
                >
                  {st === '' ? 'Todos' : STATUS_BADGE[st].label}
                </button>
              ))}
            </div>
          }
        />
      )}

      {tab === 'taxonomy' && (
        <TaxonomyTab
          categories={categories}
          tags={tags}
          canWrite={canWrite}
          canManageTags={canPublish}
          onRefresh={() => void loadTaxonomy()}
        />
      )}
    </div>
  );
}
