import { describe, expect, it, vi } from 'vitest';
import { createIkedaClient, IkedaValidationError } from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('CustomerAuthModule (SSR ergonomics & header isolation)', () => {
  const baseUrl = 'https://api.ikedadev.test';

  it('omits X-Api-Key and Authorization on public flows even when client is instantiated with apiKey', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          tenant_slug: 'demo-shop',
          tenant_name: 'Demo Shop',
          allow_self_registration: true,
          password_enabled: true,
          otp_enabled: true,
          require_email_verification: false,
          oauth_providers: [{ provider: 'google', is_enabled: true }],
        },
        timestamp: '2026-12-25T00:00:00Z',
      }),
    );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_ssr_tenant_key' },
      fetch: fetchMock,
    });

    const cfg = await ikeda.customerAuth.getPublicConfig('demo-shop');
    expect(cfg.tenant_slug).toBe('demo-shop');
    expect(cfg.oauth_providers).toEqual([{ provider: 'google', is_enabled: true }]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${baseUrl}/identity/v1/customer-auth/demo-shop/public-config`);
    const headers = new Headers(init?.headers);
    expect(headers.has('x-api-key')).toBe(false);
    expect(headers.has('authorization')).toBe(false);
  });

  it('sends ONLY Authorization Bearer (suppressing X-Api-Key) on getMe, updateMe, and deleteMe', async () => {
    const mockAccount = {
      id: '11111111-1111-4111-8111-111111111111',
      tenant_id: '22222222-2222-4222-8222-222222222222',
      email: 'alice@example.com',
      full_name: 'Alice',
      avatar_url: null,
      email_verified_at: null,
      is_active: true,
      crm_client_id: null,
      has_password: true,
      metadata: {},
      last_login_at: null,
      created_at: '2026-12-25T00:00:00Z',
      updated_at: '2026-12-25T00:00:00Z',
      identities: [],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: mockAccount, timestamp: '2026-12-25T00:00:00Z' }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { ...mockAccount, full_name: 'Alice Updated' },
          timestamp: '2026-12-25T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          message: 'Account deleted successfully',
          timestamp: '2026-12-25T00:00:00Z',
        }),
      );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_ssr_tenant_key' },
      fetch: fetchMock,
    });

    const me = await ikeda.customerAuth.getMe('customer-jwt-token');
    expect(me.email).toBe('alice@example.com');

    const updated = await ikeda.customerAuth.updateMe('customer-jwt-token', {
      full_name: 'Alice Updated',
    });
    expect(updated.full_name).toBe('Alice Updated');

    await ikeda.customerAuth.deleteMe('customer-jwt-token');

    for (const [, init] of fetchMock.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer customer-jwt-token');
      expect(headers.has('x-api-key')).toBe(false);
    }

    await expect(ikeda.customerAuth.getMe('   ')).rejects.toBeInstanceOf(IkedaValidationError);
  });

  it('sends X-Api-Key on server-to-server OTP request and admin crm_client_id linking', async () => {
    const accountId = '11111111-1111-4111-8111-111111111111';
    const crmClientId = '33333333-3333-4333-8333-333333333333';

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            issued: true,
            delivery: {
              customer_account_id: accountId,
              email: 'alice@example.com',
              full_name: 'Alice',
              code: '123456',
              purpose: 'LOGIN_OTP',
              expires_at: '2026-12-25T00:10:00Z',
            },
          },
          timestamp: '2026-12-25T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            id: accountId,
            tenant_id: '22222222-2222-4222-8222-222222222222',
            email: 'alice@example.com',
            full_name: 'Alice',
            avatar_url: null,
            email_verified_at: null,
            is_active: true,
            crm_client_id: crmClientId,
            has_password: true,
            metadata: {},
            last_login_at: null,
            created_at: '2026-12-25T00:00:00Z',
            updated_at: '2026-12-25T00:00:00Z',
            identities: [],
          },
          timestamp: '2026-12-25T00:00:00Z',
        }),
      );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_ssr_tenant_key' },
      fetch: fetchMock,
    });

    const otpRes = await ikeda.customerAuth.requestOtp('demo-shop', 'alice@example.com');
    expect(otpRes.issued).toBe(true);
    expect(otpRes.delivery?.code).toBe('123456');

    const linked = await ikeda.customerAuth.linkCrmClient(accountId, crmClientId);
    expect(linked.crm_client_id).toBe(crmClientId);

    const [otpUrl, otpInit] = fetchMock.mock.calls[0]!;
    expect(otpUrl).toBe(`${baseUrl}/identity/v1/customer-auth/demo-shop/otp/request`);
    const otpHeaders = new Headers(otpInit?.headers);
    expect(otpHeaders.get('x-api-key')).toBe('ik_live_ssr_tenant_key');
    expect(otpHeaders.has('authorization')).toBe(false);

    const [linkUrl, linkInit] = fetchMock.mock.calls[1]!;
    expect(linkUrl).toBe(`${baseUrl}/identity/v1/customer-auth/admin/accounts/${accountId}`);
    expect(linkInit?.method).toBe('PATCH');
    expect(JSON.parse(String(linkInit?.body))).toEqual({ crm_client_id: crmClientId });
  });

  it('supports OAuth start/exchange and logout without auth headers', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
            state: 'abc',
            expires_in: 600,
          },
          timestamp: '2026-12-25T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          message: 'Logged out successfully',
          timestamp: '2026-12-25T00:00:00Z',
        }),
      );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_ssr_tenant_key' },
      fetch: fetchMock,
    });

    const start = await ikeda.customerAuth.oauthStart('demo-shop', 'google', {
      redirect_uri: 'https://shop.example.com/auth/callback',
    });
    expect(start.state).toBe('abc');

    await ikeda.customerAuth.logout('raw-refresh-token');

    for (const [, init] of fetchMock.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.has('x-api-key')).toBe(false);
      expect(headers.has('authorization')).toBe(false);
    }
  });

  it('requests 6-digit email verification with X-Api-Key and verifies with { email, code } without auth headers', async () => {
    const accountId = '11111111-1111-4111-8111-111111111111';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            issued: true,
            delivery: {
              customer_account_id: accountId,
              email: 'alice@example.com',
              full_name: 'Alice',
              code: '482913',
              purpose: 'VERIFY_EMAIL',
              expires_at: '2026-12-25T00:15:00Z',
            },
          },
          timestamp: '2026-12-25T00:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          message: 'Email verified successfully',
          timestamp: '2026-12-25T00:01:00Z',
        }),
      );

    const ikeda = createIkedaClient({
      routing: { mode: 'monolith', baseUrl },
      auth: { type: 'apiKey', apiKey: 'ik_live_ssr_tenant_key' },
      fetch: fetchMock,
    });

    const reqRes = await ikeda.customerAuth.requestEmailVerification(
      'demo-shop',
      'alice@example.com',
    );
    expect(reqRes.issued).toBe(true);
    expect(reqRes.delivery?.code).toBe('482913');
    expect(reqRes.delivery?.purpose).toBe('VERIFY_EMAIL');

    await ikeda.customerAuth.verifyEmail('demo-shop', {
      email: ' alice@example.com ',
      code: ' 482913 ',
    });

    const [reqUrl, reqInit] = fetchMock.mock.calls[0]!;
    expect(reqUrl).toBe(`${baseUrl}/identity/v1/customer-auth/demo-shop/email/verification/request`);
    expect(new Headers(reqInit?.headers).get('x-api-key')).toBe('ik_live_ssr_tenant_key');

    const [verUrl, verInit] = fetchMock.mock.calls[1]!;
    expect(verUrl).toBe(`${baseUrl}/identity/v1/customer-auth/demo-shop/email/verify`);
    expect(JSON.parse(String(verInit?.body))).toEqual({
      email: 'alice@example.com',
      code: '482913',
    });
    const verHeaders = new Headers(verInit?.headers);
    expect(verHeaders.has('x-api-key')).toBe(false);
    expect(verHeaders.has('authorization')).toBe(false);

    // Rejects invalid email or non-6-digit codes client-side without invoking fetch
    await expect(
      ikeda.customerAuth.verifyEmail('demo-shop', { email: '   ', code: '482913' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);
    await expect(
      ikeda.customerAuth.verifyEmail('demo-shop', { email: 'alice@example.com', code: '12345' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);
    await expect(
      ikeda.customerAuth.verifyEmail('demo-shop', { email: 'alice@example.com', code: 'abcdef' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
