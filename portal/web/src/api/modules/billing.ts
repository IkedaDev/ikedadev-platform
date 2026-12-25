import type {
  BillingSummary,
  CustomerSubscription,
  EmailDelivery,
  Invoice,
  MyPlanResponse,
  PaginatedResponse,
  PaymentGatewayPublicView,
  PaymentRefund,
  PaymentTransaction,
  PlatformRecurringSetupResult,
  PlatformSubscription,
  PlatformSubscriptionCheckoutResult,
  ProcessDueResult,
  SubscriptionLifecycleEvent,
  SubscriptionPlan,
} from '../../types/api';
import { request } from '../http';

export const billingApi = {
  // Billing (Gateways, Plans, Subscriptions, Invoices, Checkouts, Refunds)
  listBillingGateways: async () => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView[] }>(
      'GET',
      '/api/billing/gateways',
    );
    return res.data;
  },

  createBillingGateway: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'POST',
      '/api/billing/gateways',
      { body: payload },
    );
    return res.data;
  },

  updateBillingGateway: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'PATCH',
      `/api/billing/gateways/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteBillingGateway: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/billing/gateways/${encodeURIComponent(id)}`),

  listBillingPlans: async () => {
    const res = await request<{ success: boolean; data: SubscriptionPlan[] }>(
      'GET',
      '/api/billing/plans',
    );
    return res.data;
  },

  createBillingPlan: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: SubscriptionPlan }>(
      'POST',
      '/api/billing/plans',
      { body: payload },
    );
    return res.data;
  },

  updateBillingPlan: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: SubscriptionPlan }>(
      'PATCH',
      `/api/billing/plans/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteBillingPlan: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/billing/plans/${encodeURIComponent(id)}`),

  listBillingSubscriptions: (params?: { status?: string; page?: number; limit?: number }) =>
    request<PaginatedResponse<CustomerSubscription>>('GET', '/api/billing/subscriptions', {
      query: {
        status: params?.status || undefined,
        page: params?.page,
        limit: params?.limit,
      },
    }),

  listExpiringSubscriptions: async (withinDays = 7) => {
    const res = await request<{ success: boolean; data: SubscriptionLifecycleEvent[] }>(
      'GET',
      '/api/billing/subscriptions/expiring-soon',
      { query: { within_days: withinDays }, silent: true },
    );
    return res.data;
  },

  createBillingSubscription: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      '/api/billing/subscriptions',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  pauseBillingSubscription: async (id: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/pause`,
    );
    return res.data;
  },

  resumeBillingSubscription: async (id: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/resume`,
    );
    return res.data;
  },

  cancelBillingSubscription: async (
    id: string,
    payload: { cancel_at_period_end?: boolean; reason?: string },
  ) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/cancel`,
      { body: payload },
    );
    return res.data;
  },

  processDueBillingSubscriptions: async () => {
    const res = await request<{ success: boolean; data: ProcessDueResult }>(
      'POST',
      '/api/billing/subscriptions/process-due',
      { body: {} },
    );
    return res.data;
  },

  getBillingSummary: async (month?: string, signal?: AbortSignal) => {
    const res = await request<{ success: boolean; data: BillingSummary }>(
      'GET',
      '/api/billing/summary',
      {
        query: month ? { month } : undefined,
        signal,
      },
    );
    return res.data;
  },

  listBillingInvoices: (
    params?: { status?: string; booking_id?: string; client_id?: string; page?: number; limit?: number },
    signal?: AbortSignal,
  ) =>
    request<PaginatedResponse<Invoice>>('GET', '/api/billing/invoices', {
      query: {
        status: params?.status || undefined,
        booking_id: params?.booking_id || undefined,
        client_id: params?.client_id || undefined,
        page: params?.page,
        limit: params?.limit,
      },
      signal,
    }),

  listBillingInvoicePayments: async (invoiceId: string, signal?: AbortSignal) => {
    const res = await request<{ success: boolean; data: PaymentTransaction[] }>(
      'GET',
      `/api/billing/invoices/${encodeURIComponent(invoiceId)}/payments`,
      { signal },
    );
    return res.data;
  },

  sendBillingInvoiceReceipt: async (
    invoiceId: string,
    payload?: { email?: string },
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      `/api/billing/invoices/${encodeURIComponent(invoiceId)}/send-receipt`,
      {
        body: payload ?? {},
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  createBillingInvoice: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: Invoice }>('POST', '/api/billing/invoices', {
      body: payload,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
    return res.data;
  },

  voidBillingInvoice: async (id: string) => {
    const res = await request<{ success: boolean; data: Invoice }>(
      'POST',
      `/api/billing/invoices/${encodeURIComponent(id)}/void`,
    );
    return res.data;
  },

  checkoutBillingInvoice: async (
    id: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PaymentTransaction }>(
      'POST',
      `/api/billing/invoices/${encodeURIComponent(id)}/checkout`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  refundBillingPayment: async (
    paymentId: string,
    payload: { amount?: number; reason?: string },
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PaymentRefund }>(
      'POST',
      `/api/billing/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  // Tenant SaaS Self-Service Plan (/api/my-plan)
  getMyPlan: async () => {
    const res = await request<{ success: boolean; data: MyPlanResponse }>('GET', '/api/my-plan');
    return res.data;
  },

  checkoutMyPlan: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscriptionCheckoutResult }>(
      'POST',
      '/api/my-plan/checkout',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  setupMyPlanRecurring: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: PlatformRecurringSetupResult }>(
      'POST',
      '/api/my-plan/recurring',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  cancelMyPlanRecurring: async () => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'DELETE',
      '/api/my-plan/recurring',
    );
    return res.data;
  },
};
