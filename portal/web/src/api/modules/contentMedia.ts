import type {
  Article,
  ArticleRevision,
  ArticleStatus,
  ContentCategory,
  ContentTag,
  Gallery,
  GalleryItem,
  GalleryItemMetadata,
  GallerySeo,
  GalleryStatus,
  ImportSectionsPayload,
  ImportSectionsResult,
  MediaAsset,
  MediaContext,
  MediaQuotaUsage,
  MediaVisibility,
  PaginatedResponse,
  PresignedUpload,
  PreviewTokenResponse,
  PublishWebhook,
  SectionFieldDefinition,
  SectionStatus,
  SiteSection,
  SiteSectionBlueprint,
  SiteSettingFieldDefinition,
  SiteSettings,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../../types/api';
import { request } from '../http';

export const contentMediaApi = {
  // Content CMS (Headless Blog)
  listArticles: (params?: {
    page?: number;
    limit?: number;
    status?: ArticleStatus | '';
    q?: string;
    category_id?: string;
  }) =>
    request<PaginatedResponse<Article>>('GET', '/api/content/articles', {
      query: params,
    }),

  getArticle: async (id: string) => {
    const res = await request<{ success: boolean; data: Article }>(
      'GET',
      `/api/content/articles/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createArticle: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: Article }>('POST', '/api/content/articles', {
      body: payload,
    });
    return res.data;
  },

  updateArticle: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: Article }>(
      'PATCH',
      `/api/content/articles/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateArticleStatus: async (
    id: string,
    payload: { status: ArticleStatus; scheduled_for?: string | null },
  ) => {
    const res = await request<{ success: boolean; data: Article }>(
      'PATCH',
      `/api/content/articles/${encodeURIComponent(id)}/status`,
      { body: payload },
    );
    return res.data;
  },

  deleteArticle: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/articles/${encodeURIComponent(id)}`),

  listArticleRevisions: async (id: string) => {
    const res = await request<{ success: boolean; data: ArticleRevision[] }>(
      'GET',
      `/api/content/articles/${encodeURIComponent(id)}/revisions`,
    );
    return res.data;
  },

  restoreArticleRevision: async (articleId: string, revisionId: string) => {
    const res = await request<{ success: boolean; data: Article }>(
      'POST',
      `/api/content/articles/${encodeURIComponent(articleId)}/revisions/${encodeURIComponent(revisionId)}/restore`,
    );
    return res.data;
  },

  generateArticlePreviewToken: async (id: string) => {
    const res = await request<{ success: boolean; data: PreviewTokenResponse }>(
      'POST',
      `/api/content/articles/${encodeURIComponent(id)}/preview-token`,
    );
    return res.data;
  },

  listContentCategories: async () => {
    const res = await request<{ success: boolean; data: ContentCategory[] }>(
      'GET',
      '/api/content/categories',
    );
    return res.data;
  },

  createContentCategory: async (payload: {
    name: string;
    slug?: string;
    description?: string | null;
    display_order?: number;
  }) => {
    const res = await request<{ success: boolean; data: ContentCategory }>(
      'POST',
      '/api/content/categories',
      { body: payload },
    );
    return res.data;
  },

  updateContentCategory: async (
    id: string,
    payload: {
      name?: string;
      slug?: string;
      description?: string | null;
      display_order?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: ContentCategory }>(
      'PATCH',
      `/api/content/categories/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteContentCategory: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/categories/${encodeURIComponent(id)}`),

  listContentTags: async () => {
    const res = await request<{ success: boolean; data: ContentTag[] }>('GET', '/api/content/tags');
    return res.data;
  },

  createContentTag: async (payload: { name: string; slug?: string }) => {
    const res = await request<{ success: boolean; data: ContentTag }>('POST', '/api/content/tags', {
      body: payload,
    });
    return res.data;
  },

  deleteContentTag: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/tags/${encodeURIComponent(id)}`),

  // Transversal Media API (/api/media/*)
  listMediaAssets: (params?: { context?: MediaContext | ''; page?: number; page_size?: number }) =>
    request<PaginatedResponse<MediaAsset>>('GET', '/api/media', {
      query: {
        context: params?.context || undefined,
        page: params?.page,
        page_size: params?.page_size,
      },
    }),

  getMediaQuota: async () => {
    const res = await request<{ success: boolean; data: MediaQuotaUsage }>(
      'GET',
      '/api/media/quota',
    );
    return res.data;
  },

  presignMediaUpload: async (payload: {
    file_name: string;
    mime_type: string;
    size_bytes: number;
    context?: MediaContext;
    visibility?: MediaVisibility;
  }) => {
    const res = await request<{ success: boolean; data: PresignedUpload }>(
      'POST',
      '/api/media/presign',
      { body: payload },
    );
    return res.data;
  },

  confirmMediaUpload: async (payload: {
    asset_id: string;
    alt_text?: string | null;
    width?: number | null;
    height?: number | null;
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'POST',
      '/api/media/confirm',
      { body: payload },
    );
    return res.data;
  },

  updateMediaAsset: async (
    id: string,
    payload: { alt_text?: string | null; context?: MediaContext },
  ) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'PATCH',
      `/api/media/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteMediaAsset: (id: string, permanent = false) =>
    request<{ success: boolean }>('DELETE', `/api/media/${encodeURIComponent(id)}`, {
      query: permanent ? { permanent: 'true' } : undefined,
    }),

  restoreMediaAsset: async (id: string) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'POST',
      `/api/media/${encodeURIComponent(id)}/restore`,
    );
    return res.data;
  },

  listContentWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/content/webhooks',
    );
    return res.data;
  },

  createContentWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/content/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateContentWebhook: async (
    id: string,
    payload: {
      name?: string;
      target_url?: string;
      events?: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'PATCH',
      `/api/content/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteContentWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/webhooks/${encodeURIComponent(id)}`),

  testContentWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/content/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushContentWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/content/webhooks/flush',
    );
    return res.data;
  },

  flushContentWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/content/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },

  // Site Sections (Dynamic Website Sections)
  listSiteSections: async (status?: SectionStatus) => {
    const res = await request<{ success: boolean; data: SiteSection[] }>(
      'GET',
      '/api/content/sections',
      { query: status ? { status } : undefined },
    );
    return res.data;
  },

  getSiteSection: async (id: string) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'GET',
      `/api/content/sections/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  getSiteSectionByKey: async (key: string) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'GET',
      `/api/content/sections/by-key/${encodeURIComponent(key)}`,
    );
    return res.data;
  },

  createSiteSection: async (payload: {
    section_key: string;
    title: string;
    description?: string | null;
    display_order?: number;
    fields_schema: SectionFieldDefinition[];
    content?: Record<string, unknown>;
    is_structure_locked?: boolean;
  }) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'POST',
      '/api/content/sections',
      { body: payload },
    );
    return res.data;
  },

  updateSiteSection: async (
    id: string,
    payload: {
      section_key?: string;
      title?: string;
      description?: string | null;
      display_order?: number;
      fields_schema?: SectionFieldDefinition[];
      content?: Record<string, unknown>;
      is_structure_locked?: boolean;
    },
  ) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'PATCH',
      `/api/content/sections/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateSiteSectionStatus: async (id: string, status: SectionStatus) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'PATCH',
      `/api/content/sections/${encodeURIComponent(id)}/status`,
      { body: { status } },
    );
    return res.data;
  },

  deleteSiteSection: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/sections/${encodeURIComponent(id)}`),

  exportSiteSectionsBlueprint: async (includeContent = true): Promise<SiteSectionBlueprint> => {
    const res = await request<{ success: boolean; data: SiteSectionBlueprint }>(
      'GET',
      '/api/content/sections/export',
      { query: { include_content: includeContent ? 'true' : 'false' } },
    );
    return res.data;
  },

  importSiteSectionsBlueprint: async (
    payload: ImportSectionsPayload,
  ): Promise<ImportSectionsResult> => {
    const res = await request<{ success: boolean; data: ImportSectionsResult }>(
      'POST',
      '/api/content/sections/import',
      { body: payload },
    );
    return res.data;
  },

  getSiteSettings: async (): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'GET',
      '/api/content/site-settings',
    );
    return res.data;
  },

  updateSiteSettings: async (payload: {
    values: Record<string, unknown>;
  }): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'PATCH',
      '/api/content/site-settings',
      { body: payload },
    );
    return res.data;
  },

  putSiteSettingsSchema: async (payload: {
    template_id: string;
    schema_version?: number;
    settings_schema: SiteSettingFieldDefinition[];
  }): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'PUT',
      '/api/content/site-settings/schema',
      { body: payload },
    );
    return res.data;
  },

  // Galleries
  listGalleries: async (params?: {
    status?: GalleryStatus;
    category?: string;
    tag?: string;
    featured?: boolean;
    year?: number;
    include_items?: boolean;
  }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.category) query.set('category', params.category);
    if (params?.tag) query.set('tag', params.tag);
    if (params?.featured !== undefined) query.set('featured', params.featured ? 'true' : 'false');
    if (params?.year !== undefined) query.set('year', String(params.year));
    if (params?.include_items) query.set('include_items', 'true');
    const qs = query.toString();
    const res = await request<{ success: boolean; data: Gallery[] }>(
      'GET',
      `/api/content/galleries${qs ? `?${qs}` : ''}`,
    );
    return res.data;
  },

  getGallery: async (id: string) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'GET',
      `/api/content/galleries/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createGallery: async (payload: {
    title: string;
    slug?: string;
    description?: string | null;
    cover_image_url?: string | null;
    display_order?: number;
    event_date?: string | null;
    category?: string | null;
    tags?: string[];
    location?: string | null;
    credit?: string | null;
    is_featured?: boolean;
    seo?: GallerySeo;
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'POST',
      '/api/content/galleries',
      { body: payload },
    );
    return res.data;
  },

  updateGallery: async (
    id: string,
    payload: {
      title?: string;
      slug?: string;
      description?: string | null;
      cover_image_url?: string | null;
      display_order?: number;
      event_date?: string | null;
      category?: string | null;
      tags?: string[];
      location?: string | null;
      credit?: string | null;
      is_featured?: boolean;
      seo?: GallerySeo;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateGalleryStatus: async (id: string, status: GalleryStatus) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(id)}/status`,
      { body: { status } },
    );
    return res.data;
  },

  deleteGallery: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/galleries/${encodeURIComponent(id)}`),

  addGalleryItem: async (
    galleryId: string,
    payload: {
      image_url: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      display_order?: number;
      metadata?: GalleryItemMetadata;
    },
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem }>(
      'POST',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items`,
      { body: payload },
    );
    return res.data;
  },

  addGalleryItemsBatch: async (
    galleryId: string,
    items: Array<{
      image_url: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      metadata?: GalleryItemMetadata;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem[] }>(
      'POST',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/batch`,
      { body: { items } },
    );
    return res.data;
  },

  updateGalleryItem: async (
    galleryId: string,
    itemId: string,
    payload: {
      image_url?: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      display_order?: number;
      metadata?: GalleryItemMetadata;
    },
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
      { body: payload },
    );
    return res.data;
  },

  reorderGalleryItems: async (galleryId: string, itemIds: string[]) => {
    const res = await request<{ success: boolean; data: GalleryItem[] }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/reorder`,
      { body: { item_ids: itemIds } },
    );
    return res.data;
  },

  deleteGalleryItem: (galleryId: string, itemId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
    ),
};
