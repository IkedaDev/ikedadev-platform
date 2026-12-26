import { config } from '../config.js';
import type {
  BillingSummary,
  Criteria,
  CustomerSubscription,
  Invoice,
  PaginatedApiResponse,
  PaymentGatewayPublicView,
  PaymentRefund,
  PaymentTransaction,
  PlatformBillingWebhook,
  PlatformBillingWebhookTestResult,
  PlatformCheckoutGatewayOption,
  PlatformRecurringSetupResult,
  PlatformSubscription,
  PlatformSubscriptionCheckoutResult,
  ProcessDueResult,
  SubscriptionLifecycleEvent,
  SubscriptionPlan,
} from '../types/platform.js';
import { ServiceHttpClient, type RequestContext } from './http.js';

const http = new ServiceHttpClient({
  serviceName: 'billing-api',
  baseUrl: config.BILLING_API_URL,
});

export const billingClient = {
  health: () => http.health(),

  // Gateways
  listGateways(ctx?: RequestContext): Promise<PaymentGatewayPublicView[]> {
    return http.requestData<PaymentGatewayPublicView[]>('GET', '/v1/gateways', { ctx });
  },

  createGateway(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PaymentGatewayPublicView> {
    return http.requestData<PaymentGatewayPublicView>('POST', '/v1/gateways', {
      body: cmd,
      ctx,
    });
  },

  updateGateway(
    id: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PaymentGatewayPublicView> {
    return http.requestData<PaymentGatewayPublicView>(
      'PATCH',
      `/v1/gateways/${encodeURIComponent(id)}`,
      { body: cmd, ctx },
    );
  },

  deleteGateway(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/gateways/${encodeURIComponent(id)}`, { ctx });
  },

  // Platform Collector Gateways (platform:admin only)
  listPlatformGateways(ctx?: RequestContext): Promise<PaymentGatewayPublicView[]> {
    return http.requestData<PaymentGatewayPublicView[]>('GET', '/v1/platform/gateways', { ctx });
  },

  createPlatformGateway(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PaymentGatewayPublicView> {
    return http.requestData<PaymentGatewayPublicView>('POST', '/v1/platform/gateways', {
      body: cmd,
      ctx,
    });
  },

  updatePlatformGateway(
    id: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PaymentGatewayPublicView> {
    return http.requestData<PaymentGatewayPublicView>(
      'PATCH',
      `/v1/platform/gateways/${encodeURIComponent(id)}`,
      { body: cmd, ctx },
    );
  },

  deletePlatformGateway(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/platform/gateways/${encodeURIComponent(id)}`, {
      ctx,
    });
  },

  // Plans
  listPlans(ctx?: RequestContext): Promise<SubscriptionPlan[]> {
    return http.requestData<SubscriptionPlan[]>('GET', '/v1/plans', { ctx });
  },

  createPlan(cmd: Record<string, unknown>, ctx?: RequestContext): Promise<SubscriptionPlan> {
    return http.requestData<SubscriptionPlan>('POST', '/v1/plans', { body: cmd, ctx });
  },

  updatePlan(
    id: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<SubscriptionPlan> {
    return http.requestData<SubscriptionPlan>('PATCH', `/v1/plans/${encodeURIComponent(id)}`, {
      body: cmd,
      ctx,
    });
  },

  deletePlan(id: string, ctx?: RequestContext): Promise<void> {
    return http.request<void>('DELETE', `/v1/plans/${encodeURIComponent(id)}`, { ctx });
  },

  // Customer Subscriptions
  searchSubscriptions(
    criteria: Criteria,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<CustomerSubscription>> {
    return http.request<PaginatedApiResponse<CustomerSubscription>>(
      'POST',
      '/v1/subscriptions/search',
      { body: criteria, ctx },
    );
  },

  getSubscription(id: string, ctx?: RequestContext): Promise<CustomerSubscription> {
    return http.requestData<CustomerSubscription>(
      'GET',
      `/v1/subscriptions/${encodeURIComponent(id)}`,
      { ctx },
    );
  },

  createSubscription(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<CustomerSubscription> {
    return http.requestData<CustomerSubscription>('POST', '/v1/subscriptions', {
      body: cmd,
      ctx,
      extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
  },

  pauseSubscription(id: string, ctx?: RequestContext): Promise<CustomerSubscription> {
    return http.requestData<CustomerSubscription>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(id)}/pause`,
      { ctx },
    );
  },

  resumeSubscription(id: string, ctx?: RequestContext): Promise<CustomerSubscription> {
    return http.requestData<CustomerSubscription>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(id)}/resume`,
      { ctx },
    );
  },

  cancelSubscription(
    id: string,
    cmd: { cancel_at_period_end?: boolean; reason?: string },
    ctx?: RequestContext,
  ): Promise<CustomerSubscription> {
    return http.requestData<CustomerSubscription>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(id)}/cancel`,
      { body: cmd, ctx },
    );
  },

  processDueSubscriptions(
    cmd?: { as_of?: string },
    ctx?: RequestContext,
  ): Promise<ProcessDueResult> {
    return http.requestData<ProcessDueResult>('POST', '/v1/subscriptions/process-due', {
      body: cmd ?? {},
      ctx,
    });
  },

  listExpiringSubscriptions(
    withinDays = 7,
    ctx?: RequestContext,
  ): Promise<SubscriptionLifecycleEvent[]> {
    return http.requestData<SubscriptionLifecycleEvent[]>('GET', '/v1/subscriptions/expiring-soon', {
      query: { within_days: withinDays },
      ctx,
    });
  },

  // Invoices & Payments
  getBillingSummary(month?: string, ctx?: RequestContext): Promise<BillingSummary> {
    return http.requestData<BillingSummary>('GET', '/v1/billing/summary', {
      query: month ? { month } : undefined,
      ctx,
    });
  },

  listInvoicePayments(invoiceId: string, ctx?: RequestContext): Promise<PaymentTransaction[]> {
    return http.requestData<PaymentTransaction[]>(
      'GET',
      `/v1/invoices/${encodeURIComponent(invoiceId)}/payments`,
      { ctx },
    );
  },

  searchInvoices(
    criteria: Criteria,
    ctx?: RequestContext,
  ): Promise<PaginatedApiResponse<Invoice>> {
    return http.request<PaginatedApiResponse<Invoice>>('POST', '/v1/invoices/search', {
      body: criteria,
      ctx,
    });
  },

  getInvoice(id: string, ctx?: RequestContext): Promise<Invoice> {
    return http.requestData<Invoice>('GET', `/v1/invoices/${encodeURIComponent(id)}`, { ctx });
  },

  createInvoice(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<Invoice> {
    return http.requestData<Invoice>('POST', '/v1/invoices', {
      body: cmd,
      ctx,
      extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
  },

  voidInvoice(id: string, ctx?: RequestContext): Promise<Invoice> {
    return http.requestData<Invoice>('POST', `/v1/invoices/${encodeURIComponent(id)}/void`, {
      ctx,
    });
  },

  checkoutInvoice(
    id: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PaymentTransaction> {
    return http.requestData<PaymentTransaction>(
      'POST',
      `/v1/invoices/${encodeURIComponent(id)}/checkout`,
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  refundPayment(
    paymentId: string,
    cmd: { amount?: number; reason?: string },
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PaymentRefund> {
    return http.requestData<PaymentRefund>(
      'POST',
      `/v1/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  // Platform Subscriptions
  getCurrentPlatformSubscription(ctx?: RequestContext): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>('GET', '/v1/platform-subscription', { ctx });
  },

  listCurrentPlatformSubscriptionInvoices(
    limit = 50,
    ctx?: RequestContext,
  ): Promise<Invoice[]> {
    return http.requestData<Invoice[]>('GET', '/v1/platform-subscription/invoices', {
      query: { limit },
      ctx,
    });
  },

  listCurrentPlatformSubscriptionGateways(
    ctx?: RequestContext,
  ): Promise<PlatformCheckoutGatewayOption[]> {
    return http.requestData<PlatformCheckoutGatewayOption[]>(
      'GET',
      '/v1/platform-subscription/gateways',
      { ctx },
    );
  },

  checkoutCurrentPlatformSubscription(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PlatformSubscriptionCheckoutResult> {
    return http.requestData<PlatformSubscriptionCheckoutResult>(
      'POST',
      '/v1/platform-subscription/checkout',
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  setupCurrentPlatformRecurring(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PlatformRecurringSetupResult> {
    return http.requestData<PlatformRecurringSetupResult>(
      'POST',
      '/v1/platform-subscription/recurring',
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  cancelCurrentPlatformRecurring(ctx?: RequestContext): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>(
      'DELETE',
      '/v1/platform-subscription/recurring',
      { ctx },
    );
  },

  listAllPlatformSubscriptions(
    ctx?: RequestContext,
    apiKeyOverride?: string,
  ): Promise<PlatformSubscription[]> {
    return http.requestData<PlatformSubscription[]>('GET', '/v1/platform-subscriptions', {
      ctx,
      apiKeyOverride,
    });
  },

  listPlatformSubscriptionInvoices(
    params?: { platform_subscription_id?: string; limit?: number },
    ctx?: RequestContext,
  ): Promise<Invoice[]> {
    return http.requestData<Invoice[]>('GET', '/v1/platform-subscriptions/invoices', {
      query: {
        platform_subscription_id: params?.platform_subscription_id,
        limit: params?.limit ?? 50,
      },
      ctx,
    });
  },

  getPlatformSubscriptionForTenant(
    tenantId: string,
    ctx?: RequestContext,
  ): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>(
      'GET',
      `/v1/platform-subscriptions/tenant/${encodeURIComponent(tenantId)}`,
      { ctx },
    );
  },

  createPlatformSubscription(
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>('POST', '/v1/platform-subscriptions', {
      body: cmd,
      ctx,
    });
  },

  updatePlatformSubscription(
    subId: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>(
      'PATCH',
      `/v1/platform-subscriptions/${encodeURIComponent(subId)}`,
      { body: cmd, ctx },
    );
  },

  listPlatformCheckoutGateways(ctx?: RequestContext): Promise<PlatformCheckoutGatewayOption[]> {
    return http.requestData<PlatformCheckoutGatewayOption[]>(
      'GET',
      '/v1/platform-subscriptions/gateways',
      { ctx },
    );
  },

  checkoutPlatformSubscription(
    subId: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PlatformSubscriptionCheckoutResult> {
    return http.requestData<PlatformSubscriptionCheckoutResult>(
      'POST',
      `/v1/platform-subscriptions/${encodeURIComponent(subId)}/checkout`,
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  setupPlatformRecurring(
    subId: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
    idempotencyKey?: string,
  ): Promise<PlatformRecurringSetupResult> {
    return http.requestData<PlatformRecurringSetupResult>(
      'POST',
      `/v1/platform-subscriptions/${encodeURIComponent(subId)}/recurring`,
      {
        body: cmd,
        ctx,
        extraHeaders: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
  },

  cancelPlatformRecurring(
    subId: string,
    targetTenantId: string,
    ctx?: RequestContext,
  ): Promise<PlatformSubscription> {
    return http.requestData<PlatformSubscription>(
      'DELETE',
      `/v1/platform-subscriptions/${encodeURIComponent(subId)}/recurring`,
      {
        query: { target_tenant_id: targetTenantId },
        ctx,
      },
    );
  },

  // Platform Billing Webhooks (platform:admin only)
  listPlatformBillingWebhooks(
    tenantId: string,
    ctx?: RequestContext,
  ): Promise<PlatformBillingWebhook[]> {
    return http.requestData<PlatformBillingWebhook[]>(
      'GET',
      `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
      { ctx },
    );
  },

  createPlatformBillingWebhook(
    tenantId: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PlatformBillingWebhook> {
    return http.requestData<PlatformBillingWebhook>(
      'POST',
      `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
      { body: cmd, ctx },
    );
  },

  updatePlatformBillingWebhook(
    tenantId: string,
    webhookId: string,
    cmd: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<PlatformBillingWebhook> {
    return http.requestData<PlatformBillingWebhook>(
      'PATCH',
      `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
      { body: cmd, ctx },
    );
  },

  deletePlatformBillingWebhook(
    tenantId: string,
    webhookId: string,
    ctx?: RequestContext,
  ): Promise<void> {
    return http.request<void>(
      'DELETE',
      `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
      { ctx },
    );
  },

  testPlatformBillingWebhook(
    tenantId: string,
    webhookId: string,
    ctx?: RequestContext,
  ): Promise<PlatformBillingWebhookTestResult> {
    return http.requestData<PlatformBillingWebhookTestResult>(
      'POST',
      `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}/test`,
      { ctx },
    );
  },

  processDuePlatformSubscriptions(
    cmd: { grace_period_days?: number },
    ctx?: RequestContext,
  ): Promise<{
    evaluated: number;
    transitioned_to_past_due: number;
    transitioned_to_suspended: number;
    skipped_protected_tenants: number;
    transitions: Array<{
      subscription_id: string;
      tenant_id: string;
      plan_code: string;
      previous_status: string;
      new_status: string;
      event: string;
    }>;
  }> {
    return http.requestData('POST', '/v1/platform-subscriptions/process-due', {
      body: cmd,
      ctx,
    });
  },
};
