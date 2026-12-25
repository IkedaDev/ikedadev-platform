import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import { assertUuid, type HttpClient } from '../http.js';
import type {
  BillingSummary,
  CreateCheckoutPayload,
  CreateInvoicePayload,
  GetBillingSummaryParams,
  Invoice,
  PaymentTransaction,
} from '../types/billing.js';
import type { Criteria, PaginatedResult, RequestOptions } from '../types/core.js';

/**
 * Multi-currency billing, invoices, partial payments, and financial summary module (`services/billing-api`).
 */
export class BillingModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Returns multi-currency financial KPI summary for a calendar month (`GET /v1/billing/summary`).
   */
  public async getSummary(
    params?: GetBillingSummaryParams,
    options?: RequestOptions,
  ): Promise<BillingSummary> {
    const res = await this.http.requestData<BillingSummary>({
      service: 'billing',
      method: 'GET',
      path: '/v1/billing/summary',
      query: {
        period: params?.period,
      },
      options,
    });
    return res.data;
  }

  /**
   * Creates an invoice with immutable line-item snapshots (`POST /v1/invoices`).
   */
  public async createInvoice(
    payload: CreateInvoicePayload,
    options?: RequestOptions,
  ): Promise<Invoice> {
    const res = await this.http.requestData<Invoice>({
      service: 'billing',
      method: 'POST',
      path: '/v1/invoices',
      body: payload,
      options,
    });
    return res.data;
  }

  /**
   * Retrieves a single invoice by UUID (`GET /v1/invoices/{id}`).
   */
  public async getInvoice(invoiceId: string, options?: RequestOptions): Promise<Invoice> {
    const id = assertUuid(invoiceId, 'invoiceId');
    const res = await this.http.requestData<Invoice>({
      service: 'billing',
      method: 'GET',
      path: `/v1/invoices/${id}`,
      options,
    });
    return res.data;
  }

  /**
   * Searches invoices using dynamic `Criteria` (`POST /v1/invoices/search`).
   */
  public async searchInvoices(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<Invoice>> {
    return this.http.requestPaginated<Invoice>({
      service: 'billing',
      method: 'POST',
      path: '/v1/invoices/search',
      body: resolveCriteria(input),
      options,
    });
  }

  /**
   * Voids an unpaid invoice (`POST /v1/invoices/{id}/void`).
   */
  public async voidInvoice(invoiceId: string, options?: RequestOptions): Promise<Invoice> {
    const id = assertUuid(invoiceId, 'invoiceId');
    const res = await this.http.requestData<Invoice>({
      service: 'billing',
      method: 'POST',
      path: `/v1/invoices/${id}/void`,
      options,
    });
    return res.data;
  }

  /**
   * Lists all payment transactions (including partial payments / abonos) for an invoice
   * (`GET /v1/invoices/{id}/payments`).
   */
  public async listInvoicePayments(
    invoiceId: string,
    options?: RequestOptions,
  ): Promise<PaymentTransaction[]> {
    const id = assertUuid(invoiceId, 'invoiceId');
    const res = await this.http.requestData<PaymentTransaction[]>({
      service: 'billing',
      method: 'GET',
      path: `/v1/invoices/${id}/payments`,
      options,
    });
    return res.data;
  }

  /**
   * Initiates a full or partial payment/checkout for an invoice (`POST /v1/invoices/{id}/checkout`),
   * supporting `amount`, `payment_source` (`GATEWAY`/`MANUAL`/`VOUCHER`/`GIFTCARD`/`CREDIT`),
   * and `reference`.
   */
  public async checkoutInvoice(
    invoiceId: string,
    payload: CreateCheckoutPayload,
    options?: RequestOptions,
  ): Promise<PaymentTransaction> {
    const id = assertUuid(invoiceId, 'invoiceId');
    const res = await this.http.requestData<PaymentTransaction>({
      service: 'billing',
      method: 'POST',
      path: `/v1/invoices/${id}/checkout`,
      body: payload,
      options,
    });
    return res.data;
  }
}
