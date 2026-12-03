import { config } from '../config.js';
import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  CreateApiKeyCommand,
  CreateTenantCommand,
  CreateTenantUserCommand,
  CreatedApiKey,
  CreatedTenantUser,
  PaginatedApiResponse,
  Tenant,
  TenantUser,
  UpdateTenantCommand,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'identity-api',
  baseUrl: config.IDENTITY_API_URL,
});

export interface IdentityTenantRequestOptions {
  ctx?: RequestContext;
  apiKeyOverride?: string;
}

export interface ListTenantsParams {
  search?: string;
  status?: string;
  created_after?: string;
  page?: number;
  limit?: number;
}

export const identityClient = {
  health: () => http.health(),

  listTenants(
    params: ListTenantsParams,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<Tenant>> {
    return http.request<PaginatedApiResponse<Tenant>>('GET', '/v1/tenants', {
      query: params as Record<string, string | number | boolean | undefined | null>,
      ctx,
    });
  },

  createTenant(cmd: CreateTenantCommand, ctx?: RequestContext): Promise<Tenant> {
    return http.requestData<Tenant>('POST', '/v1/tenants', {
      body: cmd,
      ctx,
    });
  },

  getTenant(tenantId: string, opts?: IdentityTenantRequestOptions): Promise<Tenant> {
    return http.requestData<Tenant>('GET', `/v1/tenants/${encodeURIComponent(tenantId)}`, {
      ctx: opts?.ctx,
      apiKeyOverride: opts?.apiKeyOverride,
    });
  },

  patchTenant(
    tenantId: string,
    cmd: UpdateTenantCommand,
    opts?: IdentityTenantRequestOptions,
  ): Promise<Tenant> {
    return http.requestData<Tenant>('PATCH', `/v1/tenants/${encodeURIComponent(tenantId)}`, {
      body: cmd,
      ctx: opts?.ctx,
      apiKeyOverride: opts?.apiKeyOverride,
    });
  },

  deleteTenant(tenantId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/tenants/${encodeURIComponent(tenantId)}`, { ctx });
  },

  listTenantUsers(tenantId: string, ctx?: RequestContext): Promise<TenantUser[]> {
    return http.requestData<TenantUser[]>(
      'GET',
      `/v1/tenants/${encodeURIComponent(tenantId)}/users`,
      { ctx },
    );
  },

  createTenantUser(
    tenantId: string,
    cmd: CreateTenantUserCommand,
    ctx?: RequestContext,
  ): Promise<CreatedTenantUser> {
    return http.requestData<CreatedTenantUser>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/users`,
      { body: cmd, ctx },
    );
  },

  deleteTenantUser(tenantId: string, userId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}`,
      { ctx },
    );
  },

  listTenantApiKeys(tenantId: string, ctx?: RequestContext): Promise<ApiKeySummary[]> {
    return http.requestData<ApiKeySummary[]>(
      'GET',
      `/v1/tenants/${encodeURIComponent(tenantId)}/api-keys`,
      { ctx },
    );
  },

  createTenantApiKey(
    tenantId: string,
    cmd: CreateApiKeyCommand,
    ctx?: RequestContext,
  ): Promise<CreatedApiKey> {
    return http.requestData<CreatedApiKey>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/api-keys`,
      { body: cmd, ctx },
    );
  },

  revokeTenantApiKey(tenantId: string, keyId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/tenants/${encodeURIComponent(tenantId)}/api-keys/${encodeURIComponent(keyId)}`,
      { ctx },
    );
  },

  listUsers(ctx?: RequestContext): Promise<TenantUser[]> {
    return http.requestData<TenantUser[]>('GET', '/v1/users', { ctx });
  },

  createUser(cmd: CreateTenantUserCommand, ctx?: RequestContext): Promise<TenantUser> {
    return http.requestData<TenantUser>('POST', '/v1/users', { body: cmd, ctx });
  },

  updateUserRoles(id: string, roles: string[], ctx?: RequestContext): Promise<TenantUser> {
    return http.requestData<TenantUser>(
      'PATCH',
      `/v1/users/${encodeURIComponent(id)}/roles`,
      { body: { roles }, ctx },
    );
  },

  deleteUser(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/users/${encodeURIComponent(id)}`, { ctx });
  },

  listApiKeyScopes(ctx?: RequestContext): Promise<ApiKeyScopeCatalog> {
    return http.requestData<ApiKeyScopeCatalog>('GET', '/v1/api-keys/scopes', { ctx });
  },

  listApiKeys(ctx?: RequestContext): Promise<ApiKeySummary[]> {
    return http.requestData<ApiKeySummary[]>('GET', '/v1/api-keys', { ctx });
  },

  createApiKey(cmd: CreateApiKeyCommand, ctx?: RequestContext): Promise<CreatedApiKey> {
    return http.requestData<CreatedApiKey>('POST', '/v1/api-keys', { body: cmd, ctx });
  },

  revokeApiKey(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/api-keys/${encodeURIComponent(id)}`, { ctx });
  },
};
