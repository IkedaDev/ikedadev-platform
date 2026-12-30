import type {
  ApiKeySummary,
  CreatedApiKey,
  CreatedTenantUserResult,
  Criteria,
  EmailDelivery,
  EmailProviderConfig,
  Invoice,
  NotifyExpiringPlatformResult,
  OnboardTenantPayload,
  OnboardTenantResult,
  PaginatedResponse,
  PaymentGatewayPublicView,
  PlatformBillingOverview,
  PlatformBillingWebhook,
  PlatformBillingWebhookTestResult,
  PlatformCheckoutGatewayOption,
  PlatformRecurringSetupResult,
  PlatformSubscription,
  PlatformSubscriptionCheckoutResult,
  PlatformTenant,
  PlatformTenantsResponse,
  ProvisionSitePayload,
  ProvisionSiteResponse,
  PublishWebhook,
  SendEmailPayload,
  SiteCatalogManifest,
  SyncSitePayload,
  TenantDeployment,
  TenantUser,
  UpdateCustomDomainPayload,
  UpdatePlatformTenantPayload,
  UpsertEmailProviderConfigPayload,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../../types/api';
import { request } from '../http';

export const platformApi = {
  // Platform Super Admin — Tenants
  listPlatformTenants: (params?: {
    search?: string;
    status?: 'ACTIVE' | 'SUSPENDED' | '';
    page?: number;
    limit?: number;
  }) =>
    request<PlatformTenantsResponse>('GET', '/api/platform/tenants', {
      query: {
        search: params?.search,
        status: params?.status || undefined,
        page: params?.page,
        limit: params?.limit,
      },
    }),

  onboardPlatformTenant: async (payload: OnboardTenantPayload) => {
    const res = await request<{ success: boolean; data: OnboardTenantResult }>(
      'POST',
      '/api/platform/tenants/onboard',
      { body: payload },
    );
    return res.data;
  },

  getPlatformTenant: async (id: string) => {
    const res = await request<{ success: boolean; data: PlatformTenant }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  updatePlatformTenant: async (id: string, payload: UpdatePlatformTenantPayload) => {
    const res = await request<{ success: boolean; data: PlatformTenant }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenant: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/platform/tenants/${encodeURIComponent(id)}`),

  listPlatformTenantUsers: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: TenantUser[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users`,
    );
    return res.data;
  },

  createPlatformTenantUser: async (
    tenantId: string,
    payload: {
      email: string;
      full_name: string;
      initial_password?: string;
      roles?: string[];
      must_change_password?: boolean;
    },
  ) => {
    const res = await request<{ success: boolean; data: CreatedTenantUserResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantUser: (tenantId: string, userId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}`,
    ),

  listPlatformTenantApiKeys: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: ApiKeySummary[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    );
    return res.data;
  },

  createPlatformTenantApiKey: async (
    tenantId: string,
    payload: { name: string; scopes: string[]; expires_at?: string | null },
  ) => {
    const res = await request<{ success: boolean; data: CreatedApiKey }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys`,
      { body: payload },
    );
    return res.data;
  },

  revokePlatformTenantApiKey: (tenantId: string, keyId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys/${encodeURIComponent(keyId)}`,
    ),

  // Platform Site Provisioning & Tenant Deployments (Cloudflare Workers)
  listPlatformSiteCatalog: async () => {
    const res = await request<{ success: boolean; data: SiteCatalogManifest }>(
      'GET',
      '/api/platform/site-catalog',
      { silent: true },
    );
    return res.data;
  },

  getPlatformTenantDeployment: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: TenantDeployment | null }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/deployment`,
    );
    return res.data;
  },

  provisionPlatformTenantSite: async (
    tenantId: string,
    payload: ProvisionSitePayload,
  ): Promise<ProvisionSiteResponse> => {
    const res = await request<{
      success: boolean;
      data: TenantDeployment;
      warnings?: string[];
      skipped_modules?: string[];
    }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/deployment/provision`,
      { body: payload, silent: true },
    );
    return {
      deployment: res.data,
      warnings: res.warnings ?? [],
      skipped_modules: res.skipped_modules ?? [],
    };
  },

  syncPlatformTenantSite: async (
    tenantId: string,
    payload?: SyncSitePayload,
  ): Promise<ProvisionSiteResponse> => {
    const res = await request<{
      success: boolean;
      data: TenantDeployment;
      warnings?: string[];
      skipped_modules?: string[];
    }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/deployment/sync`,
      { body: payload ?? {}, silent: true },
    );
    return {
      deployment: res.data,
      warnings: res.warnings ?? [],
      skipped_modules: res.skipped_modules ?? [],
    };
  },

  deletePlatformTenantDeployment: (tenantId: string) =>
    request<{ success: boolean; message?: string }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/deployment`,
      { silent: true },
    ),

  updatePlatformTenantCustomDomain: async (
    tenantId: string,
    payload: UpdateCustomDomainPayload,
  ) => {
    const res = await request<{ success: boolean; data: TenantDeployment }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/deployment/domain`,
      { body: payload },
    );
    return res.data;
  },

  // Platform Tenant Lifecycle Deploy Hooks (Site Rebuild on features/status changes)
  listPlatformTenantWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks`,
    );
    return res.data;
  },

  createPlatformTenantWebhook: async (
    tenantId: string,
    payload: {
      name: string;
      target_url: string;
      events: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantWebhook: async (
    tenantId: string,
    webhookId: string,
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
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantWebhook: (tenantId: string, webhookId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
    ),

  testPlatformTenantWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/test`,
    );
    return res.data;
  },

  flushPlatformTenantWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/flush`,
    );
    return res.data;
  },

  flushPlatformTenantWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/flush`,
    );
    return res.data;
  },

  // Platform Admin: Tenant SaaS Subscriptions & Suspension Billing Webhooks
  getPlatformTenantSubscription: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscription | null }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription`,
    );
    return res.data;
  },

  createPlatformTenantSubscription: async (
    tenantId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantSubscription: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}`,
      { body: payload },
    );
    return res.data;
  },

  listPlatformBillingGateways: async () => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView[] }>(
      'GET',
      '/api/platform/billing-gateways',
    );
    return res.data;
  },

  createPlatformBillingGateway: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'POST',
      '/api/platform/billing-gateways',
      { body: payload },
    );
    return res.data;
  },

  updatePlatformBillingGateway: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'PATCH',
      `/api/platform/billing-gateways/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformBillingGateway: (id: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/billing-gateways/${encodeURIComponent(id)}`,
    ),

  listPlatformTenantSubscriptionGateways: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformCheckoutGatewayOption[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/gateways`,
    );
    return res.data;
  },

  listPlatformTenantSubscriptionInvoices: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: Invoice[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/invoices`,
    );
    return res.data;
  },

  getPlatformBillingOverview: async () => {
    const res = await request<{ success: boolean; data: PlatformBillingOverview }>(
      'GET',
      '/api/platform/billing/overview',
    );
    return res.data;
  },

  checkoutPlatformTenantSubscription: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscriptionCheckoutResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/checkout`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  setupPlatformTenantRecurring: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PlatformRecurringSetupResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/recurring`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  cancelPlatformTenantRecurring: async (tenantId: string, subId: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/recurring`,
    );
    return res.data;
  },

  listPlatformTenantBillingWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
    );
    return res.data;
  },

  createPlatformTenantBillingWebhook: async (
    tenantId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantBillingWebhook: async (
    tenantId: string,
    webhookId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantBillingWebhook: (tenantId: string, webhookId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
    ),

  testPlatformTenantBillingWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhookTestResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}/test`,
    );
    return res.data;
  },

  notifyExpiringPlatformSubscriptions: async (payload?: {
    days_ahead?: number;
    tenant_id?: string;
  }) => {
    const res = await request<{ success: boolean; data: NotifyExpiringPlatformResult }>(
      'POST',
      '/api/platform/billing/notify-expiring',
      { body: payload ?? {} },
    );
    return res.data;
  },

  // Notifications API — Platform (platform:admin only)
  getPlatformEmailConfig: async () => {
    const res = await request<{ success: boolean; data: EmailProviderConfig | null }>(
      'GET',
      '/api/platform/notifications/config',
    );
    return res.data;
  },

  upsertPlatformEmailConfig: async (payload: UpsertEmailProviderConfigPayload) => {
    const res = await request<{ success: boolean; data: EmailProviderConfig }>(
      'PUT',
      '/api/platform/notifications/config',
      { body: payload },
    );
    return res.data;
  },

  deletePlatformEmailConfig: () => request<void>('DELETE', '/api/platform/notifications/config'),

  sendPlatformTestEmail: async (to: string) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/platform/notifications/test',
      { body: { to } },
    );
    return res.data;
  },

  sendPlatformEmail: async (payload: SendEmailPayload) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/platform/notifications/send',
      { body: payload },
    );
    return res.data;
  },

  searchPlatformEmailDeliveries: (criteria: Criteria) =>
    request<PaginatedResponse<EmailDelivery>>(
      'POST',
      '/api/platform/notifications/deliveries/search',
      { body: criteria },
    ),
};
