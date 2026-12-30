import { describe, expect, it, vi } from 'vitest';
import {
  CriteriaBuilder,
  createIkedaClient,
  IkedaValidationError,
  SYSTEM_EMAIL_TEMPLATE_KEYS,
  type SendEmailPayload,
} from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('SDK extensions: notifications, bookings search & billing subscriptions', () => {
  it('dispatches tenant emails via ikeda.notifications.sendEmail with Idempotency-Key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          success: true,
          data: {
            id: '11111111-1111-4111-8111-111111111111',
            tenant_id: '22222222-2222-4222-8222-222222222222',
            scope: 'TENANT',
            channel: 'EMAIL',
            target_tenant_id: null,
            provider: 'RESEND',
            from_email: 'hola@koanstudio.cl',
            to_emails: ['cliente@koanstudio.demo'],
            cc_emails: [],
            bcc_emails: [],
            reply_to: null,
            subject: 'Tu código de acceso',
            template_key: null,
            status: 'SENT',
            provider_message_id: 'msg_123',
            error_message: null,
            idempotency_key: 'otp-key-1',
            metadata: {},
            created_at: '2026-12-25T10:00:00Z',
            sent_at: '2026-12-25T10:00:01Z',
          },
          timestamp: '2026-12-25T10:00:01Z',
        },
        201,
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    const delivery = await client.notifications.sendEmail(
      {
        to: ['cliente@koanstudio.demo'],
        subject: 'Tu código de acceso',
        text: 'Tu código es 123456',
      },
      { idempotencyKey: 'otp-key-1' },
    );

    expect(delivery.status).toBe('SENT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.ikeda.dev/notifications/v1/email/send');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('idempotency-key')).toBe('otp-key-1');
    expect(headers.get('x-api-key')).toBe('ik_live_test');
  });

  it('rejects empty recipient list and incomplete payloads in notifications.sendEmail', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    await expect(
      client.notifications.sendEmail({ to: [], subject: 'Test', text: 'Body' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    await expect(
      client.notifications.sendEmail({ to: ['a@b.com'], template_key: '   ' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    await expect(
      client.notifications.sendEmail({
        to: ['a@b.com'],
        subject: '   ',
        text: 'Body',
      }),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    await expect(
      client.notifications.sendEmail({
        to: ['a@b.com'],
        subject: 'Test',
        html: '   ',
        text: '   ',
      }),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dispatches template emails using SYSTEM_EMAIL_TEMPLATE_KEYS with typed variables and propagates payload.idempotency_key to Idempotency-Key header', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: true,
            data: {
              id: '11111111-1111-4111-8111-111111111112',
              tenant_id: '22222222-2222-4222-8222-222222222222',
              scope: 'TENANT',
              channel: 'EMAIL',
              target_tenant_id: null,
              provider: 'RESEND',
              from_email: 'hola@anami.cl',
              to_emails: ['cliente@anami.cl'],
              cc_emails: [],
              bcc_emails: [],
              reply_to: null,
              subject: 'Tu código de acceso para Anami Masoterapia: 482913',
              template_key: 'auth.customer.login_otp',
              status: 'SENT',
              provider_message_id: 'msg_otp_1',
              error_message: null,
              idempotency_key: 'otp-payload-key-1',
              metadata: { flow: 'login_otp' },
              created_at: '2026-12-26T10:00:00Z',
              sent_at: '2026-12-26T10:00:01Z',
            },
            timestamp: '2026-12-26T10:00:01Z',
          },
          201,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: true,
            data: {
              id: '11111111-1111-4111-8111-111111111113',
              tenant_id: '22222222-2222-4222-8222-222222222222',
              scope: 'TENANT',
              channel: 'EMAIL',
              target_tenant_id: null,
              provider: 'RESEND',
              from_email: 'hola@anami.cl',
              to_emails: ['cliente@anami.cl'],
              cc_emails: [],
              bcc_emails: [],
              reply_to: null,
              subject: 'Recordatorio de sesión',
              template_key: 'custom.booking.reminder',
              status: 'SENT',
              provider_message_id: 'msg_custom_1',
              error_message: null,
              idempotency_key: 'header-wins-key',
              metadata: {},
              created_at: '2026-12-26T10:05:00Z',
              sent_at: '2026-12-26T10:05:01Z',
            },
            timestamp: '2026-12-26T10:05:01Z',
          },
          201,
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    // 1. Reserved system template key with typed variables + payload.idempotency_key propagation
    const otpDelivery = await client.notifications.sendEmail({
      to: ['cliente@anami.cl'],
      template_key: SYSTEM_EMAIL_TEMPLATE_KEYS.AUTH_CUSTOMER_LOGIN_OTP,
      variables: {
        otp_code: '482913',
        customer_name: 'Camila Rojas',
        tenant_name: 'Anami Masoterapia',
        expires_in_minutes: 10,
      },
      idempotency_key: 'otp-payload-key-1',
      metadata: { flow: 'login_otp' },
    });

    expect(otpDelivery.status).toBe('SENT');
    expect(otpDelivery.template_key).toBe('auth.customer.login_otp');

    const [url1, init1] = fetchMock.mock.calls[0]!;
    expect(String(url1)).toBe('https://api.ikeda.dev/notifications/v1/email/send');
    expect(init1?.method).toBe('POST');
    const headers1 = new Headers(init1?.headers);
    expect(headers1.get('idempotency-key')).toBe('otp-payload-key-1');
    expect(headers1.get('x-api-key')).toBe('ik_live_test');
    expect(JSON.parse(String(init1?.body))).toEqual({
      to: ['cliente@anami.cl'],
      template_key: 'auth.customer.login_otp',
      variables: {
        otp_code: '482913',
        customer_name: 'Camila Rojas',
        tenant_name: 'Anami Masoterapia',
        expires_in_minutes: 10,
      },
      idempotency_key: 'otp-payload-key-1',
      metadata: { flow: 'login_otp' },
    });

    // 2. Custom tenant template key + options.idempotencyKey precedence over payload.idempotency_key
    const customPayload: SendEmailPayload = {
      to: ['cliente@anami.cl'],
      template_key: 'custom.booking.reminder',
      variables: { booking_code: 'BK-2026-0099' },
      idempotency_key: 'body-fallback-key',
    };
    const customDelivery = await client.notifications.sendEmail(customPayload, {
      idempotencyKey: 'header-wins-key',
    });

    expect(customDelivery.template_key).toBe('custom.booking.reminder');
    const [, init2] = fetchMock.mock.calls[1]!;
    const headers2 = new Headers(init2?.headers);
    expect(headers2.get('idempotency-key')).toBe('header-wins-key');

    // 3. Verify all 5 reserved system template key constants match backend contract
    expect(SYSTEM_EMAIL_TEMPLATE_KEYS).toEqual({
      AUTH_CUSTOMER_WELCOME: 'auth.customer.welcome',
      AUTH_CUSTOMER_VERIFY_EMAIL: 'auth.customer.verify_email',
      AUTH_CUSTOMER_LOGIN_OTP: 'auth.customer.login_otp',
      AUTH_CUSTOMER_RESET_PASSWORD: 'auth.customer.reset_password',
      BILLING_RECEIPT: 'billing.receipt',
    });
  });

  it('searches and retrieves bookings via ikeda.bookings.searchBookings and getBooking', async () => {
    const bookingId = '33333333-3333-4333-8333-333333333333';
    const clientId = '44444444-4444-4444-8444-444444444444';
    const booking = {
      id: bookingId,
      tenant_id: '22222222-2222-4222-8222-222222222222',
      booking_code: 'BK-2026-0001',
      client_id: clientId,
      calendar_id: null,
      event_id: null,
      status: 'CONFIRMED',
      starts_at: '2026-12-26T14:00:00Z',
      ends_at: '2026-12-26T15:00:00Z',
      timezone: 'America/Santiago',
      currency: 'CLP',
      subtotal_amount: 45000,
      discount_amount: 0,
      total_amount: 45000,
      notes: null,
      cancellation_reason: null,
      metadata: {},
      items: [],
      created_at: '2026-12-25T10:00:00Z',
      updated_at: '2026-12-25T10:00:00Z',
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [booking],
          pagination: {
            page: 1,
            limit: 20,
            total_items: 1,
            total_pages: 1,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: '2026-12-25T10:00:01Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: booking,
          timestamp: '2026-12-25T10:00:01Z',
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    const searched = await client.bookings.searchBookings(
      CriteriaBuilder.create().eq('client_id', clientId).limit(20),
    );
    expect(searched.data).toHaveLength(1);
    expect(searched.data[0]?.booking_code).toBe('BK-2026-0001');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://api.ikeda.dev/bookings/v1/bookings/search',
    );

    const fetched = await client.bookings.getBooking(bookingId);
    expect(fetched.id).toBe(bookingId);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      `https://api.ikeda.dev/bookings/v1/bookings/${bookingId}`,
    );
  });

  it('lists plans and searches subscriptions via ikeda.billing', async () => {
    const subId = '55555555-5555-4555-8555-555555555555';
    const planId = '66666666-6666-4666-8666-666666666666';
    const clientId = '44444444-4444-4444-8444-444444444444';

    const plan = {
      id: planId,
      tenant_id: '22222222-2222-4222-8222-222222222222',
      catalog_item_id: null,
      code: 'KOAN-MENSUAL',
      name: 'Membresía Kōan Mensual',
      description: '2 sesiones mensuales + 10% OFF en tienda botánica',
      billing_interval: 'MONTH',
      interval_count: 1,
      trial_days: 0,
      grace_period_days: 5,
      amount: 79000,
      currency: 'CLP',
      minor_unit_decimals: 0,
      tax_rate_bps: 1900,
      tax_included: true,
      is_active: true,
      metadata: {},
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
    };

    const subscription = {
      id: subId,
      tenant_id: '22222222-2222-4222-8222-222222222222',
      subscription_code: 'SUB-2026-0001',
      plan_id: planId,
      client_id: clientId,
      gateway_provider: 'MANUAL',
      external_subscription_id: null,
      status: 'ACTIVE',
      amount_snapshot: 79000,
      discount_amount_snapshot: 0,
      currency: 'CLP',
      minor_unit_decimals: 0,
      tax_rate_bps: 1900,
      tax_included: true,
      applied_offer_id: null,
      current_period_start: '2026-12-01T00:00:00Z',
      current_period_end: '2027-01-01T00:00:00Z',
      grace_period_ends_at: null,
      cancel_at_period_end: false,
      canceled_at: null,
      paused_at: null,
      metadata: {},
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: [plan], timestamp: '2026-12-25T10:00:01Z' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: [subscription],
          pagination: {
            page: 1,
            limit: 20,
            total_items: 1,
            total_pages: 1,
            has_next_page: false,
            has_prev_page: false,
          },
          timestamp: '2026-12-25T10:00:01Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: subscription, timestamp: '2026-12-25T10:00:01Z' }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test' },
      fetch: fetchMock,
    });

    const plans = await client.billing.listPlans();
    expect(plans[0]?.code).toBe('KOAN-MENSUAL');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://api.ikeda.dev/billing/v1/plans');

    const subs = await client.billing.searchSubscriptions(
      CriteriaBuilder.create().eq('client_id', clientId),
    );
    expect(subs.data[0]?.status).toBe('ACTIVE');
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      'https://api.ikeda.dev/billing/v1/subscriptions/search',
    );

    const sub = await client.billing.getSubscription(subId);
    expect(sub.subscription_code).toBe('SUB-2026-0001');
  });
});
