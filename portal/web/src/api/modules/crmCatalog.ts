import type {
  BulkCatalogItemInput,
  BulkClientInput,
  BulkImportResult,
  CatalogItem,
  CatalogItemMutationPayload,
  CatalogVariant,
  CatalogVariantMutationPayload,
  Category,
  Client,
  ClientBookingsHistory,
  ClientCustomField,
  ClientTag,
  Criteria,
  CustomFieldType,
  DuplicateMode,
  ExportResponse,
  PaginatedResponse,
  PublishWebhook,
  TagTone,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../../types/api';
import { request } from '../http';

export const crmCatalogApi = {
  // CRM Clients
  searchClients: (criteria: Criteria) =>
    request<PaginatedResponse<Client>>('POST', '/api/clients/search', { body: criteria }),

  createClient: async (payload: {
    full_name: string;
    email?: string | null;
    phone?: string | null;
    tax_id?: string | null;
    address?: string | null;
    notes?: string | null;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: Client }>('POST', '/api/clients', {
      body: payload,
    });
    return res.data;
  },

  updateClient: async (
    id: string,
    payload: Partial<{
      full_name: string;
      email: string | null;
      phone: string | null;
      tax_id: string | null;
      address: string | null;
      notes: string | null;
      is_active: boolean;
      tags: string[];
      metadata: Record<string, unknown>;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: Client }>('PATCH', `/api/clients/${id}`, {
      body: payload,
    });
    return res.data;
  },

  deleteClient: (id: string) => request<{ success: boolean }>('DELETE', `/api/clients/${id}`),

  bulkImportClients: async (payload: {
    duplicate_mode: DuplicateMode;
    items: BulkClientInput[];
  }): Promise<BulkImportResult> => {
    const res = await request<{ success: boolean; data: BulkImportResult }>(
      'POST',
      '/api/clients/bulk',
      { body: payload, silent: true },
    );
    return res.data;
  },

  exportClients: async (params?: {
    search?: string;
    tag?: string;
    is_active?: boolean;
  }): Promise<ExportResponse<Client>> => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.tag?.trim()) qs.set('tag', params.tag.trim());
    if (typeof params?.is_active === 'boolean') qs.set('is_active', String(params.is_active));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<ExportResponse<Client>>('GET', `/api/clients/export${suffix}`);
  },

  listClientCustomFields: async (options?: { silent?: boolean }): Promise<ClientCustomField[]> => {
    const res = await request<{ success: boolean; data: ClientCustomField[] }>(
      'GET',
      '/api/clients/custom-fields',
      { silent: options?.silent },
    );
    return res.data;
  },

  createClientCustomField: async (payload: {
    label: string;
    key?: string;
    field_type: CustomFieldType;
    options?: string[];
    placeholder?: string | null;
    is_required?: boolean;
    sort_order?: number;
  }): Promise<ClientCustomField> => {
    const res = await request<{ success: boolean; data: ClientCustomField }>(
      'POST',
      '/api/clients/custom-fields',
      { body: payload },
    );
    return res.data;
  },

  updateClientCustomField: async (
    id: string,
    payload: Partial<{
      label: string;
      field_type: CustomFieldType;
      options: string[];
      placeholder: string | null;
      is_required: boolean;
      sort_order: number;
    }>,
  ): Promise<ClientCustomField> => {
    const res = await request<{ success: boolean; data: ClientCustomField }>(
      'PATCH',
      `/api/clients/custom-fields/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteClientCustomField: (id: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/clients/custom-fields/${encodeURIComponent(id)}`,
    ),

  listClientTags: async (options?: { silent?: boolean }): Promise<ClientTag[]> => {
    const res = await request<{ success: boolean; data: ClientTag[] }>('GET', '/api/clients/tags', {
      silent: options?.silent,
    });
    return res.data;
  },

  createClientTag: async (payload: { name: string; tone?: TagTone }): Promise<ClientTag> => {
    const res = await request<{ success: boolean; data: ClientTag }>('POST', '/api/clients/tags', {
      body: payload,
    });
    return res.data;
  },

  updateClientTag: async (
    id: string,
    payload: Partial<{ name: string; tone: TagTone }>,
  ): Promise<ClientTag> => {
    const res = await request<{ success: boolean; data: ClientTag }>(
      'PATCH',
      `/api/clients/tags/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteClientTag: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/clients/tags/${encodeURIComponent(id)}`),

  getClientBookings: async (
    clientId: string,
    options?: { silent?: boolean },
  ): Promise<ClientBookingsHistory> => {
    const res = await request<{ success: boolean; data: ClientBookingsHistory }>(
      'GET',
      `/api/clients/${encodeURIComponent(clientId)}/bookings`,
      { silent: options?.silent },
    );
    return res.data;
  },

  // Catalog Categories & Items
  listCategories: async () => {
    const res = await request<{ success: boolean; data: Category[] }>('GET', '/api/categories');
    return res.data;
  },

  createCategory: async (payload: {
    name: string;
    slug: string;
    description?: string | null;
    display_order?: number;
  }) => {
    const res = await request<{ success: boolean; data: Category }>('POST', '/api/categories', {
      body: payload,
    });
    return res.data;
  },

  updateCategory: async (
    id: string,
    payload: Partial<{
      name: string;
      slug: string;
      description: string | null;
      display_order: number;
      is_active: boolean;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: Category }>(
      'PATCH',
      `/api/categories/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCategory: (id: string) => request<{ success: boolean }>('DELETE', `/api/categories/${id}`),

  searchItems: (criteria: Criteria) =>
    request<PaginatedResponse<CatalogItem>>('POST', '/api/items/search', { body: criteria }),

  createItem: async (payload: CatalogItemMutationPayload) => {
    const res = await request<{ success: boolean; data: CatalogItem }>('POST', '/api/items', {
      body: payload,
    });
    return res.data;
  },

  updateItem: async (id: string, payload: CatalogItemMutationPayload) => {
    const res = await request<{ success: boolean; data: CatalogItem }>(
      'PATCH',
      `/api/items/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteItem: (id: string) => request<{ success: boolean }>('DELETE', `/api/items/${id}`),

  getItem: async (id: string): Promise<CatalogItem> => {
    const res = await request<{ success: boolean; data: CatalogItem }>('GET', `/api/items/${id}`);
    return res.data;
  },

  listItemVariants: async (itemId: string): Promise<CatalogVariant[]> => {
    const res = await request<{ success: boolean; data: CatalogVariant[] }>(
      'GET',
      `/api/items/${itemId}/variants`,
    );
    return res.data;
  },

  createItemVariant: async (
    itemId: string,
    payload: CatalogVariantMutationPayload & { name: string },
  ): Promise<CatalogVariant> => {
    const res = await request<{ success: boolean; data: CatalogVariant }>(
      'POST',
      `/api/items/${itemId}/variants`,
      { body: payload },
    );
    return res.data;
  },

  updateItemVariant: async (
    itemId: string,
    variantId: string,
    payload: CatalogVariantMutationPayload,
  ): Promise<CatalogVariant> => {
    const res = await request<{ success: boolean; data: CatalogVariant }>(
      'PATCH',
      `/api/items/${itemId}/variants/${variantId}`,
      { body: payload },
    );
    return res.data;
  },

  deleteItemVariant: (itemId: string, variantId: string) =>
    request<{ success: boolean }>('DELETE', `/api/items/${itemId}/variants/${variantId}`),

  bulkImportItems: async (payload: {
    duplicate_mode: DuplicateMode;
    items: BulkCatalogItemInput[];
  }): Promise<BulkImportResult> => {
    const res = await request<{ success: boolean; data: BulkImportResult }>(
      'POST',
      '/api/items/bulk',
      { body: payload, silent: true },
    );
    return res.data;
  },

  exportItems: async (params?: {
    search?: string;
    item_type?: string;
    category_id?: string;
  }): Promise<ExportResponse<CatalogItem>> => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.item_type && params.item_type !== 'ALL') qs.set('item_type', params.item_type);
    if (params?.category_id) qs.set('category_id', params.category_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<ExportResponse<CatalogItem>>('GET', `/api/items/export${suffix}`);
  },

  // Catalog Deploy Hooks (SSG)
  listCatalogWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/catalog/webhooks',
    );
    return res.data;
  },

  createCatalogWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/catalog/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateCatalogWebhook: async (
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
      `/api/catalog/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCatalogWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/catalog/webhooks/${encodeURIComponent(id)}`),

  testCatalogWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/catalog/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushCatalogWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/catalog/webhooks/flush',
    );
    return res.data;
  },

  flushCatalogWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/catalog/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },
};
