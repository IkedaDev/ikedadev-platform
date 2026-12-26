import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { requireFeature } from './auth/permissions.js';
import {
  clearAllSessionsForTest,
  createSession,
  CustomerActorForbiddenError,
  getSessionCount,
  refreshSessionTokens,
  switchSessionTenant,
} from './auth/sessionStore.js';
import { requireAuth } from './middleware/auth.js';
import {
  customerAuthRoutes,
  sanitizeProviderAdminView,
  validateAllowedRedirectOrigin,
} from './routes/customerAuth.js';
import { mergeTenantConfigWithDefaults } from './routes/settings.js';

const originalFetch = globalThis.fetch;
const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnv;
  }
  clearAllSessionsForTest();
});

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function buildCustomerAuthTestApp() {
  const app = new Hono();
  app.use('/api/*', requireAuth);
  app.use('/api/customer-auth', requireFeature('customer_auth'));
  app.use('/api/customer-auth/*', requireFeature('customer_auth'));
  app.route('/api/customer-auth', customerAuthRoutes);
  return app;
}

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CRM_CLIENT_ID = '33333333-3333-4333-8333-333333333333';

describe('B2B Hardening — Reject B2C customer tokens (actor_type === "customer")', () => {
  it('rejects Bearer JWT with actor_type="customer" with 403 CUSTOMER_ACTOR_FORBIDDEN', async () => {
    const app = buildCustomerAuthTestApp();
    const customerToken = makeUnsignedJwt({
      sub: ACCOUNT_ID,
      tenant_id: TENANT_ID,
      actor_type: 'customer',
      roles: ['customer:self'],
      features: ['customer_auth'],
    });

    const res = await app.request('/api/customer-auth/config', {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'CUSTOMER_ACTOR_FORBIDDEN');
  });

  it('rejects creating a BFF session from a customer actor token', async () => {
    const customerToken = makeUnsignedJwt({
      sub: ACCOUNT_ID,
      tenant_id: TENANT_ID,
      actor_type: 'customer',
      roles: ['customer:self'],
    });

    await assert.rejects(
      () =>
        createSession({
          access_token: customerToken,
          refresh_token: 'refresh-tok',
          expires_in: 900,
          refresh_expires_in: 86400,
          token_type: 'Bearer',
          user: {
            id: ACCOUNT_ID,
            email: 'cliente@example.com',
            full_name: 'Cliente Demo',
            tenant_id: TENANT_ID,
            roles: ['customer:self'],
            must_change_password: false,
          },
        }),
      (err: unknown) => err instanceof CustomerActorForbiddenError,
    );
    assert.equal(getSessionCount(), 0);
  });

  it('destroys session and throws CustomerActorForbiddenError if refresh returns a customer token', async () => {
    const adminToken = makeUnsignedJwt({
      sub: 'user-admin-1',
      tenant_id: TENANT_ID,
      actor_type: 'tenant_user',
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });
    const session = await createSession({
      access_token: adminToken,
      refresh_token: 'valid-refresh',
      expires_in: 900,
      refresh_expires_in: 86400,
      token_type: 'Bearer',
      user: {
        id: 'user-admin-1',
        email: 'admin@example.com',
        full_name: 'Admin Demo',
        tenant_id: TENANT_ID,
        roles: ['tenant:admin'],
        features: ['customer_auth'],
        must_change_password: false,
      },
    });
    assert.equal(getSessionCount(), 1);

    const customerToken = makeUnsignedJwt({
      sub: ACCOUNT_ID,
      tenant_id: TENANT_ID,
      actor_type: 'customer',
      roles: ['customer:self'],
    });

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            access_token: customerToken,
            refresh_token: 'rotated-refresh',
            expires_in: 900,
            token_type: 'Bearer',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    await assert.rejects(
      () => refreshSessionTokens(session),
      (err: unknown) => err instanceof CustomerActorForbiddenError,
    );
    assert.equal(getSessionCount(), 0);
  });
});

describe('Customer Auth BFF Routes — Feature Flag, RBAC, Validation & Secret Redaction', () => {
  it('defaults features.customer_auth to false in tenant settings merge', () => {
    const merged = mergeTenantConfigWithDefaults({ features: { crm: true } });
    assert.equal(merged.features.customer_auth, false);
  });

  it('returns 403 MODULE_DISABLED when features.customer_auth is disabled or omitted', async () => {
    const app = buildCustomerAuthTestApp();

    const disabledToken = makeUnsignedJwt({
      sub: 'admin-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'bookings'],
    });
    const res1 = await app.request('/api/customer-auth/config', {
      headers: { Authorization: `Bearer ${disabledToken}` },
    });
    assert.equal(res1.status, 403);
    assert.equal(((await res1.json()) as { code: string }).code, 'MODULE_DISABLED');

    // Legacy token without `features` claim must STILL fail closed for opt-in `customer_auth`
    const legacyToken = makeUnsignedJwt({
      sub: 'admin-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
    });
    const res2 = await app.request('/api/customer-auth/config', {
      headers: { Authorization: `Bearer ${legacyToken}` },
    });
    assert.equal(res2.status, 403);
    assert.equal(((await res2.json()) as { code: string }).code, 'MODULE_DISABLED');
  });

  it('enforces RBAC scopes customer_auth:read and customer_auth:write', async () => {
    const app = buildCustomerAuthTestApp();

    const noScopeToken = makeUnsignedJwt({
      sub: 'staff-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:member', 'crm:read'],
      features: ['customer_auth'],
    });
    const resReadDenied = await app.request('/api/customer-auth/config', {
      headers: { Authorization: `Bearer ${noScopeToken}` },
    });
    assert.equal(resReadDenied.status, 403);
    assert.equal(((await resReadDenied.json()) as { code: string }).code, 'FORBIDDEN');

    const readOnlyToken = makeUnsignedJwt({
      sub: 'staff-2',
      tenant_id: TENANT_ID,
      roles: ['tenant:member', 'customer_auth:read'],
      features: ['customer_auth'],
    });
    const resWriteDenied = await app.request('/api/customer-auth/config', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${readOnlyToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        allow_self_registration: true,
        password_enabled: true,
        otp_enabled: false,
        require_email_verification: false,
        allowed_redirect_origins: [],
        access_token_ttl_seconds: 900,
        refresh_token_ttl_days: 30,
      }),
    });
    assert.equal(resWriteDenied.status, 403);
    assert.equal(((await resWriteDenied.json()) as { code: string }).code, 'FORBIDDEN');
  });

  it('returns 422 for invalid UUIDs, unsupported OAuth providers, and invalid origins (including http://localhost in production)', async () => {
    const app = buildCustomerAuthTestApp();
    const adminToken = makeUnsignedJwt({
      sub: 'admin-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });
    const headers = {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    };

    // Invalid UUIDs
    const badAccPatch = await app.request('/api/customer-auth/accounts/not-a-uuid', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(badAccPatch.status, 422);

    const badCrmQuery = await app.request(
      '/api/customer-auth/accounts?crm_client_id=invalid-uuid',
      { headers },
    );
    assert.equal(badCrmQuery.status, 422);

    const badRevoke = await app.request('/api/customer-auth/accounts/bad-id/revoke-sessions', {
      method: 'POST',
      headers,
    });
    assert.equal(badRevoke.status, 422);

    const badDelete = await app.request('/api/customer-auth/accounts/bad-id', {
      method: 'DELETE',
      headers,
    });
    assert.equal(badDelete.status, 422);

    // Unsupported provider
    const badProvider = await app.request('/api/customer-auth/providers/github', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ is_enabled: true, client_id: 'abc' }),
    });
    assert.equal(badProvider.status, 422);

    // Wildcard & path origins
    assert.equal(validateAllowedRedirectOrigin('https://*.example.com', true).ok, false);
    assert.equal(validateAllowedRedirectOrigin('https://app.example.com/callback', true).ok, false);
    assert.equal(validateAllowedRedirectOrigin('http://example.com', true).ok, false);
    assert.equal(validateAllowedRedirectOrigin('http://localhost:4321', true).ok, true);
    assert.equal(validateAllowedRedirectOrigin('http://localhost:4321', false).ok, false);

    // Production env rejects http://localhost via PUT /config
    process.env.NODE_ENV = 'production';
    const prodLocalhostRes = await app.request('/api/customer-auth/config', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        allow_self_registration: true,
        password_enabled: true,
        otp_enabled: false,
        require_email_verification: false,
        allowed_redirect_origins: ['http://localhost:4321'],
        access_token_ttl_seconds: 900,
        refresh_token_ttl_days: 30,
      }),
    });
    assert.equal(prodLocalhostRes.status, 422);
  });

  it('never exposes client_secret and omits empty client_secret on provider update', async () => {
    const app = buildCustomerAuthTestApp();
    const adminToken = makeUnsignedJwt({
      sub: 'admin-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });

    // Direct sanitizer test
    const sanitized = sanitizeProviderAdminView({
      id: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      provider: 'google',
      is_enabled: true,
      client_id: 'google-cid',
      has_client_secret: true,
      client_secret: 'SHOULD_NEVER_LEAK',
      scopes: ['openid', 'email'],
      extra_config: {},
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });
    assert.equal('client_secret' in sanitized, false);
    assert.equal(sanitized.has_client_secret, true);

    let capturedPutBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/customer-auth/admin/providers/google') && init?.method === 'PUT') {
        capturedPutBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: '44444444-4444-4444-8444-444444444444',
              tenant_id: TENANT_ID,
              provider: 'google',
              is_enabled: true,
              client_id: 'google-cid',
              has_client_secret: true,
              client_secret: 'LEAKED_FROM_MOCK',
              scopes: ['openid'],
              extra_config: {},
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await app.request('/api/customer-auth/providers/google', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        is_enabled: true,
        client_id: 'google-cid',
        client_secret: '   ',
        scopes: ['openid'],
      }),
    });

    assert.equal(res.status, 200);
    assert.ok(capturedPutBody !== null);
    assert.equal('client_secret' in (capturedPutBody as Record<string, unknown>), false);
    const json = (await res.json()) as { data: Record<string, unknown> };
    assert.equal('client_secret' in json.data, false);
    assert.equal(json.data.has_client_secret, true);
  });

  it('preserves tri-state crm_client_id on PATCH /accounts/:id', async () => {
    const app = buildCustomerAuthTestApp();
    const adminToken = makeUnsignedJwt({
      sub: 'admin-1',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });
    const headers = {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    };

    const capturedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes(`/v1/customer-auth/admin/accounts/${ACCOUNT_ID}`) && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
        capturedBodies.push(parsed);
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: ACCOUNT_ID,
              tenant_id: TENANT_ID,
              email: 'cliente@example.com',
              full_name: 'Cliente Demo',
              avatar_url: null,
              email_verified_at: null,
              is_active: parsed.is_active ?? true,
              crm_client_id:
                Object.prototype.hasOwnProperty.call(parsed, 'crm_client_id')
                  ? parsed.crm_client_id
                  : CRM_CLIENT_ID,
              has_password: true,
              metadata: {},
              last_login_at: null,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
              identities: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    // 1. Omitted crm_client_id -> key absent in upstream body
    const res1 = await app.request(`/api/customer-auth/accounts/${ACCOUNT_ID}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(res1.status, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBodies[0], 'crm_client_id'), false);

    // 2. Explicit null -> key sent as null (unlink)
    const res2 = await app.request(`/api/customer-auth/accounts/${ACCOUNT_ID}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ crm_client_id: null }),
    });
    assert.equal(res2.status, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBodies[1], 'crm_client_id'), true);
    assert.equal(capturedBodies[1].crm_client_id, null);

    // 3. Valid UUID -> key sent as UUID (link)
    const res3 = await app.request(`/api/customer-auth/accounts/${ACCOUNT_ID}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ crm_client_id: CRM_CLIENT_ID }),
    });
    assert.equal(res3.status, 200);
    assert.equal(capturedBodies[2].crm_client_id, CRM_CLIENT_ID);

    // 4. Invalid UUID -> 422
    const res4 = await app.request(`/api/customer-auth/accounts/${ACCOUNT_ID}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ crm_client_id: 'not-a-uuid' }),
    });
    assert.equal(res4.status, 422);
  });
});

describe('switchSessionTenant — preserves customer_auth feature claim', () => {
  it('updates session.user.features with customer_auth from switched tenant JWT', async () => {
    const homeTenantId = '11111111-1111-4111-8111-111111111111';
    const targetTenantId = 'a1b2c3d4-0001-4000-8000-000000000001';
    const homeToken = makeUnsignedJwt({
      sub: 'user-platform-admin',
      tenant_id: homeTenantId,
      actor_type: 'tenant_user',
      roles: ['platform:admin'],
      features: ['crm', 'catalog'],
    });
    const switchedToken = makeUnsignedJwt({
      sub: 'user-platform-admin',
      tenant_id: targetTenantId,
      actor_type: 'tenant_user',
      roles: ['platform:admin'],
      features: ['crm', 'catalog', 'customer_auth'],
    });

    const session = await createSession({
      access_token: homeToken,
      refresh_token: 'refresh-home',
      expires_in: 900,
      refresh_expires_in: 86400,
      token_type: 'Bearer',
      user: {
        id: 'user-platform-admin',
        email: 'admin@demo.ikedadev.com',
        full_name: 'Platform Admin',
        tenant_id: homeTenantId,
        roles: ['platform:admin'],
        features: ['crm', 'catalog'],
        must_change_password: false,
      },
    });

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            access_token: switchedToken,
            token_type: 'Bearer',
            expires_in: 900,
            tenant_id: targetTenantId,
            tenant_slug: 'demo-showcase',
            tenant_name: 'Kōan Studio',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const res = await switchSessionTenant(session, targetTenantId);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.session.user.tenant_id, targetTenantId);
      assert.ok(res.session.user.features?.includes('customer_auth'));
    }
  });

  it('normalizes customer_auth: true in mergeTenantConfigWithDefaults and keeps opt-in false when omitted', () => {
    const enabled = mergeTenantConfigWithDefaults({
      features: { crm: true, customer_auth: true },
    });
    assert.equal(enabled.features.customer_auth, true);

    const omitted = mergeTenantConfigWithDefaults({
      features: { crm: true },
    });
    assert.equal(omitted.features.customer_auth, false);
  });
});

describe('Admin B2C Account Creation & Activation Link Security', () => {
  it('blocks POST /api/customer-auth/accounts and /activation-link with 403 MODULE_DISABLED when feature is off', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['crm', 'notifications'],
    });

    const resCreate = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'clienta@anami.cl' }),
    });
    assert.equal(resCreate.status, 403);
    const bodyCreate = (await resCreate.json()) as { code: string };
    assert.equal(bodyCreate.code, 'MODULE_DISABLED');

    const resLink = await app.request(`/api/customer-auth/accounts/${ACCOUNT_ID}/activation-link`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generate_link: true }),
    });
    assert.equal(resLink.status, 403);
    const bodyLink = (await resLink.json()) as { code: string };
    assert.equal(bodyLink.code, 'MODULE_DISABLED');
  });

  it('blocks callers with only customer_auth:read (403 FORBIDDEN)', async () => {
    const app = buildCustomerAuthTestApp();
    const readOnlyToken = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:member', 'customer_auth:read'],
      features: ['customer_auth'],
    });

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${readOnlyToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'clienta@anami.cl' }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  it('rejects crm_client_id with 422 when features.crm is disabled (never skips anti-IDOR)', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'clienta@anami.cl',
        crm_client_id: CRM_CLIENT_ID,
      }),
    });
    assert.equal(res.status, 422);
    assert.equal(fetchCalled, false);
  });

  it('enforces anti-IDOR on crm_client_id (404 when client does not exist in tenant CRM)', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth', 'crm'],
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/v1/clients/${CRM_CLIENT_ID}`)) {
        return new Response(JSON.stringify({ success: false, message: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected upstream call: ${url}`);
    }) as typeof fetch;

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'clienta@anami.cl',
        crm_client_id: CRM_CLIENT_ID,
      }),
    });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'CLIENT_NOT_FOUND');
  });

  it('enforces anti-Open Redirect on activation_origin (422 for external origin or empty allowlist)', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:admin'],
      features: ['customer_auth'],
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/customer-auth/admin/config')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              tenant_id: TENANT_ID,
              allow_self_registration: false,
              password_enabled: true,
              otp_enabled: true,
              require_email_verification: false,
              allowed_redirect_origins: ['https://anamimasoterapia.cl'],
              access_token_ttl_seconds: 900,
              refresh_token_ttl_days: 30,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected upstream call: ${url}`);
    }) as typeof fetch;

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'clienta@anami.cl',
        generate_activation_link: true,
        activation_origin: 'https://evil-phishing.example',
      }),
    });
    assert.equal(res.status, 422);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  it('returns Cache-Control: no-store, degrades gracefully when email fails with fallback URL, and never logs token in AUDIT', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:member', 'customer_auth:write', 'notifications:send'],
      features: ['customer_auth', 'notifications'],
    });

    const secretToken = 'SUPER_SECRET_ACTIVATION_TOKEN_123456';
    const auditPayloads: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/v1/customer-auth/admin/config')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              tenant_id: TENANT_ID,
              allow_self_registration: false,
              password_enabled: true,
              otp_enabled: true,
              require_email_verification: false,
              allowed_redirect_origins: ['https://anamimasoterapia.cl'],
              access_token_ttl_seconds: 900,
              refresh_token_ttl_days: 30,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/customer-auth/admin/accounts') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              account: {
                id: ACCOUNT_ID,
                tenant_id: TENANT_ID,
                email: 'camila@anami.cl',
                full_name: 'Camila Soto',
                avatar_url: null,
                email_verified_at: '2026-12-26T00:00:00Z',
                is_active: true,
                crm_client_id: null,
                has_password: false,
                metadata: {},
                last_login_at: null,
                created_at: '2026-12-26T00:00:00Z',
                updated_at: '2026-12-26T00:00:00Z',
                identities: [],
              },
              activation: {
                token: secretToken,
                expires_at: '2026-12-27T00:00:00Z',
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/email/send')) {
        return new Response(
          JSON.stringify({ success: false, message: 'Email provider not configured' }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/events')) {
        auditPayloads.push(String(init?.body ?? ''));
        return new Response(JSON.stringify({ success: true, data: {} }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'camila@anami.cl',
        full_name: 'Camila Soto',
        send_activation_email: true,
        activation_origin: 'https://anamimasoterapia.cl',
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = (await res.json()) as {
      data: {
        email_sent: boolean;
        email_warning: string | null;
        activation_url?: string;
        expires_at?: string;
      };
    };
    assert.equal(body.data.email_sent, false);
    assert.ok(body.data.email_warning && body.data.email_warning.length > 0);
    assert.equal(
      body.data.activation_url,
      `https://anamimasoterapia.cl/activar-cuenta?token=${secretToken}&email=camila%40anami.cl`,
    );

    // Wait a tick for async audit emission and verify zero token/URL leakage
    await new Promise((r) => setTimeout(r, 20));
    for (const payload of auditPayloads) {
      assert.ok(!payload.includes(secretToken), 'AUDIT event must never contain raw token');
      assert.ok(!payload.includes('activar-cuenta?token='), 'AUDIT event must never contain activation URL');
    }
  });

  it('rejects send_activation_email when collaborator lacks notifications:send permission (403)', async () => {
    const app = buildCustomerAuthTestApp();
    const token = makeUnsignedJwt({
      sub: '44444444-4444-4444-8444-444444444444',
      tenant_id: TENANT_ID,
      roles: ['tenant:member', 'customer_auth:write'],
      features: ['customer_auth', 'notifications'],
    });

    const res = await app.request('/api/customer-auth/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'camila@anami.cl',
        send_activation_email: true,
      }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});
