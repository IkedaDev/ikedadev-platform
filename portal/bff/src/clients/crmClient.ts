import { config } from '../config.js';
import type {
  BulkImportClientsCommand,
  BulkImportResult,
  Client,
  ClientCustomField,
  ClientTag,
  CreateClientCommand,
  CreateClientTagCommand,
  CreateCustomFieldCommand,
  Criteria,
  PaginatedApiResponse,
  UpdateClientCommand,
  UpdateClientTagCommand,
  UpdateCustomFieldCommand,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'crm-api',
  baseUrl: config.CRM_API_URL,
});

export const crmClient = {
  health: () => http.health(),

  searchClients(criteria: Criteria, ctx?: RequestContext): Promise<PaginatedApiResponse<Client>> {
    return http.request<PaginatedApiResponse<Client>>('POST', '/v1/clients/search', {
      body: criteria,
      ctx,
    });
  },

  getClient(id: string, ctx?: RequestContext): Promise<Client> {
    return http.requestData<Client>('GET', `/v1/clients/${encodeURIComponent(id)}`, { ctx });
  },

  createClient(cmd: CreateClientCommand, ctx?: RequestContext): Promise<Client> {
    return http.requestData<Client>('POST', '/v1/clients', { body: cmd, ctx });
  },

  bulkImportClients(
    cmd: BulkImportClientsCommand,
    ctx?: RequestContext,
  ): Promise<BulkImportResult> {
    return http.requestData<BulkImportResult>('POST', '/v1/clients/bulk', {
      body: cmd,
      ctx,
    });
  },

  updateClient(id: string, cmd: UpdateClientCommand, ctx?: RequestContext): Promise<Client> {
    return http.requestData<Client>('PATCH', `/v1/clients/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteClient(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/clients/${encodeURIComponent(id)}`, { ctx });
  },

  listCustomFields(ctx?: RequestContext): Promise<ClientCustomField[]> {
    return http.requestData<ClientCustomField[]>('GET', '/v1/custom-fields', { ctx });
  },

  createCustomField(
    cmd: CreateCustomFieldCommand,
    ctx?: RequestContext,
  ): Promise<ClientCustomField> {
    return http.requestData<ClientCustomField>('POST', '/v1/custom-fields', {
      body: cmd,
      ctx,
    });
  },

  updateCustomField(
    id: string,
    cmd: UpdateCustomFieldCommand,
    ctx?: RequestContext,
  ): Promise<ClientCustomField> {
    return http.requestData<ClientCustomField>(
      'PATCH',
      `/v1/custom-fields/${encodeURIComponent(id)}`,
      {
        body: cmd,
        ctx,
      },
    );
  },

  deleteCustomField(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/custom-fields/${encodeURIComponent(id)}`, { ctx });
  },

  listTags(ctx?: RequestContext): Promise<ClientTag[]> {
    return http.requestData<ClientTag[]>('GET', '/v1/tags', { ctx });
  },

  createTag(cmd: CreateClientTagCommand, ctx?: RequestContext): Promise<ClientTag> {
    return http.requestData<ClientTag>('POST', '/v1/tags', { body: cmd, ctx });
  },

  updateTag(id: string, cmd: UpdateClientTagCommand, ctx?: RequestContext): Promise<ClientTag> {
    return http.requestData<ClientTag>('PATCH', `/v1/tags/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteTag(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/tags/${encodeURIComponent(id)}`, { ctx });
  },

  async findByIds(ids: string[], ctx?: RequestContext): Promise<Client[]> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0) return [];
    const res = await this.searchClients(
      {
        filter: {
          and: [{ field: 'id', operator: 'in', value: unique }],
        },
        pagination: { page: 1, limit: Math.min(unique.length, 100) },
      },
      ctx,
    );
    return res.data;
  },
};
