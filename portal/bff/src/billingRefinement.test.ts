import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import { UpstreamApiError } from './clients/http.js';
import { requireAuth } from './middleware/auth.js';
import { billingRoutes } from './routes/billing.js';
import {
  buildInvoiceReceiptHtml,
  createSendInvoiceReceiptHandler,
  escapeHtml,
  RECEIPT_LEGAL_FOOTER,
  sanitizeHttpsLogoUrl,
} from './routes/billingReceipt.js';
import { createBookingInvoiceHandler } from './routes/bookings.js';
import { createInternalBillingWebhookRoutes } from './routes/internalBillingWebhook.js';
import type {
  BookingRecord,
  Client,
  EmailDelivery,
  Invoice,
  PaymentTransaction,
  Tenant,
} from './types/platform.js';

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BOOKING_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_ID = '44444444-4444-4444-8444-444444444444';
const SUB_ID = '55555555-5555-4555-8555-555555555555';

function makeSampleInvoice(overrides?: Partial<Invoice>): Invoice {
  const now = new Date().toISOString();
  return {
    id: INVOICE_ID,
    tenant_id: TENANT_ID,
    invoice_number: 'INV-20261225-ABCD1234',
    client_id: CLIENT_ID,
    subscription_id: null,
    platform_subscription_id: null,
    booking_id: BOOKING_ID,
    status: 'PARTIALLY_PAID',
    currency: 'CLP',
    minor_unit_decimals: 0,
    subtotal: 20000,
    discount_total: 1000,
    tax_total: 3800,
    total_amount: 23800,
    amount_paid: 10000,
    amount_refunded: 0,
    due_at: null,
    paid_at: null,
    voided_at: null,
    notes: 'Nota de prueba',
    metadata: {},
    items: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        tenant_id: TENANT_ID,
        invoice_id: INVOICE_ID,
        source_item_id: null,
        source_variant_id: null,
        applied_offer_id: null,
        description_snapshot: 'Sesión de Kinesiología',
        sku_snapshot: 'KIN-01',
        quantity: 1,
        unit_price_snapshot: 24800,
        discount_amount_snapshot: 1000,
        tax_rate_bps: 1900,
        tax_included: true,
        line_subtotal: 20000,
        line_tax: 3800,
        line_total: 23800,
        metadata: {},
        created_at: now,
      },
    ],
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...overrides,
  };
}

function makeSampleBooking(): BookingRecord {
  const now = new Date().toISOString();
  return {
    id: BOOKING_ID,
    tenant_id: TENANT_ID,
    booking_code: 'BK-20261225-01',
    client_id: CLIENT_ID,
    calendar_id: '77777777-7777-4777-8777-777777777777',
    event_id: null,
    starts_at: now,
    ends_at: now,
    timezone: 'America/Santiago',
    status: 'SCHEDULED',
    subtotal: 20000,
    tax_total: 3800,
    total_price: 23800,
    total_duration_minutes: 60,
    currency: 'CLP',
    notes: null,
    cancellation_reason: null,
    cancelled_at: null,
    completed_at: null,
    metadata: {},
    items: [
      {
        id: '88888888-8888-4888-8888-888888888888',
        tenant_id: TENANT_ID,
        booking_id: BOOKING_ID,
        catalog_item_id: '99999999-9999-4999-8999-999999999999',
        variant_id: null,
        name_snapshot: 'Corte y Peinado',
        sku_snapshot: 'SRV-01',
        quantity: 1,
        unit_price_snapshot: 23800,
        tax_rate_bps: 1900,
        tax_included: true,
        line_subtotal: 20000,
        line_tax: 3800,
        line_total: 23800,
        duration_minutes_snapshot: 60,
        buffer_minutes_snapshot: 0,
        metadata: {},
        created_at: now,
      },
    ],
    created_at: now,
    updated_at: now,
  };
}

describe('Internal Billing Webhook — Reactivation preserves ADMIN suspension', () => {
  it('sends ONLY { remove_suspension_reason: "BILLING" } on platform.subscription.reactivated', async () => {
    const secret = 'test-webhook-secret-at-least-32-chars!!';
    const capturedCalls: Array<{
      tenantId: string;
      cmd: Record<string, unknown>;
      apiKey: string;
    }> = [];

    const app = new Hono();
    app.route(
      '/internal/webhooks',
      createInternalBillingWebhookRoutes({
        getSecret: () => secret,
        getPlatformAdminApiKey: () => 'platform-admin-key-xyz',
        getProtectedTenantId: () => undefined,
        patchTenantSuspension: async (tenantId, cmd, apiKey) => {
          capturedCalls.push({ tenantId, cmd, apiKey });
        },
      }),
    );

    const payload = JSON.stringify({
      event: 'platform.subscription.reactivated',
      tenant_id: TENANT_ID,
      subscription_id: SUB_ID,
      status: 'ACTIVE',
    });
    const ts = Math.floor(Date.now() / 1000);
    const sigHex = createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');

    const res = await app.request('/internal/webhooks/billing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ikeda-Timestamp': String(ts),
        'X-Ikeda-Signature': `t=${ts},v1=${sigHex}`,
      },
      body: payload,
    });

    assert.equal(res.status, 200);
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].tenantId, TENANT_ID);
    assert.deepEqual(capturedCalls[0].cmd, { remove_suspension_reason: 'BILLING' });
    assert.equal('status' in capturedCalls[0].cmd, false);
    assert.equal('suspension_reasons' in capturedCalls[0].cmd, false);
  });
});

describe('Billing Routes — UUID and Month Validation (422)', () => {
  it('returns 422 on invalid UUIDs and invalid month format', async () => {
    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.route('/api/billing', billingRoutes);

    const token = makeUnsignedJwt({
      sub: 'user-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['billing', 'notifications'],
    });
    const headers = { Authorization: `Bearer ${token}` };

    const resMonth = await app.request('/api/billing/summary?month=2026-13', { headers });
    assert.equal(resMonth.status, 422);

    const resPayments = await app.request('/api/billing/invoices/not-a-uuid/payments', { headers });
    assert.equal(resPayments.status, 422);

    const resBookingFilter = await app.request('/api/billing/invoices?booking_id=not-a-uuid', {
      headers,
    });
    assert.equal(resBookingFilter.status, 422);

    const resReceipt = await app.request('/api/billing/invoices/not-a-uuid/send-receipt', {
      method: 'POST',
      headers,
    });
    assert.equal(resReceipt.status, 422);
  });
});

describe('POST /api/bookings/:id/invoice — Direct Booking Checkout Orchestration', () => {
  it('validates UUID (422), RBAC (403), and feature flags (403 MODULE_DISABLED)', async () => {
    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.post('/api/bookings/:id/invoice', createBookingInvoiceHandler());

    // Missing billing feature -> 403 MODULE_DISABLED
    const noBillingToken = makeUnsignedJwt({
      sub: 'u1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['bookings'],
    });
    const resNoFeature = await app.request(`/api/bookings/${BOOKING_ID}/invoice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${noBillingToken}` },
    });
    assert.equal(resNoFeature.status, 403);
    assert.equal(((await resNoFeature.json()) as { code: string }).code, 'MODULE_DISABLED');

    // Missing billing:write permission -> 403 FORBIDDEN
    const readOnlyToken = makeUnsignedJwt({
      sub: 'u2',
      tenant_id: TENANT_ID,
      roles: ['billing:read', 'bookings:write'],
      features: ['bookings', 'billing'],
    });
    const resForbidden = await app.request(`/api/bookings/${BOOKING_ID}/invoice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${readOnlyToken}` },
    });
    assert.equal(resForbidden.status, 403);
    assert.equal(((await resForbidden.json()) as { code: string }).code, 'FORBIDDEN');

    // Invalid UUID -> 422
    const adminToken = makeUnsignedJwt({
      sub: 'u3',
      tenant_id: TENANT_ID,
      roles: ['billing:write'],
      features: ['bookings', 'billing'],
    });
    const resInvalidUuid = await app.request('/api/bookings/bad-id/invoice', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(resInvalidUuid.status, 422);
  });

  it('creates an invoice from booking snapshot and avoids duplication when an active invoice exists', async () => {
    const sampleBooking = makeSampleBooking();
    const existingInvoice = makeSampleInvoice({ status: 'PARTIALLY_PAID' });
    let createCalls = 0;
    const capturedCmds: Array<Record<string, unknown>> = [];

    // Case 1: No active invoice yet -> creates one (201)
    const appCreate = new Hono();
    appCreate.use('/api/*', requireAuth);
    appCreate.post(
      '/api/bookings/:id/invoice',
      createBookingInvoiceHandler({
        getBooking: async () => sampleBooking,
        searchInvoices: async () => ({
          success: true,
          data: [],
          pagination: {
            page: 1,
            limit: 10,
            total_items: 0,
            total_pages: 0,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: new Date().toISOString(),
        }),
        createInvoice: async (cmd) => {
          createCalls += 1;
          capturedCmds.push(cmd);
          return makeSampleInvoice({ status: 'OPEN', amount_paid: 0 });
        },
        emitAudit: () => {},
      }),
    );

    const token = makeUnsignedJwt({
      sub: 'u3',
      tenant_id: TENANT_ID,
      roles: ['billing:write'],
      features: ['bookings', 'billing'],
    });

    const res201 = await appCreate.request(`/api/bookings/${BOOKING_ID}/invoice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res201.status, 201);
    const body201 = (await res201.json()) as { data: Invoice; meta: { created: boolean } };
    assert.equal(body201.meta.created, true);
    assert.equal(createCalls, 1);
    assert.equal(capturedCmds[0]?.booking_id, BOOKING_ID);
    assert.equal(capturedCmds[0]?.client_id, CLIENT_ID);

    // Case 2: Active PARTIALLY_PAID invoice already exists -> returns existing without creating (200)
    const appDedup = new Hono();
    appDedup.use('/api/*', requireAuth);
    appDedup.post(
      '/api/bookings/:id/invoice',
      createBookingInvoiceHandler({
        getBooking: async () => sampleBooking,
        searchInvoices: async () => ({
          success: true,
          data: [existingInvoice],
          pagination: {
            page: 1,
            limit: 10,
            total_items: 1,
            total_pages: 1,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: new Date().toISOString(),
        }),
        createInvoice: async () => {
          throw new Error('Should not create duplicate invoice');
        },
        emitAudit: () => {},
      }),
    );

    const res200 = await appDedup.request(`/api/bookings/${BOOKING_ID}/invoice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res200.status, 200);
    const body200 = (await res200.json()) as { data: Invoice; meta: { created: boolean } };
    assert.equal(body200.meta.created, false);
    assert.equal(body200.data.id, existingInvoice.id);
  });
});

describe('POST /api/billing/invoices/:id/send-receipt — Receipt Email & Anti-XSS', () => {
  it('escapes HTML payloads strictly and rejects non-https logo URLs', () => {
    assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    assert.equal(sanitizeHttpsLogoUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeHttpsLogoUrl('http://insecure.example.com/logo.png'), null);
    assert.equal(
      sanitizeHttpsLogoUrl('https://cdn.example.com/logo.png'),
      'https://cdn.example.com/logo.png',
    );

    const invoice = makeSampleInvoice({
      notes: '<img src=x onerror=alert(1)>',
      items: [
        {
          ...makeSampleInvoice().items[0],
          description_snapshot: '<b>Servicio</b> <script>evil()</script>',
        },
      ],
    });
    const payments: PaymentTransaction[] = [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        tenant_id: TENANT_ID,
        invoice_id: INVOICE_ID,
        gateway_provider: 'MANUAL',
        payment_source: 'MANUAL',
        external_payment_id: null,
        external_preference_id: null,
        checkout_url: null,
        status: 'APPROVED',
        amount: 10000,
        currency: 'CLP',
        minor_unit_decimals: 0,
        payment_method_type: 'bank_transfer',
        reference: 'TRF-<script>steal()</script>',
        failure_code: null,
        failure_message: null,
        raw_provider_payload: {},
        processed_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const html = buildInvoiceReceiptHtml({
      invoice,
      payments,
      client: { full_name: 'Ana <script>xss</script>', email: 'ana@example.com', phone: null },
      recipientEmail: 'ana@example.com',
      branding: {
        displayName: 'Clínica "Sol" & <Luna>',
        logoUrl: 'http://evil.local/logo.png',
        primaryColor: '#059669',
      },
    });

    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('http://evil.local'), false);
    assert.equal(html.includes('Clínica &quot;Sol&quot; &amp; &lt;Luna&gt;'), true);
    assert.equal(html.includes('TRF-&lt;script&gt;steal()&lt;/script&gt;'), true);
    assert.equal(html.includes('IVA (19% incluido)'), true);
    assert.equal(html.includes(RECEIPT_LEGAL_FOOTER), true);
  });

  it('enforces features.notifications, RBAC, propagates Idempotency-Key, and handles missing email provider', async () => {
    let capturedIdempotencyKey: string | undefined;
    const capturedEmailCmds: Array<Record<string, unknown>> = [];

    const mockClient: Client = {
      id: CLIENT_ID,
      tenant_id: TENANT_ID,
      full_name: 'Carlos Pérez',
      email: 'carlos@example.com',
      phone: '+56912345678',
      tax_id: null,
      address: null,
      notes: null,
      external_user_id: null,
      is_active: true,
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    };

    const mockTenant: Tenant = {
      id: TENANT_ID,
      slug: 'clinica-sol',
      name: 'Clínica Sol',
      status: 'ACTIVE',
      config: {
        branding: {
          displayName: 'Clínica Sol',
          logoUrl: 'https://cdn.clinicasol.cl/logo.png',
          primaryColor: '#059669',
        },
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    };

    const mockDelivery: EmailDelivery = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      tenant_id: TENANT_ID,
      scope: 'TENANT',
      channel: 'EMAIL',
      target_tenant_id: null,
      provider: 'RESEND',
      from_email: 'pagos@clinicasol.cl',
      to_emails: ['carlos@example.com'],
      cc_emails: [],
      bcc_emails: [],
      reply_to: null,
      subject: 'Comprobante',
      template_key: null,
      status: 'SENT',
      provider_message_id: 'msg_123',
      error_message: null,
      idempotency_key: 'rcpt-key-1',
      metadata: {},
      created_at: new Date().toISOString(),
      sent_at: new Date().toISOString(),
    };

    const app = new Hono();
    app.use('/api/*', requireAuth);
    app.post(
      '/api/billing/invoices/:id/send-receipt',
      createSendInvoiceReceiptHandler({
        getInvoice: async () => makeSampleInvoice(),
        listInvoicePayments: async () => [],
        getClient: async () => mockClient,
        getTenant: async () => mockTenant,
        sendEmail: async (cmd, opts) => {
          capturedEmailCmds.push(cmd);
          capturedIdempotencyKey = opts.idempotencyKey;
          return mockDelivery;
        },
        emitAudit: () => {},
      }),
    );

    // 1. Missing notifications feature -> 403 MODULE_DISABLED
    const noNotifToken = makeUnsignedJwt({
      sub: 'u1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['billing'],
    });
    const resNoNotif = await app.request(`/api/billing/invoices/${INVOICE_ID}/send-receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${noNotifToken}` },
    });
    assert.equal(resNoNotif.status, 403);
    assert.equal(((await resNoNotif.json()) as { code: string }).code, 'MODULE_DISABLED');

    // 2. Missing notifications:send permission -> 403 FORBIDDEN
    const billingOnlyToken = makeUnsignedJwt({
      sub: 'u2',
      tenant_id: TENANT_ID,
      roles: ['billing:read'],
      features: ['billing', 'notifications'],
    });
    const resNoPerm = await app.request(`/api/billing/invoices/${INVOICE_ID}/send-receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingOnlyToken}` },
    });
    assert.equal(resNoPerm.status, 403);
    assert.equal(((await resNoPerm.json()) as { code: string }).code, 'FORBIDDEN');

    // 3. Valid request with billing:read + notifications:send -> 201 + Idempotency-Key forwarded
    const allowedToken = makeUnsignedJwt({
      sub: 'u3',
      tenant_id: TENANT_ID,
      roles: ['billing:read', 'notifications:send'],
      features: ['billing', 'notifications', 'crm'],
    });
    const res201 = await app.request(`/api/billing/invoices/${INVOICE_ID}/send-receipt`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${allowedToken}`,
        'Idempotency-Key': 'rcpt-key-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(res201.status, 201);
    assert.equal(capturedIdempotencyKey, 'rcpt-key-1');
    assert.deepEqual(capturedEmailCmds[0]?.to, ['carlos@example.com']);

    // 4. Unconfigured email provider in notifications-api -> 422 EMAIL_PROVIDER_NOT_CONFIGURED
    const appNoProvider = new Hono();
    appNoProvider.use('/api/*', requireAuth);
    appNoProvider.post(
      '/api/billing/invoices/:id/send-receipt',
      createSendInvoiceReceiptHandler({
        getInvoice: async () => makeSampleInvoice(),
        listInvoicePayments: async () => [],
        getClient: async () => mockClient,
        getTenant: async () => mockTenant,
        sendEmail: async () => {
          throw new UpstreamApiError(
            'notifications-api',
            404,
            'No email provider configured for tenant',
            undefined,
            'NOT_FOUND',
          );
        },
        emitAudit: () => {},
      }),
    );

    const res422 = await appNoProvider.request(`/api/billing/invoices/${INVOICE_ID}/send-receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${allowedToken}` },
    });
    assert.equal(res422.status, 422);
    const body422 = (await res422.json()) as { code: string; message: string };
    assert.equal(body422.code, 'EMAIL_PROVIDER_NOT_CONFIGURED');
    assert.equal(body422.message.includes('Notificaciones'), true);
  });
});
