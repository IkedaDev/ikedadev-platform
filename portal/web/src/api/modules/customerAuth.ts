import type {
  AdminCreateCustomerAccountCommand,
  AdminCreateCustomerAccountResult,
  AdminIssueActivationLinkCommand,
  AdminIssueActivationLinkResult,
  AdminListCustomerAccountsParams,
  AdminUpdateCustomerAccountCommand,
  CustomerAccountView,
  CustomerAuthConfig,
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderKey,
  PaginatedResponse,
  RevokeCustomerSessionsResult,
  UpsertCustomerAuthConfigCommand,
  UpsertCustomerOAuthProviderCommand,
} from '../../types/api';
import { request } from '../http';

export const customerAuthApi = {
  getCustomerAuthConfig: async (signal?: AbortSignal) => {
    const res = await request<{ data: CustomerAuthConfig }>(
      'GET',
      '/api/customer-auth/config',
      { signal },
    );
    return res.data;
  },

  upsertCustomerAuthConfig: async (payload: UpsertCustomerAuthConfigCommand) => {
    const res = await request<{ data: CustomerAuthConfig }>(
      'PUT',
      '/api/customer-auth/config',
      { body: payload },
    );
    return res.data;
  },

  listCustomerAuthProviders: async (signal?: AbortSignal) => {
    const res = await request<{ data: CustomerOAuthProviderAdminView[] }>(
      'GET',
      '/api/customer-auth/providers',
      { signal },
    );
    return res.data;
  },

  upsertCustomerAuthProvider: async (
    provider: CustomerOAuthProviderKey,
    payload: UpsertCustomerOAuthProviderCommand,
  ) => {
    const res = await request<{ data: CustomerOAuthProviderAdminView }>(
      'PUT',
      `/api/customer-auth/providers/${encodeURIComponent(provider)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCustomerAuthProvider: (provider: CustomerOAuthProviderKey) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/customer-auth/providers/${encodeURIComponent(provider)}`,
    ),

  listCustomerAuthAccounts: (
    params?: AdminListCustomerAccountsParams,
    signal?: AbortSignal,
  ) => {
    const query: Record<string, string | number | undefined> = {
      q: params?.q,
      is_active:
        typeof params?.is_active === 'boolean' ? String(params.is_active) : undefined,
      crm_client_id: params?.crm_client_id,
      page: params?.page,
      limit: params?.limit,
    };
    return request<PaginatedResponse<CustomerAccountView>>(
      'GET',
      '/api/customer-auth/accounts',
      { query, signal },
    );
  },

  updateCustomerAuthAccount: async (
    id: string,
    payload: AdminUpdateCustomerAccountCommand,
  ) => {
    const res = await request<{ data: CustomerAccountView }>(
      'PATCH',
      `/api/customer-auth/accounts/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  createCustomerAuthAccount: async (payload: AdminCreateCustomerAccountCommand) => {
    const res = await request<{ data: AdminCreateCustomerAccountResult }>(
      'POST',
      '/api/customer-auth/accounts',
      { body: payload },
    );
    return res.data;
  },

  issueCustomerAuthActivationLink: async (
    id: string,
    payload: AdminIssueActivationLinkCommand,
  ) => {
    const res = await request<{ data: AdminIssueActivationLinkResult }>(
      'POST',
      `/api/customer-auth/accounts/${encodeURIComponent(id)}/activation-link`,
      { body: payload },
    );
    return res.data;
  },

  revokeCustomerAuthAccountSessions: async (id: string) => {
    const res = await request<{ data: RevokeCustomerSessionsResult }>(
      'POST',
      `/api/customer-auth/accounts/${encodeURIComponent(id)}/revoke-sessions`,
    );
    return res.data;
  },

  deleteCustomerAuthAccount: (id: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/customer-auth/accounts/${encodeURIComponent(id)}`,
    ),
};
