import { config } from '../config.js';
import type {
  CreateOfferCommand,
  Criteria,
  EvaluateOffersUpstreamCommand,
  Offer,
  OfferEvaluationResult,
  OfferRedemption,
  OfferWebhook,
  PaginatedApiResponse,
  PublicActiveOffer,
  RedeemOffersUpstreamCommand,
  RedeemOffersUpstreamResponse,
  UpdateOfferCommand,
  WebhookFlushSummary,
  WebhookTestResult,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'offers-api',
  baseUrl: config.OFFERS_API_URL,
});

export interface OffersClientPort {
  health: () => ReturnType<ServiceHttpClient['health']>;
  searchOffers: (
    criteria: Criteria,
    ctx?: RequestContext,
  ) => Promise<PaginatedApiResponse<Offer>>;
  getOffer: (id: string, ctx?: RequestContext) => Promise<Offer>;
  createOffer: (cmd: CreateOfferCommand, ctx?: RequestContext) => Promise<Offer>;
  updateOffer: (id: string, cmd: UpdateOfferCommand, ctx?: RequestContext) => Promise<Offer>;
  deleteOffer: (id: string, ctx?: RequestContext) => Promise<void>;
  listPublicActive: (ctx?: RequestContext) => Promise<PublicActiveOffer[]>;
  evaluate: (
    cmd: EvaluateOffersUpstreamCommand,
    ctx?: RequestContext,
  ) => Promise<OfferEvaluationResult>;
  redeem: (
    cmd: RedeemOffersUpstreamCommand,
    idempotencyKey: string,
    ctx?: RequestContext,
  ) => Promise<RedeemOffersUpstreamResponse>;
  reverseRedemption: (id: string, ctx?: RequestContext) => Promise<OfferRedemption>;
  listRedemptions: (
    offerId: string,
    params: { page?: number; limit?: number },
    ctx?: RequestContext,
  ) => Promise<PaginatedApiResponse<OfferRedemption>>;
  listWebhooks: (ctx?: RequestContext) => Promise<OfferWebhook[]>;
  createWebhook: (payload: Record<string, unknown>, ctx?: RequestContext) => Promise<OfferWebhook>;
  updateWebhook: (
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ) => Promise<OfferWebhook>;
  deleteWebhook: (id: string, ctx?: RequestContext) => Promise<void>;
  testWebhook: (id: string, ctx?: RequestContext) => Promise<WebhookTestResult>;
  flushAllWebhooks: (ctx?: RequestContext) => Promise<WebhookFlushSummary>;
  flushWebhook: (id: string, ctx?: RequestContext) => Promise<WebhookFlushSummary>;
}

export const offersClient: OffersClientPort = {
  health: () => http.health(),

  searchOffers(criteria, ctx) {
    return http.request<PaginatedApiResponse<Offer>>('POST', '/v1/offers/search', {
      body: criteria,
      ctx,
    });
  },

  getOffer(id, ctx) {
    return http.requestData<Offer>('GET', `/v1/offers/${encodeURIComponent(id)}`, { ctx });
  },

  createOffer(cmd, ctx) {
    return http.requestData<Offer>('POST', '/v1/offers', { body: cmd, ctx });
  },

  updateOffer(id, cmd, ctx) {
    return http.requestData<Offer>('PATCH', `/v1/offers/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deleteOffer(id, ctx) {
    return http.request<void>('DELETE', `/v1/offers/${encodeURIComponent(id)}`, { ctx });
  },

  listPublicActive(ctx) {
    return http.requestData<PublicActiveOffer[]>('GET', '/v1/offers/active', { ctx });
  },

  evaluate(cmd, ctx) {
    return http.requestData<OfferEvaluationResult>('POST', '/v1/offers/evaluate', {
      body: cmd,
      ctx,
    });
  },

  redeem(cmd, idempotencyKey, ctx) {
    return http.requestData<RedeemOffersUpstreamResponse>('POST', '/v1/offers/redeem', {
      body: cmd,
      extraHeaders: { 'Idempotency-Key': idempotencyKey },
      ctx,
    });
  },

  reverseRedemption(id, ctx) {
    return http.requestData<OfferRedemption>(
      'POST',
      `/v1/offers/redemptions/${encodeURIComponent(id)}/reverse`,
      { ctx },
    );
  },

  listRedemptions(offerId, params, ctx) {
    const qs = new URLSearchParams();
    if (params.page !== undefined) qs.set('page', String(params.page));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return http.request<PaginatedApiResponse<OfferRedemption>>(
      'GET',
      `/v1/offers/${encodeURIComponent(offerId)}/redemptions${suffix}`,
      { ctx },
    );
  },

  listWebhooks(ctx) {
    return http.requestData<OfferWebhook[]>('GET', '/v1/webhooks', { ctx });
  },

  createWebhook(payload, ctx) {
    return http.requestData<OfferWebhook>('POST', '/v1/webhooks', { body: payload, ctx });
  },

  updateWebhook(id, payload, ctx) {
    return http.requestData<OfferWebhook>('PATCH', `/v1/webhooks/${encodeURIComponent(id)}`, {
      body: payload,
      ctx,
    });
  },

  deleteWebhook(id, ctx) {
    return http.request<void>('DELETE', `/v1/webhooks/${encodeURIComponent(id)}`, { ctx });
  },

  testWebhook(id, ctx) {
    return http.requestData<WebhookTestResult>(
      'POST',
      `/v1/webhooks/${encodeURIComponent(id)}/test`,
      { ctx },
    );
  },

  flushAllWebhooks(ctx) {
    return http.requestData<WebhookFlushSummary>('POST', '/v1/webhooks/flush', { ctx });
  },

  flushWebhook(id, ctx) {
    return http.requestData<WebhookFlushSummary>(
      'POST',
      `/v1/webhooks/${encodeURIComponent(id)}/flush`,
      { ctx },
    );
  },
};
