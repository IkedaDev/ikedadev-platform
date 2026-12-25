import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  CreatedApiKey,
  PaginatedResponse,
  TelemetryEvent,
  TelemetryEventKind,
  TelemetryMetricsSummary,
  TenantUser,
  TrackEventInput,
} from '../../types/api';
import { request } from '../http';

export const identityTelemetryApi = {
  // Identity
  listUsers: async () => {
    const res = await request<{ success: boolean; data: TenantUser[] }>(
      'GET',
      '/api/identity/users',
    );
    return res.data;
  },

  createUser: async (payload: {
    email: string;
    full_name: string;
    initial_password?: string;
    temporary_password?: string;
    roles: string[];
    must_change_password?: boolean;
  }) => {
    const res = await request<{ success: boolean; data: TenantUser }>(
      'POST',
      '/api/identity/users',
      { body: payload },
    );
    return res.data;
  },

  deleteUser: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/identity/users/${id}`),

  updateUserRoles: async (id: string, roles: string[]) => {
    const res = await request<{ success: boolean; data: TenantUser }>(
      'PATCH',
      `/api/identity/users/${id}/roles`,
      { body: { roles } },
    );
    return res.data;
  },

  listApiKeyScopes: async () => {
    const res = await request<{ success: boolean; data: ApiKeyScopeCatalog }>(
      'GET',
      '/api/identity/api-keys/scopes',
    );
    return res.data;
  },

  listApiKeys: async () => {
    const res = await request<{ success: boolean; data: ApiKeySummary[] }>(
      'GET',
      '/api/identity/api-keys',
    );
    return res.data;
  },

  createApiKey: async (payload: { name: string; scopes: string[] }) => {
    const res = await request<{ success: boolean; data: CreatedApiKey }>(
      'POST',
      '/api/identity/api-keys',
      { body: payload },
    );
    return res.data;
  },

  revokeApiKey: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/identity/api-keys/${id}`),

  // Telemetry & Audit
  trackTelemetryEvents: async (events: TrackEventInput[]) => {
    const res = await request<{ success: boolean; data: { accepted: number } }>(
      'POST',
      '/api/telemetry/track',
      { body: { events }, silent: true },
    );
    return res.data;
  },

  listTelemetryEvents: (params?: {
    page?: number;
    limit?: number;
    kind?: TelemetryEventKind;
    event_name?: string;
    source?: string;
  }) =>
    request<PaginatedResponse<TelemetryEvent>>('GET', '/api/telemetry/events', {
      query: params,
    }),

  getClientTimeline: (
    clientId: string,
    params?: {
      page?: number;
      limit?: number;
      kind?: TelemetryEventKind;
    },
    options?: { silent?: boolean },
  ) =>
    request<PaginatedResponse<TelemetryEvent>>(
      'GET',
      `/api/telemetry/clients/${encodeURIComponent(clientId)}/timeline`,
      { query: params, silent: options?.silent },
    ),

  getTelemetryMetrics: async (params?: {
    from?: string;
    to?: string;
    kind?: TelemetryEventKind;
    source?: string;
  }) => {
    const res = await request<{
      success: boolean;
      data: TelemetryMetricsSummary;
      meta?: { from: string; to: string };
    }>('GET', '/api/telemetry/metrics', {
      query: params,
    });
    return res.data;
  },
};
