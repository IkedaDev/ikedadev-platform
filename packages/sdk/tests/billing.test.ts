import { describe, expect, it, vi } from 'vitest';
import { createIkedaClient, IkedaValidationError } from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('BillingModule', () => {
  const baseUrl = 'https://api.ikedadev.test';
  const invoiceId = '11111111-1111-4111-8111-111111111111';

  it('fetches GET /v1/billing/summary with optional period', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          period: '2026-12',
          period_start: '2026-12-01T00:00:00Z',
          period_end: '2027-01-01T00:00:00Z',
          currencies: [
            {
              currency: 'CLP',
              minor_unit_decimals: 0,
              collected_in_period: 150000,
              pending_amount: 50000,
              overdue_amount: 0,
              open_invoices_count: 1,
              partially_paid_invoices_count: 2,
              paid_invoices_count: 5,
              overdue_invoices_count: 0,
              active_subscriptions_count: 3,
              past_due_subscriptions_count: 0,
            },
          ],
        },
        timestamp: '2026-12-25T00:00:00Z',
      }),
    );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_billing_key' },
      fetch: fetchMock,
    });

    const summary = await ikeda.billing.getSummary({ period: '2026-12' });
    expect(summary.period).toBe('2026-12');
    expect(summary.currencies[0]?.partially_paid_invoices_count).toBe(2);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${baseUrl}/billing/v1/billing/summary?period=2026-12`);
    const headers = new Headers(init?.headers);
    expect(headers.get('x-api-key')).toBe('ik_live_billing_key');
  });

  it('lists invoice payments and records partial payments with amount, payment_source, and reference', async () => {
    const tx = {
      id: '44444444-4444-4444-8444-444444444444',
      tenant_id: '22222222-2222-4222-8222-222222222222',
      invoice_id: invoiceId,
      gateway_provider: 'MANUAL',
      payment_source: 'MANUAL',
      external_payment_id: null,
      external_preference_id: null,
      checkout_url: null,
      status: 'APPROVED',
      amount: 25000,
      currency: 'CLP',
      minor_unit_decimals: 0,
      payment_method_type: 'TRANSFER',
      reference: 'TRF-98765',
      failure_code: null,
      failure_message: null,
      raw_provider_payload: {},
      processed_at: '2026-12-25T00:00:00Z',
      created_at: '2026-12-25T00:00:00Z',
      updated_at: '2026-12-25T00:00:00Z',
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: tx, timestamp: '2026-12-25T00:00:00Z' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: [tx], timestamp: '2026-12-25T00:00:00Z' }),
      );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_billing_key' },
      fetch: fetchMock,
    });

    const created = await ikeda.billing.checkoutInvoice(
      invoiceId,
      {
        provider: 'MANUAL',
        amount: 25000,
        payment_source: 'MANUAL',
        payment_method_type: 'TRANSFER',
        reference: 'TRF-98765',
      },
      { idempotencyKey: 'abono-1' },
    );
    expect(created.amount).toBe(25000);
    expect(created.payment_source).toBe('MANUAL');
    expect(created.reference).toBe('TRF-98765');

    const payments = await ikeda.billing.listInvoicePayments(invoiceId);
    expect(payments).toHaveLength(1);
    expect(payments[0]?.reference).toBe('TRF-98765');

    const [checkoutUrl, checkoutInit] = fetchMock.mock.calls[0]!;
    expect(checkoutUrl).toBe(`${baseUrl}/billing/v1/invoices/${invoiceId}/checkout`);
    expect(new Headers(checkoutInit?.headers).get('idempotency-key')).toBe('abono-1');

    const [listUrl] = fetchMock.mock.calls[1]!;
    expect(listUrl).toBe(`${baseUrl}/billing/v1/invoices/${invoiceId}/payments`);

    await expect(ikeda.billing.listInvoicePayments('not-a-uuid')).rejects.toBeInstanceOf(
      IkedaValidationError,
    );
  });
});
