import { config } from '../config.js';
import type {
  Article,
  ArticleRevision,
  ArticleStatus,
  ContentCategory,
  ContentTag,
  Criteria,
  Gallery,
  GalleryItem,
  GalleryStatus,
  ImportSectionsPayload,
  ImportSectionsResult,
  PaginatedApiResponse,
  PreviewTokenResponse,
  PublishWebhook,
  SectionStatus,
  SiteSection,
  SiteSectionBlueprint,
  SiteSettingFieldDefinition,
  SiteSettings,
  WebhookFlushSummary,
  WebhookTestResult,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'content-api',
  baseUrl: config.CONTENT_API_URL,
});

export const contentClient = {
  health: () => http.health(),

  // Articles
  searchArticles(criteria: Criteria, ctx?: RequestContext): Promise<PaginatedApiResponse<Article>> {
    return http.request<PaginatedApiResponse<Article>>('POST', '/v1/articles/search', {
      body: criteria,
      ctx,
    });
  },

  getArticle(id: string, ctx?: RequestContext): Promise<Article> {
    return http.requestData<Article>('GET', `/v1/articles/${encodeURIComponent(id)}`, { ctx });
  },

  getArticleBySlug(slug: string, ctx?: RequestContext): Promise<Article> {
    return http.requestData<Article>('GET', `/v1/articles/by-slug/${encodeURIComponent(slug)}`, {
      ctx,
    });
  },

  createArticle(payload: Record<string, unknown>, ctx?: RequestContext): Promise<Article> {
    return http.requestData<Article>('POST', '/v1/articles', { body: payload, ctx });
  },

  updateArticle(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<Article> {
    return http.requestData<Article>('PATCH', `/v1/articles/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  updateArticleStatus(
    id: string,
    payload: { status: ArticleStatus; scheduled_for?: string | null },
    ctx?: RequestContext,
  ): Promise<Article> {
    return http.requestData<Article>('PATCH', `/v1/articles/${encodeURIComponent(id)}/status`, {
      body: payload,
      ctx,
    });
  },

  deleteArticle(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/articles/${encodeURIComponent(id)}`, { ctx });
  },

  listRevisions(articleId: string, ctx?: RequestContext): Promise<ArticleRevision[]> {
    return http.requestData<ArticleRevision[]>(
      'GET',
      `/v1/articles/${encodeURIComponent(articleId)}/revisions`,
      { ctx },
    );
  },

  restoreRevision(
    articleId: string,
    revisionId: string,
    ctx?: RequestContext,
  ): Promise<Article> {
    return http.requestData<Article>(
      'POST',
      `/v1/articles/${encodeURIComponent(articleId)}/revisions/${encodeURIComponent(revisionId)}/restore`,
      { ctx },
    );
  },

  generatePreviewToken(articleId: string, ctx?: RequestContext): Promise<PreviewTokenResponse> {
    return http.requestData<PreviewTokenResponse>(
      'POST',
      `/v1/articles/${encodeURIComponent(articleId)}/preview-token`,
      { ctx },
    );
  },

  previewArticleByToken(token: string): Promise<Article> {
    return http.requestData<Article>('GET', '/v1/articles/preview', {
      query: { token },
    });
  },

  // Categories & Tags
  listCategories(ctx?: RequestContext): Promise<ContentCategory[]> {
    return http.requestData<ContentCategory[]>('GET', '/v1/categories', { ctx });
  },

  createCategory(
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<ContentCategory> {
    return http.requestData<ContentCategory>('POST', '/v1/categories', { body: payload, ctx });
  },

  updateCategory(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<ContentCategory> {
    return http.requestData<ContentCategory>('PATCH', `/v1/categories/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  deleteCategory(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/categories/${encodeURIComponent(id)}`, { ctx });
  },

  listTags(ctx?: RequestContext): Promise<ContentTag[]> {
    return http.requestData<ContentTag[]>('GET', '/v1/tags', { ctx });
  },

  createTag(payload: Record<string, unknown>, ctx?: RequestContext): Promise<ContentTag> {
    return http.requestData<ContentTag>('POST', '/v1/tags', { body: payload, ctx });
  },

  deleteTag(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/tags/${encodeURIComponent(id)}`, { ctx });
  },

  // Deploy Hooks (SSG)
  listWebhooks(ctx?: RequestContext): Promise<PublishWebhook[]> {
    return http.requestData<PublishWebhook[]>('GET', '/v1/webhooks', { ctx });
  },

  createWebhook(
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PublishWebhook> {
    return http.requestData<PublishWebhook>('POST', '/v1/webhooks', { body: payload, ctx });
  },

  updateWebhook(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PublishWebhook> {
    return http.requestData<PublishWebhook>('PATCH', `/v1/webhooks/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  deleteWebhook(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/webhooks/${encodeURIComponent(id)}`, { ctx });
  },

  testWebhook(id: string, ctx?: RequestContext): Promise<WebhookTestResult> {
    return http.requestData<WebhookTestResult>(
      'POST',
      `/v1/webhooks/${encodeURIComponent(id)}/test`,
      { ctx },
    );
  },

  flushAllWebhooks(ctx?: RequestContext): Promise<WebhookFlushSummary> {
    return http.requestData<WebhookFlushSummary>('POST', '/v1/webhooks/flush', { ctx });
  },

  flushWebhook(id: string, ctx?: RequestContext): Promise<WebhookFlushSummary> {
    return http.requestData<WebhookFlushSummary>(
      'POST',
      `/v1/webhooks/${encodeURIComponent(id)}/flush`,
      { ctx },
    );
  },

  // Site Sections (Dynamic Website Sections)
  listSections(status?: SectionStatus, ctx?: RequestContext): Promise<SiteSection[]> {
    return http.requestData<SiteSection[]>('GET', '/v1/sections', {
      ...(status ? { query: { status } } : {}),
      ctx,
    });
  },

  getSection(id: string, ctx?: RequestContext): Promise<SiteSection> {
    return http.requestData<SiteSection>('GET', `/v1/sections/${encodeURIComponent(id)}`, { ctx });
  },

  getSectionByKey(key: string, ctx?: RequestContext): Promise<SiteSection> {
    return http.requestData<SiteSection>(
      'GET',
      `/v1/sections/by-key/${encodeURIComponent(key)}`,
      { ctx },
    );
  },

  createSection(payload: Record<string, unknown>, ctx?: RequestContext): Promise<SiteSection> {
    return http.requestData<SiteSection>('POST', '/v1/sections', { body: payload, ctx });
  },

  updateSection(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<SiteSection> {
    return http.requestData<SiteSection>('PATCH', `/v1/sections/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  updateSectionStatus(
    id: string,
    payload: { status: SectionStatus },
    ctx?: RequestContext,
  ): Promise<SiteSection> {
    return http.requestData<SiteSection>(
      'PATCH',
      `/v1/sections/${encodeURIComponent(id)}/status`,
      { body: payload, ctx },
    );
  },

  deleteSection(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/sections/${encodeURIComponent(id)}`, { ctx });
  },

  exportSections(includeContent: boolean, ctx?: RequestContext): Promise<SiteSectionBlueprint> {
    return http.requestData<SiteSectionBlueprint>(
      'GET',
      `/v1/sections/export?include_content=${includeContent ? 'true' : 'false'}`,
      { ctx },
    );
  },

  importSections(
    payload: ImportSectionsPayload,
    ctx?: RequestContext,
  ): Promise<ImportSectionsResult> {
    return http.requestData<ImportSectionsResult>('POST', '/v1/sections/import', {
      body: payload,
      ctx,
    });
  },

  // Site Settings (Schema-Driven Template Design Configuration)
  getSiteSettings(ctx?: RequestContext): Promise<SiteSettings> {
    return http.requestData<SiteSettings>('GET', '/v1/site-settings', { ctx });
  },

  putSiteSettingsSchema(
    payload: {
      template_id: string;
      schema_version?: number;
      settings_schema: SiteSettingFieldDefinition[];
    },
    ctx?: RequestContext,
  ): Promise<SiteSettings> {
    return http.requestData<SiteSettings>('PUT', '/v1/site-settings/schema', {
      body: payload,
      ctx,
    });
  },

  updateSiteSettings(
    payload: { values: Record<string, unknown> },
    ctx?: RequestContext,
  ): Promise<SiteSettings> {
    return http.requestData<SiteSettings>('PATCH', '/v1/site-settings', {
      body: payload,
      ctx,
    });
  },

  // Galleries
  listGalleries(
    params?: {
      status?: GalleryStatus;
      category?: string;
      tag?: string;
      featured?: boolean;
      year?: number;
      include_items?: boolean;
    },
    ctx?: RequestContext,
  ): Promise<Gallery[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.category) query.set('category', params.category);
    if (params?.tag) query.set('tag', params.tag);
    if (params?.featured !== undefined) query.set('featured', String(params.featured));
    if (params?.year !== undefined) query.set('year', String(params.year));
    if (params?.include_items) query.set('include_items', 'true');
    const qs = query.toString();
    return http.requestData<Gallery[]>('GET', `/v1/galleries${qs ? `?${qs}` : ''}`, { ctx });
  },

  getGallery(id: string, ctx?: RequestContext): Promise<Gallery> {
    return http.requestData<Gallery>('GET', `/v1/galleries/${encodeURIComponent(id)}`, { ctx });
  },

  getGalleryBySlug(slug: string, ctx?: RequestContext): Promise<Gallery> {
    return http.requestData<Gallery>(
      'GET',
      `/v1/galleries/by-slug/${encodeURIComponent(slug)}`,
      { ctx },
    );
  },

  createGallery(payload: Record<string, unknown>, ctx?: RequestContext): Promise<Gallery> {
    return http.requestData<Gallery>('POST', '/v1/galleries', { body: payload, ctx });
  },

  updateGallery(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<Gallery> {
    return http.requestData<Gallery>('PATCH', `/v1/galleries/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  updateGalleryStatus(
    id: string,
    payload: { status: GalleryStatus },
    ctx?: RequestContext,
  ): Promise<Gallery> {
    return http.requestData<Gallery>(
      'PATCH',
      `/v1/galleries/${encodeURIComponent(id)}/status`,
      { body: payload, ctx },
    );
  },

  deleteGallery(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/galleries/${encodeURIComponent(id)}`, { ctx });
  },

  addGalleryItem(
    galleryId: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<GalleryItem> {
    return http.requestData<GalleryItem>(
      'POST',
      `/v1/galleries/${encodeURIComponent(galleryId)}/items`,
      { body: payload, ctx },
    );
  },

  addGalleryItemsBatch(
    galleryId: string,
    items: Array<Record<string, unknown>>,
    ctx?: RequestContext,
  ): Promise<GalleryItem[]> {
    return http.requestData<GalleryItem[]>(
      'POST',
      `/v1/galleries/${encodeURIComponent(galleryId)}/items/batch`,
      { body: { items }, ctx },
    );
  },

  updateGalleryItem(
    galleryId: string,
    itemId: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<GalleryItem> {
    return http.requestData<GalleryItem>(
      'PATCH',
      `/v1/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
      { body: payload, ctx },
    );
  },

  reorderGalleryItems(
    galleryId: string,
    itemIds: string[],
    ctx?: RequestContext,
  ): Promise<GalleryItem[]> {
    return http.requestData<GalleryItem[]>(
      'PATCH',
      `/v1/galleries/${encodeURIComponent(galleryId)}/items/reorder`,
      { body: { item_ids: itemIds }, ctx },
    );
  },

  deleteGalleryItem(galleryId: string, itemId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
      { ctx },
    );
  },
};
