import { createIkedaClient, type CustomerAccountView, type Invoice } from '@ikedadev/sdk';
import type { AstroCookies } from 'astro';
import { describe, expect, it, vi } from 'vitest';
import {
  computeInvoiceBreakdown,
  formatMoney,
  getReusableInvoiceCheckoutUrl,
  sanitizeCheckoutUrl,
  summarizeCustomerInvoices,
} from '../src/lib/billing';
import { dispatchCustomerAuthEmail } from '../src/lib/customer-email';
import {
  ensureCrmClientLinked,
  isAllowedOAuthProvider,
  mapCustomerAuthError,
} from '../src/lib/customer-session';
import { resolveSiteSettings } from '../src/lib/site-settings';

function createMemoryCookies(): AstroCookies {
  const store = new Map<string, string>();
  return {
    get: (name: string) => (store.has(name) ? { value: store.get(name)! } : undefined),
    has: (name: string) => store.has(name),
    set: (name: string, value: string) => {
      store.set(name, value);
    },
    delete: (name: string) => {
      store.delete(name);
    },
  } as unknown as AstroCookies;
}

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    tenant_id: '22222222-2222-4222-8222-222222222222',
    invoice_number: 'INV-2026-0001',
    client_id: '33333333-3333-4333-8333-333333333333',
    subscription_id: null,
    platform_subscription_id: null,
    booking_id: null,
    status: 'OPEN',
    currency: 'CLP',
    minor_unit_decimals: 0,
    subtotal: 45000,
    discount_total: 0,
    tax_total: 7185,
    total_amount: 45000,
    amount_paid: 0,
    amount_refunded: 0,
    due_at: null,
    paid_at: null,
    voided_at: null,
    notes: null,
    metadata: {},
    items: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        tenant_id: '22222222-2222-4222-8222-222222222222',
        invoice_id: '11111111-1111-4111-8111-111111111111',
        source_item_id: null,
        source_variant_id: null,
        applied_offer_id: null,
        description_snapshot: 'Masaje Descontracturante 60 min',
        sku_snapshot: 'KOAN-SRV-001',
        quantity: 1,
        unit_price_snapshot: 45000,
        discount_amount_snapshot: 0,
        tax_rate_bps: 1900,
        tax_included: true,
        line_subtotal: 37815,
        line_tax: 7185,
        line_total: 45000,
        metadata: {},
        created_at: '2026-12-20T12:00:00Z',
      },
    ],
    created_at: '2026-12-20T12:00:00Z',
    updated_at: '2026-12-20T12:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<CustomerAccountView> = {}): CustomerAccountView {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    tenant_id: '22222222-2222-4222-8222-222222222222',
    email: 'cliente@koanstudio.demo',
    full_name: 'Sofía Méndez',
    avatar_url: null,
    email_verified_at: null,
    is_active: true,
    crm_client_id: null,
    has_password: true,
    metadata: {},
    last_login_at: null,
    created_at: '2026-12-20T12:00:00Z',
    updated_at: '2026-12-20T12:00:00Z',
    identities: [],
    ...overrides,
  };
}

describe('Customer Auth, Anti-Account Takeover, Billing & Site Settings', () => {
  it('summarizes multi-currency invoices without ever adding distinct currencies together', () => {
    const clpPaid = makeInvoice({ status: 'PAID', total_amount: 45000, amount_paid: 45000 });
    const clpPartial = makeInvoice({
      id: '11111111-1111-4111-8111-111111111112',
      status: 'PARTIALLY_PAID',
      total_amount: 50000,
      amount_paid: 20000,
    });
    const usdOpen = makeInvoice({
      id: '11111111-1111-4111-8111-111111111113',
      currency: 'USD',
      minor_unit_decimals: 2,
      status: 'OPEN',
      total_amount: 10000,
      amount_paid: 0,
    });

    const summary = summarizeCustomerInvoices([clpPaid, clpPartial, usdOpen]);
    expect(summary).toHaveLength(2);

    const clp = summary.find((s) => s.currency === 'CLP');
    const usd = summary.find((s) => s.currency === 'USD');
    expect(clp?.totalPaid).toBe(65000);
    expect(clp?.totalPending).toBe(30000);
    expect(clp?.partiallyPaidCount).toBe(1);
    expect(clp?.paidCount).toBe(1);

    expect(usd?.totalPending).toBe(10000);
    expect(usd?.openCount).toBe(1);
    expect(formatMoney(10000, 'USD', 2)).toContain('100,00 USD');
    expect(formatMoney(45000, 'CLP', 0)).toContain('45.000 CLP');
  });

  it('computes Neto / IVA / Total breakdown and strictly validates reusable checkout_url', () => {
    const partial = makeInvoice({
      status: 'PARTIALLY_PAID',
      total_amount: 50000,
      amount_paid: 20000,
      tax_total: 7983,
      metadata: {
        checkout_url: 'https://www.mercadopago.cl/checkout/v1/redirect?pref_id=123',
        checkout_amount: 30000,
      },
    });

    const bd = computeInvoiceBreakdown(partial);
    expect(bd.amountDue).toBe(30000);
    expect(bd.progressPercent).toBe(40);
    expect(bd.netTotal).toBe(42017);
    expect(bd.taxRateSummary).toContain('19%');

    expect(getReusableInvoiceCheckoutUrl(partial)).toBe(
      'https://www.mercadopago.cl/checkout/v1/redirect?pref_id=123',
    );

    // Rejects mismatched checkout_amount
    const stale = makeInvoice({
      status: 'PARTIALLY_PAID',
      total_amount: 50000,
      amount_paid: 20000,
      metadata: {
        checkout_url: 'https://www.mercadopago.cl/checkout/v1/redirect?pref_id=old',
        checkout_amount: 50000,
      },
    });
    expect(getReusableInvoiceCheckoutUrl(stale)).toBeNull();

    // Rejects non-https schemes
    expect(sanitizeCheckoutUrl('http://insecure.example.com/pay')).toBeNull();
    expect(sanitizeCheckoutUrl('javascript:alert(1)')).toBeNull();
  });

  it('enforces Anti-Account Takeover in ensureCrmClientLinked when email is unverified', async () => {
    const existingCrmId = '77777777-7777-4777-8777-777777777777';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              id: existingCrmId,
              tenant_id: '22222222-2222-4222-8222-222222222222',
              full_name: 'Cliente Existente',
              email: 'cliente@koanstudio.demo',
              phone: null,
              notes: null,
              created_at: '2026-12-01T00:00:00Z',
              updated_at: '2026-12-01T00:00:00Z',
            },
          ],
          pagination: {
            page: 1,
            limit: 1,
            total_items: 1,
            total_pages: 1,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: '2026-12-25T10:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    const cookies = createMemoryCookies();
    const unverifiedCustomer = makeCustomer({ email_verified_at: null, crm_client_id: null });

    const result = await ensureCrmClientLinked(
      client,
      { accessToken: 'at_1', refreshToken: 'rt_1', customer: unverifiedCustomer },
      cookies,
      new URL('https://koan.example.com/login'),
    );

    // Must NOT link existing CRM client when email is unverified
    expect(result.customer.crm_client_id).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only CRM search, no linkCrmClient call
  });

  it('validates OAuth provider allowlist, site_settings sanitization, and SDK email dispatch', async () => {
    expect(isAllowedOAuthProvider('google')).toBe(true);
    expect(isAllowedOAuthProvider('facebook')).toBe(true);
    expect(isAllowedOAuthProvider('evil-idp')).toBe(false);

    const mapped = mapCustomerAuthError(new Error('network'));
    expect(mapped.status).toBe(502);

    const resolved = resolveSiteSettings(
      {
        tenant_id: '22222222-2222-4222-8222-222222222222',
        template_id: 'koan',
        schema_version: 1,
        settings_schema: [],
        values: {
          theme_preset: 'injected;background:red',
          primary_color: 'red;position:fixed',
          accent_color: '#1b4332',
          logo_url: 'javascript:alert(1)',
          site_name: 'Kōan Studio',
        },
        updated_by: null,
        created_at: null,
        updated_at: null,
      },
      false,
    );

    expect(resolved.themePreset).toBe('botanical');
    expect(resolved.primaryColor).toBe('#2d6a4f');
    expect(resolved.accentColor).toBe('#1b4332');
    expect(resolved.logoUrl).toBeNull();

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: 'MODULE_DISABLED' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });
    const emailRes = await dispatchCustomerAuthEmail(client, {
      customer_account_id: '55555555-5555-4555-8555-555555555555',
      email: 'cliente@koanstudio.demo',
      full_name: 'Sofía',
      code: '987654',
      purpose: 'LOGIN_OTP',
      expires_at: '2026-12-25T12:00:00Z',
    });
    expect(emailRes.deliveredViaEmail).toBe(false);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://api.ikeda.dev/notifications/v1/email/send',
    );
  });

  it('dispatches VERIFY_EMAIL 6-digit code via SDK with 15-minute notice and HTML escaping', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { id: '66666666-6666-4666-8666-666666666666', status: 'SENT' },
          timestamp: '2026-12-25T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    const res = await dispatchCustomerAuthEmail(
      client,
      {
        customer_account_id: '55555555-5555-4555-8555-555555555555',
        email: 'cliente@koanstudio.demo',
        full_name: '<script>alert(1)</script>',
        code: '482913',
        purpose: 'VERIFY_EMAIL',
        expires_at: '2026-12-25T12:15:00Z',
      },
      'Kōan <Studio>',
    );

    expect(res.deliveredViaEmail).toBe(true);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.ikeda.dev/notifications/v1/email/send');
    const body = JSON.parse(String(init?.body)) as {
      to: string[];
      subject: string;
      text: string;
      html: string;
    };
    expect(body.to).toEqual(['cliente@koanstudio.demo']);
    expect(body.text).toContain('482913');
    expect(body.text).toContain('15 minutos');
    expect(body.html).toContain('482913');
    expect(body.html).toContain('15 minutos');
    expect(body.html).not.toContain('<script>');
    expect(body.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(body.html).toContain('Kōan &lt;Studio&gt;');
  });
});
