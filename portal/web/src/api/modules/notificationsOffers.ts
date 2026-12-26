import type {
  CreateOfferPayload,
  Criteria,
  EmailDelivery,
  EmailProviderConfig,
  EvaluateOffersPayload,
  FlushPublishHooksResult,
  Offer,
  OfferEvaluationResult,
  OfferRedemption,
  PaginatedResponse,
  PreviewEmailTemplatePayload,
  PublishHookModule,
  PublishHooksSummaryResponse,
  PublishWebhook,
  ResolvedEmailTemplate,
  SendEmailPayload,
  SyncPublishHooksPayload,
  SyncPublishHooksResult,
  TemplatePreviewResult,
  UpdateOfferPayload,
  UpsertEmailProviderConfigPayload,
  UpsertEmailTemplatePayload,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../../types/api';
import { request } from '../http';

export const notificationsOffersApi = {
  // Notifications API — Tenant
  getEmailConfig: async () => {
    const res = await request<{ success: boolean; data: EmailProviderConfig | null }>(
      'GET',
      '/api/notifications/config',
    );
    return res.data;
  },

  upsertEmailConfig: async (payload: UpsertEmailProviderConfigPayload) => {
    const res = await request<{ success: boolean; data: EmailProviderConfig }>(
      'PUT',
      '/api/notifications/config',
      { body: payload },
    );
    return res.data;
  },

  deleteEmailConfig: () => request<void>('DELETE', '/api/notifications/config'),

  sendTestEmail: async (to: string) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/notifications/test',
      { body: { to } },
    );
    return res.data;
  },

  sendEmail: async (payload: SendEmailPayload) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/notifications/send',
      { body: payload },
    );
    return res.data;
  },

  searchEmailDeliveries: (criteria: Criteria) =>
    request<PaginatedResponse<EmailDelivery>>('POST', '/api/notifications/deliveries/search', {
      body: criteria,
    }),

  listEmailTemplates: async () => {
    const res = await request<{ success: boolean; data: ResolvedEmailTemplate[] }>(
      'GET',
      '/api/notifications/templates',
    );
    return res.data;
  },

  upsertEmailTemplate: async (templateKey: string, payload: UpsertEmailTemplatePayload) => {
    const res = await request<{ success: boolean; data: ResolvedEmailTemplate }>(
      'PUT',
      `/api/notifications/templates/${encodeURIComponent(templateKey)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteEmailTemplate: (templateKey: string) =>
    request<void>('DELETE', `/api/notifications/templates/${encodeURIComponent(templateKey)}`),

  previewEmailTemplate: async (payload: PreviewEmailTemplatePayload) => {
    const res = await request<{ success: boolean; data: TemplatePreviewResult }>(
      'POST',
      '/api/notifications/templates/preview',
      { body: payload },
    );
    return res.data;
  },

  // Offers & Coupons API
  searchOffers: (criteria: Criteria) =>
    request<PaginatedResponse<Offer>>('POST', '/api/offers/search', { body: criteria }),

  getOffer: async (id: string) => {
    const res = await request<{ success: boolean; data: Offer }>(
      'GET',
      `/api/offers/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createOffer: async (payload: CreateOfferPayload) => {
    const res = await request<{ success: boolean; data: Offer }>('POST', '/api/offers', {
      body: payload,
    });
    return res.data;
  },

  updateOffer: async (id: string, payload: UpdateOfferPayload) => {
    const res = await request<{ success: boolean; data: Offer }>(
      'PATCH',
      `/api/offers/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteOffer: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/offers/${encodeURIComponent(id)}`),

  listOfferRedemptions: (offerId: string, params?: { page?: number; limit?: number }) =>
    request<PaginatedResponse<OfferRedemption>>(
      'GET',
      `/api/offers/${encodeURIComponent(offerId)}/redemptions`,
      { query: params },
    ),

  reverseOfferRedemption: async (redemptionId: string) => {
    const res = await request<{ success: boolean; data: OfferRedemption }>(
      'POST',
      `/api/offers/redemptions/${encodeURIComponent(redemptionId)}/reverse`,
    );
    return res.data;
  },

  evaluateOffers: async (payload: EvaluateOffersPayload) => {
    const res = await request<{ success: boolean; data: OfferEvaluationResult }>(
      'POST',
      '/api/offers/evaluate',
      { body: payload },
    );
    return res.data;
  },

  listOfferWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/offers/webhooks',
    );
    return res.data;
  },

  createOfferWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/offers/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateOfferWebhook: async (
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
      `/api/offers/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteOfferWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/offers/webhooks/${encodeURIComponent(id)}`),

  testOfferWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/offers/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushOfferWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/offers/webhooks/flush',
    );
    return res.data;
  },

  flushOfferWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/offers/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },

  // Unified Publish Hooks Hub (BFF Aggregator — zero cross-service Rust coupling)
  getPublishHooksSummary: async () => {
    const res = await request<{ success: boolean; data: PublishHooksSummaryResponse }>(
      'GET',
      '/api/publish-hooks/summary',
    );
    return res.data;
  },

  syncPublishHooks: async (payload: SyncPublishHooksPayload) => {
    const res = await request<{ success: boolean; data: SyncPublishHooksResult }>(
      'POST',
      '/api/publish-hooks/sync',
      { body: payload },
    );
    return res.data;
  },

  flushPublishHooks: async (module?: PublishHookModule) => {
    const res = await request<{ success: boolean; data: FlushPublishHooksResult }>(
      'POST',
      '/api/publish-hooks/flush',
      module ? { body: { module } } : undefined,
    );
    return res.data;
  },
};
