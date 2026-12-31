import { config } from '../config.js';
import type {
  AdminCreateCustomerAccountCommand,
  AdminCreatedCustomerAccountResponse,
  AdminIssuedActivationTokenResponse,
  AdminListCustomerAccountsQuery,
  AdminUpdateCustomerAccountCommand,
  ApiKeyScopeCatalog,
  ApiKeySummary,
  CreateApiKeyCommand,
  CreateTenantCommand,
  CreateTenantUserCommand,
  CreatedApiKey,
  CreatedTenantUser,
  CustomerAccountView,
  CustomerAuthConfig,
  CustomerOAuthProviderAdminView,
  PaginatedApiResponse,
  PublishWebhook,
  RevokeCustomerSessionsResult,
  Tenant,
  TenantBrandingSettings,
  TenantUser,
  UpdateTenantCommand,
  UpsertCustomerAuthConfigCommand,
  UpsertCustomerOAuthProviderCommand,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../types/platform.js';

export interface CreateTenantWebhookCommand {
  name: string;
  target_url: string;
  events?: string[];
  is_active?: boolean;
  trigger_mode?: WebhookTriggerMode;
  cooldown_seconds?: number;
}

export interface UpdateTenantWebhookCommand {
  name?: string;
  target_url?: string;
  events?: string[];
  is_active?: boolean;
  trigger_mode?: WebhookTriggerMode;
  cooldown_seconds?: number;
}
import { ServiceHttpClient, type RequestContext } from './http.js';
import type {
  PatchTenantDeploymentCommand,
  TenantDeployment,
  UpsertTenantDeploymentCommand,
} from '../provisioning/types.js';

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

  /**
   * Public pre-auth branding lookup (`GET /v1/tenants/by-slug/{slug}/branding`).
   * Never sends `Authorization` or `X-Api-Key`.
   */
  getPublicTenantBranding(slug: string): Promise<TenantBrandingSettings> {
    return http.requestData<TenantBrandingSettings>(
      'GET',
      `/v1/tenants/by-slug/${encodeURIComponent(slug)}/branding`,
      { timeoutMs: 5_000 },
    );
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

  listTenantUsers(
    tenantId: string,
    ctx?: RequestContext,
    apiKeyOverride?: string,
  ): Promise<TenantUser[]> {
    return http.requestData<TenantUser[]>(
      'GET',
      `/v1/tenants/${encodeURIComponent(tenantId)}/users`,
      { ctx, apiKeyOverride },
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

  getTenantDeployment(tenantId: string, ctx?: RequestContext): Promise<TenantDeployment> {
    return http.requestData<TenantDeployment>(
      'GET',
      `/v1/tenants/${encodeURIComponent(tenantId)}/deployment`,
      { ctx },
    );
  },

  upsertTenantDeployment(
    tenantId: string,
    cmd: UpsertTenantDeploymentCommand,
    ctx?: RequestContext,
  ): Promise<TenantDeployment> {
    return http.requestData<TenantDeployment>(
      'PUT',
      `/v1/tenants/${encodeURIComponent(tenantId)}/deployment`,
      { body: cmd, ctx },
    );
  },

  patchTenantDeployment(
    tenantId: string,
    cmd: PatchTenantDeploymentCommand,
    ctx?: RequestContext,
  ): Promise<TenantDeployment> {
    return http.requestData<TenantDeployment>(
      'PATCH',
      `/v1/tenants/${encodeURIComponent(tenantId)}/deployment`,
      { body: cmd, ctx },
    );
  },

  deleteTenantDeployment(tenantId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/tenants/${encodeURIComponent(tenantId)}/deployment`,
      { ctx },
    );
  },

  listTenantWebhooks(tenantId: string, ctx?: RequestContext): Promise<PublishWebhook[]> {
    return http.requestData<PublishWebhook[]>(
      'GET',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks`,
      { ctx },
    );
  },

  createTenantWebhook(
    tenantId: string,
    cmd: CreateTenantWebhookCommand,
    ctx?: RequestContext,
  ): Promise<PublishWebhook> {
    return http.requestData<PublishWebhook>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks`,
      { body: cmd, ctx },
    );
  },

  updateTenantWebhook(
    tenantId: string,
    webhookId: string,
    cmd: UpdateTenantWebhookCommand,
    ctx?: RequestContext,
  ): Promise<PublishWebhook> {
    return http.requestData<PublishWebhook>(
      'PATCH',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { body: cmd, ctx },
    );
  },

  deleteTenantWebhook(tenantId: string, webhookId: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { ctx },
    );
  },

  testTenantWebhook(
    tenantId: string,
    webhookId: string,
    ctx?: RequestContext,
  ): Promise<WebhookTestResult> {
    return http.requestData<WebhookTestResult>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/test`,
      { ctx },
    );
  },

  flushAllTenantWebhooks(tenantId: string, ctx?: RequestContext): Promise<WebhookFlushSummary> {
    return http.requestData<WebhookFlushSummary>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks/flush`,
      { ctx },
    );
  },

  flushTenantWebhook(
    tenantId: string,
    webhookId: string,
    ctx?: RequestContext,
  ): Promise<WebhookFlushSummary> {
    return http.requestData<WebhookFlushSummary>(
      'POST',
      `/v1/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/flush`,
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

  // Customer Auth B2C Admin (`/v1/customer-auth/admin/*`)
  getCustomerAuthConfig(ctx?: RequestContext): Promise<CustomerAuthConfig> {
    return http.requestData<CustomerAuthConfig>('GET', '/v1/customer-auth/admin/config', { ctx });
  },

  upsertCustomerAuthConfig(
    cmd: UpsertCustomerAuthConfigCommand,
    ctx?: RequestContext,
  ): Promise<CustomerAuthConfig> {
    return http.requestData<CustomerAuthConfig>('PUT', '/v1/customer-auth/admin/config', {
      body: cmd,
      ctx,
    });
  },

  listCustomerAuthProviders(ctx?: RequestContext): Promise<CustomerOAuthProviderAdminView[]> {
    return http.requestData<CustomerOAuthProviderAdminView[]>(
      'GET',
      '/v1/customer-auth/admin/providers',
      { ctx },
    );
  },

  upsertCustomerAuthProvider(
    provider: string,
    cmd: UpsertCustomerOAuthProviderCommand,
    ctx?: RequestContext,
  ): Promise<CustomerOAuthProviderAdminView> {
    return http.requestData<CustomerOAuthProviderAdminView>(
      'PUT',
      `/v1/customer-auth/admin/providers/${encodeURIComponent(provider)}`,
      { body: cmd, ctx },
    );
  },

  deleteCustomerAuthProvider(provider: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/customer-auth/admin/providers/${encodeURIComponent(provider)}`,
      { ctx },
    );
  },

  listCustomerAuthAccounts(
    query: AdminListCustomerAccountsQuery,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<CustomerAccountView>> {
    return http.request<PaginatedApiResponse<CustomerAccountView>>(
      'GET',
      '/v1/customer-auth/admin/accounts',
      {
        query: query as Record<string, string | number | boolean | undefined | null>,
        ctx,
      },
    );
  },

  createCustomerAuthAccount(
    cmd: AdminCreateCustomerAccountCommand,
    ctx?: RequestContext,
  ): Promise<AdminCreatedCustomerAccountResponse> {
    return http.requestData<AdminCreatedCustomerAccountResponse>(
      'POST',
      '/v1/customer-auth/admin/accounts',
      { body: cmd, ctx },
    );
  },

  issueCustomerAuthActivationToken(
    id: string,
    ctx?: RequestContext,
  ): Promise<AdminIssuedActivationTokenResponse> {
    return http.requestData<AdminIssuedActivationTokenResponse>(
      'POST',
      `/v1/customer-auth/admin/accounts/${encodeURIComponent(id)}/activation-token`,
      { ctx },
    );
  },

  updateCustomerAuthAccount(
    id: string,
    cmd: AdminUpdateCustomerAccountCommand,
    ctx?: RequestContext,
  ): Promise<CustomerAccountView> {
    return http.requestData<CustomerAccountView>(
      'PATCH',
      `/v1/customer-auth/admin/accounts/${encodeURIComponent(id)}`,
      { body: cmd, ctx },
    );
  },

  revokeCustomerAuthAccountSessions(
    id: string,
    ctx?: RequestContext,
  ): Promise<RevokeCustomerSessionsResult> {
    return http.requestData<RevokeCustomerSessionsResult>(
      'POST',
      `/v1/customer-auth/admin/accounts/${encodeURIComponent(id)}/revoke-sessions`,
      { ctx },
    );
  },

  deleteCustomerAuthAccount(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/customer-auth/admin/accounts/${encodeURIComponent(id)}`,
      { ctx },
    );
  },
};
