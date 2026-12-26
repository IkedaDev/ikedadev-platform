import { config } from '../config.js';
import type {
  Criteria,
  EmailDelivery,
  EmailProviderConfigPublicView,
  PaginatedApiResponse,
  ResolvedEmailTemplate,
  TemplatePreviewResult,
} from '../types/platform.js';
import { ServiceHttpClient, UpstreamApiError, type RequestContext } from './http.js';

export function getNotificationsBaseUrl(): string | undefined {
  return config.NOTIFICATIONS_API_URL ?? config.EMAIL_API_URL;
}

let cachedClient: ServiceHttpClient | null = null;
let cachedBaseUrl: string | undefined;

function getHttpClient(): ServiceHttpClient | null {
  const baseUrl = getNotificationsBaseUrl();
  if (!baseUrl) return null;
  if (!cachedClient || cachedBaseUrl !== baseUrl) {
    cachedBaseUrl = baseUrl;
    cachedClient = new ServiceHttpClient({
      serviceName: 'notifications-api',
      baseUrl,
    });
  }
  return cachedClient;
}

function requireClient(): ServiceHttpClient {
  const client = getHttpClient();
  if (!client) {
    throw new UpstreamApiError(
      'notifications-api',
      503,
      'El servicio de notificaciones (NOTIFICATIONS_API_URL) no está configurado.',
      undefined,
      'NOTIFICATIONS_NOT_CONFIGURED',
    );
  }
  return client;
}

export interface NotificationsRequestOpts {
  ctx?: RequestContext;
  apiKeyOverride?: string;
  idempotencyKey?: string;
}

export const notificationsClient = {
  isConfigured(): boolean {
    return Boolean(getNotificationsBaseUrl());
  },

  async health(): Promise<{ ok: boolean; status: number }> {
    const client = getHttpClient();
    if (!client) {
      // Unconfigured optional service behaves like an unmounted monolith feature (404)
      return { ok: true, status: 404 };
    }
    return client.health();
  },

  // =========================================================================
  // Tenant-scoped endpoints (require features.notifications)
  // =========================================================================
  getEmailConfig(ctx?: RequestContext): Promise<EmailProviderConfigPublicView | null> {
    return requireClient().requestData<EmailProviderConfigPublicView | null>(
      'GET',
      '/v1/email/config',
      { ctx },
    );
  },

  upsertEmailConfig(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<EmailProviderConfigPublicView> {
    return requireClient().requestData<EmailProviderConfigPublicView>('PUT', '/v1/email/config', {
      body: cmd,
      ctx,
    });
  },

  deleteEmailConfig(ctx?: RequestContext): Promise<void> {
    return requireClient().request<void>('DELETE', '/v1/email/config', { ctx });
  },

  sendEmail(
    cmd: Record<string, unknown>,
    opts?: NotificationsRequestOpts,
  ): Promise<EmailDelivery> {
    return requireClient().requestData<EmailDelivery>('POST', '/v1/email/send', {
      body: cmd,
      ctx: opts?.ctx,
      apiKeyOverride: opts?.apiKeyOverride,
      extraHeaders: opts?.idempotencyKey
        ? { 'Idempotency-Key': opts.idempotencyKey }
        : undefined,
    });
  },

  sendTestEmail(to: string, ctx?: RequestContext): Promise<EmailDelivery> {
    return requireClient().requestData<EmailDelivery>('POST', '/v1/email/test', {
      body: { to },
      ctx,
    });
  },

  listTemplates(ctx?: RequestContext): Promise<ResolvedEmailTemplate[]> {
    return requireClient().requestData<ResolvedEmailTemplate[]>('GET', '/v1/templates', { ctx });
  },

  upsertTemplate(
    templateKey: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<ResolvedEmailTemplate> {
    return requireClient().requestData<ResolvedEmailTemplate>(
      'PUT',
      `/v1/templates/${encodeURIComponent(templateKey)}`,
      { body: cmd, ctx },
    );
  },

  deleteTemplate(templateKey: string, ctx?: RequestContext): Promise<void> {
    return requireClient().request<void>(
      'DELETE',
      `/v1/templates/${encodeURIComponent(templateKey)}`,
      { ctx },
    );
  },

  previewTemplate(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<TemplatePreviewResult> {
    return requireClient().requestData<TemplatePreviewResult>('POST', '/v1/templates/preview', {
      body: cmd,
      ctx,
    });
  },

  searchDeliveries(
    criteria: Criteria,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<EmailDelivery>> {
    return requireClient().request<PaginatedApiResponse<EmailDelivery>>(
      'POST',
      '/v1/deliveries/search',
      { body: criteria, ctx },
    );
  },

  // =========================================================================
  // Platform-scoped endpoints (platform:admin only, exempt from features.notifications)
  // =========================================================================
  getPlatformEmailConfig(ctx?: RequestContext): Promise<EmailProviderConfigPublicView | null> {
    return requireClient().requestData<EmailProviderConfigPublicView | null>(
      'GET',
      '/v1/platform/email/config',
      { ctx },
    );
  },

  upsertPlatformEmailConfig(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<EmailProviderConfigPublicView> {
    return requireClient().requestData<EmailProviderConfigPublicView>(
      'PUT',
      '/v1/platform/email/config',
      { body: cmd, ctx },
    );
  },

  deletePlatformEmailConfig(ctx?: RequestContext): Promise<void> {
    return requireClient().request<void>('DELETE', '/v1/platform/email/config', { ctx });
  },

  sendPlatformEmail(
    cmd: Record<string, unknown>,
    opts?: NotificationsRequestOpts,
  ): Promise<EmailDelivery> {
    return requireClient().requestData<EmailDelivery>('POST', '/v1/platform/email/send', {
      body: cmd,
      ctx: opts?.ctx,
      apiKeyOverride: opts?.apiKeyOverride,
      extraHeaders: opts?.idempotencyKey
        ? { 'Idempotency-Key': opts.idempotencyKey }
        : undefined,
    });
  },

  sendPlatformTestEmail(to: string, ctx?: RequestContext): Promise<EmailDelivery> {
    return requireClient().requestData<EmailDelivery>('POST', '/v1/platform/email/test', {
      body: { to },
      ctx,
    });
  },

  searchPlatformDeliveries(
    criteria: Criteria,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<EmailDelivery>> {
    return requireClient().request<PaginatedApiResponse<EmailDelivery>>(
      'POST',
      '/v1/platform/deliveries/search',
      { body: criteria, ctx },
    );
  },
};
