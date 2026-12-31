import type {
  AuthMeResponse,
  BffHealth,
  DashboardSummary,
  PublicBrandingResponse,
  TenantSettingsResponse,
  TenantSettingsUpdate,
} from '../../types/api';
import { request, unwrapData } from '../http';

export const authSettingsApi = {
  login: (payload: { email: string; password: string; tenant_slug?: string }) =>
    request<AuthMeResponse>('POST', '/auth/login', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  getMe: () => request<AuthMeResponse>('GET', '/auth/me', { silent: true }),

  refreshSession: () => request<AuthMeResponse>('POST', '/auth/refresh', { silent: true }),

  logout: () => request<{ success: boolean }>('POST', '/auth/logout'),

  switchTenant: (targetTenantId: string | null) =>
    request<AuthMeResponse>('POST', '/auth/switch-tenant', {
      body: { target_tenant_id: targetTenantId },
    }),

  startViewAs: (userId: string) =>
    request<AuthMeResponse>('POST', '/auth/view-as', {
      body: { user_id: userId },
    }),

  stopViewAs: () => request<AuthMeResponse>('DELETE', '/auth/view-as'),

  changePassword: (payload: { current_password: string; new_password: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/change-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  forgotPassword: (payload: { email: string; tenant_slug?: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/forgot-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  resetPassword: (payload: { token: string; new_password: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/reset-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  health: () => request<BffHealth>('GET', '/health', { silent: true }),

  // Tenant Settings & Public Branding
  getSettings: async (opts?: {
    silent?: boolean;
    skipUnauthorizedHandler?: boolean;
  }): Promise<TenantSettingsResponse> => {
    const res = await request<
      TenantSettingsResponse | { success: boolean; data: TenantSettingsResponse }
    >('GET', '/api/settings', {
      silent: opts?.silent ?? true,
      skipUnauthorizedHandler: opts?.skipUnauthorizedHandler,
    });
    return unwrapData(res);
  },

  updateSettings: async (payload: TenantSettingsUpdate): Promise<TenantSettingsResponse> => {
    const res = await request<
      TenantSettingsResponse | { success: boolean; data: TenantSettingsResponse }
    >('PATCH', '/api/settings', { body: payload });
    return unwrapData(res);
  },

  getPublicBranding: async (
    slug: string,
    opts?: { signal?: AbortSignal },
  ): Promise<PublicBrandingResponse> => {
    const safeSlug = encodeURIComponent(slug.trim().toLowerCase());
    const res = await request<
      PublicBrandingResponse | { success: boolean; data: PublicBrandingResponse }
    >('GET', `/api/branding/${safeSlug}`, {
      silent: true,
      skipUnauthorizedHandler: true,
      signal: opts?.signal,
    });
    return unwrapData(res);
  },

  // Dashboard
  getDashboard: async () => {
    const res = await request<{ success: boolean; data: DashboardSummary }>(
      'GET',
      '/api/dashboard',
    );
    return res.data;
  },
};
