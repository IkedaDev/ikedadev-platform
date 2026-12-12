import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { config } from './config.js';
import {
  buildPasswordResetEmailContent,
  dispatchPasswordResetEmail,
} from './notifications/passwordResetEmail.js';
import { authRoutes } from './routes/auth.js';

const originalFetch = globalThis.fetch;
const originalApiKey = config.PLATFORM_ADMIN_API_KEY;
const originalNotificationsUrl = config.NOTIFICATIONS_API_URL;
const originalPortalPublicUrl = config.PORTAL_PUBLIC_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  (config as Record<string, unknown>).PLATFORM_ADMIN_API_KEY = originalApiKey;
  (config as Record<string, unknown>).NOTIFICATIONS_API_URL = originalNotificationsUrl;
  (config as Record<string, unknown>).PORTAL_PUBLIC_URL = originalPortalPublicUrl;
});

function buildApp() {
  const app = new Hono();
  app.route('/auth', authRoutes);
  return app;
}

describe('Password Reset BFF Flow (/auth/forgot-password & /auth/reset-password)', () => {
  it('returns uniform 200 OK anti-enumeration response whether email exists or not, propagates client IP, and uses unique idempotency keys', async () => {
    (config as Record<string, unknown>).PLATFORM_ADMIN_API_KEY = 'ik_live_platform_admin_test';
    (config as Record<string, unknown>).NOTIFICATIONS_API_URL = 'http://notifications-api:8089';
    (config as Record<string, unknown>).PORTAL_PUBLIC_URL = 'https://portal.kropy.cl';

    const capturedIdentityCalls: Array<{
      url: string;
      headers: Headers;
      body: Record<string, unknown>;
    }> = [];
    const capturedEmailCalls: Array<{
      url: string;
      headers: Headers;
      body: Record<string, unknown>;
    }> = [];

    let callIndex = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

      if (url.endsWith('/v1/auth/password-reset/request')) {
        capturedIdentityCalls.push({ url, headers, body });
        callIndex += 1;
        // 1st call: unknown email -> empty tokens; 2nd & 3rd calls: existing email -> issued token
        if (callIndex === 1) {
          return new Response(JSON.stringify({ success: true, data: { tokens: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              tokens: [
                {
                  tenant_id: '11111111-1111-4111-8111-111111111111',
                  tenant_slug: 'anami',
                  tenant_name: 'Anami Masoterapia',
                  email: 'user@anami.cl',
                  full_name: 'Ana Perez',
                  reset_token: `tok_secret_${callIndex}`,
                  expires_in_secs: 2700,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/v1/platform/email/send')) {
        capturedEmailCalls.push({ url, headers, body });
        return new Response(JSON.stringify({ success: true, data: { id: 'deliv-1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const app = buildApp();

    // 1. Unknown email with spoofed Host header
    const resUnknown = await app.request('http://evil.attacker.example/auth/forgot-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'evil.attacker.example',
        'X-Forwarded-Host': 'evil.attacker.example',
        'X-Forwarded-For': '198.51.100.42',
      },
      body: JSON.stringify({ email: 'nobody@example.com' }),
    });
    assert.equal(resUnknown.status, 200);
    const jsonUnknown = (await resUnknown.json()) as { success: boolean; message: string };
    assert.equal(jsonUnknown.success, true);
    assert.equal(capturedEmailCalls.length, 0);

    // 2. Existing email (1st issuance)
    const resKnown1 = await app.request('http://evil.attacker.example/auth/forgot-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'evil.attacker.example',
        'X-Forwarded-Host': 'evil.attacker.example',
        'X-Forwarded-For': '198.51.100.42',
      },
      body: JSON.stringify({ email: 'user@anami.cl' }),
    });
    assert.equal(resKnown1.status, 200);
    const jsonKnown1 = (await resKnown1.json()) as { success: boolean; message: string };
    assert.equal(jsonKnown1.message, jsonUnknown.message, 'Responses must be identical');

    // 3. Existing email requested again (2nd issuance -> must have a distinct Idempotency-Key)
    const resKnown2 = await app.request('http://localhost:4000/auth/forgot-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Real-IP': '198.51.100.99',
      },
      body: JSON.stringify({ email: 'user@anami.cl' }),
    });
    assert.equal(resKnown2.status, 200);

    // Verify client IP propagation & X-Api-Key auth to identity-api
    assert.equal(capturedIdentityCalls.length, 3);
    assert.equal(capturedIdentityCalls[0].headers.get('x-forwarded-for'), '198.51.100.42');
    assert.equal(capturedIdentityCalls[0].headers.get('x-api-key'), 'ik_live_platform_admin_test');
    assert.equal(capturedIdentityCalls[0].headers.get('authorization'), null);
    assert.equal(capturedIdentityCalls[2].headers.get('x-forwarded-for'), '198.51.100.99');

    // Verify notifications-api calls: trusted PORTAL_PUBLIC_URL (never evil host) & unique idempotency keys
    assert.equal(capturedEmailCalls.length, 2);
    const html1 = String(capturedEmailCalls[0].body.html ?? '');
    assert.ok(html1.includes('https://portal.kropy.cl/reset-password?token=tok_secret_2'));
    assert.ok(!html1.includes('evil.attacker.example'));
    assert.equal(capturedEmailCalls[0].headers.get('x-api-key'), 'ik_live_platform_admin_test');

    const key1 = capturedEmailCalls[0].headers.get('idempotency-key');
    const key2 = capturedEmailCalls[1].headers.get('idempotency-key');
    assert.ok(key1 && key2);
    assert.notEqual(key1, key2, 'Each password reset email must use a unique idempotency key');
  });

  it('renders a single consolidated email with escaped HTML when email belongs to multiple active tenants', async () => {
    const rendered = buildPasswordResetEmailContent(
      [
        {
          tenant_id: '11111111-1111-4111-8111-111111111111',
          tenant_slug: 'spa-a',
          tenant_name: 'Spa <A> & Co',
          email: 'multi@example.com',
          full_name: 'Carlos',
          reset_token: 'tok-a',
          expires_in_secs: 2700,
        },
        {
          tenant_id: '22222222-2222-4222-8222-222222222222',
          tenant_slug: 'clinica-b',
          tenant_name: 'Clínica B',
          email: 'multi@example.com',
          full_name: 'Carlos',
          reset_token: 'tok-b',
          expires_in_secs: 2700,
        },
      ],
      'https://app.kropy.cl/',
    );

    assert.ok(rendered);
    assert.ok(rendered.html.includes('Spa &lt;A&gt; &amp; Co'));
    assert.ok(rendered.html.includes('https://app.kropy.cl/reset-password?token=tok-a'));
    assert.ok(rendered.html.includes('https://app.kropy.cl/reset-password?token=tok-b'));
    assert.ok(rendered.text.includes('Clínica B: https://app.kropy.cl/reset-password?token=tok-b'));

    let sentCount = 0;
    const dispatched = await dispatchPasswordResetEmail(
      [
        {
          tenant_id: '11111111-1111-4111-8111-111111111111',
          tenant_slug: 'spa-a',
          tenant_name: 'Spa A',
          email: 'multi@example.com',
          full_name: 'Carlos',
          reset_token: 'tok-a',
          expires_in_secs: 2700,
        },
      ],
      {
        isConfigured: () => true,
        getPlatformAdminApiKey: () => 'ik_live_key',
        getPortalPublicUrl: () => 'https://app.kropy.cl',
        sendPlatformEmail: async () => {
          sentCount += 1;
        },
      },
    );
    assert.equal(dispatched, true);
    assert.equal(sentCount, 1);
  });

  it('forwards client IP on /auth/reset-password and maps 200, 401, and 429 cleanly', async () => {
    let forwardedIp: string | null = null;
    let nextStatus = 200;

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      forwardedIp = headers.get('x-forwarded-for');
      if (nextStatus === 401) {
        return new Response(
          JSON.stringify({ success: false, message: 'Invalid or expired password reset token' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (nextStatus === 429) {
        return new Response(
          JSON.stringify({ success: false, data: { retry_after_secs: 45 } }),
          { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } },
        );
      }
      return new Response(JSON.stringify({ success: true, message: 'Password reset successfully' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const app = buildApp();

    // 1. Success
    nextStatus = 200;
    const okRes = await app.request('http://localhost:4000/auth/reset-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.55',
      },
      body: JSON.stringify({ token: 'valid-token', new_password: 'NewPassword123!' }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(forwardedIp, '203.0.113.55');

    // 2. Expired / used token -> 401 INVALID_RESET_TOKEN
    nextStatus = 401;
    const invRes = await app.request('http://localhost:4000/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'used-token', new_password: 'NewPassword123!' }),
    });
    assert.equal(invRes.status, 401);
    const invJson = (await invRes.json()) as { code: string };
    assert.equal(invJson.code, 'INVALID_RESET_TOKEN');

    // 3. Rate limited -> 429 + Retry-After
    nextStatus = 429;
    const rlRes = await app.request('http://localhost:4000/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'any-token', new_password: 'NewPassword123!' }),
    });
    assert.equal(rlRes.status, 429);
    assert.equal(rlRes.headers.get('retry-after'), '45');

    // 4. Short password rejected by Zod -> 400
    const shortRes = await app.request('http://localhost:4000/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'any-token', new_password: '123' }),
    });
    assert.equal(shortRes.status, 400);
  });
});
