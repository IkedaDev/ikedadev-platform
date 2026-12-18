import { config } from '../config.js';
import type {
  BulkImportCatalogItemsCommand,
  BulkImportResult,
  CatalogItem,
  CatalogVariant,
  CatalogWebhook,
  Category,
  CreateCatalogItemCommand,
  CreateCatalogVariantCommand,
  CreateCategoryCommand,
  Criteria,
  PaginatedApiResponse,
  UpdateCatalogItemCommand,
  UpdateCatalogVariantCommand,
  UpdateCategoryCommand,
  WebhookFlushSummary,
  WebhookTestResult,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'catalog-api',
  baseUrl: config.CATALOG_API_URL,
});

export const catalogClient = {
  health: () => http.health(),

  listCategories(ctx?: RequestContext): Promise<Category[]> {
    return http.requestData<Category[]>('GET', '/v1/categories', { ctx });
  },

  createCategory(cmd: CreateCategoryCommand, ctx?: RequestContext): Promise<Category> {
    return http.requestData<Category>('POST', '/v1/categories', { body: cmd, ctx });
  },

  updateCategory(
    id: string,
    cmd: UpdateCategoryCommand,
    ctx?: RequestContext,
  ): Promise<Category> {
    return http.requestData<Category>('PATCH', `/v1/categories/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteCategory(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/categories/${encodeURIComponent(id)}`, { ctx });
  },

  searchItems(criteria: Criteria, ctx?: RequestContext): Promise<PaginatedApiResponse<CatalogItem>> {
    return http.request<PaginatedApiResponse<CatalogItem>>('POST', '/v1/items/search', {
      body: criteria,
      ctx,
    });
  },

  getItem(id: string, ctx?: RequestContext): Promise<CatalogItem> {
    return http.requestData<CatalogItem>('GET', `/v1/items/${encodeURIComponent(id)}`, { ctx });
  },

  getItemById(id: string, ctx?: RequestContext): Promise<CatalogItem> {
    return http.requestData<CatalogItem>('GET', `/v1/items/${encodeURIComponent(id)}`, { ctx });
  },

  async batchGetItems(ids: string[], ctx?: RequestContext): Promise<CatalogItem[]> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0) return [];
    return http.requestData<CatalogItem[]>('POST', '/v1/items/batch', {
      body: { ids: unique },
      ctx,
    });
  },

  createItem(cmd: CreateCatalogItemCommand, ctx?: RequestContext): Promise<CatalogItem> {
    return http.requestData<CatalogItem>('POST', '/v1/items', { body: cmd, ctx });
  },

  bulkImportItems(
    cmd: BulkImportCatalogItemsCommand,
    ctx?: RequestContext,
  ): Promise<BulkImportResult> {
    return http.requestData<BulkImportResult>('POST', '/v1/items/bulk', {
      body: cmd,
      ctx,
    });
  },

  updateItem(
    id: string,
    cmd: UpdateCatalogItemCommand,
    ctx?: RequestContext,
  ): Promise<CatalogItem> {
    return http.requestData<CatalogItem>('PATCH', `/v1/items/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteItem(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/items/${encodeURIComponent(id)}`, { ctx });
  },

  // Variants
  listVariants(itemId: string, ctx?: RequestContext): Promise<CatalogVariant[]> {
    return http.requestData<CatalogVariant[]>(
      'GET',
      `/v1/items/${encodeURIComponent(itemId)}/variants`,
      { ctx },
    );
  },

  createVariant(
    itemId: string,
    cmd: CreateCatalogVariantCommand,
    ctx?: RequestContext,
  ): Promise<CatalogVariant> {
    return http.requestData<CatalogVariant>(
      'POST',
      `/v1/items/${encodeURIComponent(itemId)}/variants`,
      { body: cmd, ctx },
    );
  },

  updateVariant(
    itemId: string,
    variantId: string,
    cmd: UpdateCatalogVariantCommand,
    ctx?: RequestContext,
  ): Promise<CatalogVariant> {
    return http.requestData<CatalogVariant>(
      'PATCH',
      `/v1/items/${encodeURIComponent(itemId)}/variants/${encodeURIComponent(variantId)}`,
      { body: cmd, ctx },
    );
  },

  deleteVariant(itemId: string, variantId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/items/${encodeURIComponent(itemId)}/variants/${encodeURIComponent(variantId)}`,
      { ctx },
    );
  },

  // Deploy Hooks (SSG)
  listWebhooks(ctx?: RequestContext): Promise<CatalogWebhook[]> {
    return http.requestData<CatalogWebhook[]>('GET', '/v1/webhooks', { ctx });
  },

  createWebhook(
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<CatalogWebhook> {
    return http.requestData<CatalogWebhook>('POST', '/v1/webhooks', { body: payload, ctx });
  },

  updateWebhook(
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<CatalogWebhook> {
    return http.requestData<CatalogWebhook>('PATCH', `/v1/webhooks/${encodeURIComponent(id)}`, {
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
};
