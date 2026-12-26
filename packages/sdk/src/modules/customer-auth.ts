import { IkedaValidationError } from '../errors.js';
import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';

const NUMERIC_CODE_6_RE = /^\d{6}$/;
import type { PaginatedResult, RequestOptions } from '../types/core.js';
import type {
  AdminListCustomerAccountsParams,
  AdminUpdateCustomerAccountPayload,
  CustomerAccountView,
  CustomerAuthCodeRequestResponse,
  CustomerAuthConfig,
  CustomerAuthPublicConfig,
  CustomerAuthTokenResponse,
  CustomerEmailVerifyPayload,
  CustomerLoginPayload,
  CustomerOAuthExchangePayload,
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderName,
  CustomerOAuthStartPayload,
  CustomerOAuthStartResponse,
  CustomerOtpVerifyPayload,
  CustomerPasswordResetPayload,
  CustomerRegisterPayload,
  RevokeCustomerSessionsResult,
  UpdateCustomerProfilePayload,
  UpsertCustomerAuthConfigPayload,
  UpsertCustomerOAuthProviderPayload,
} from '../types/customer-auth.js';

/**
 * Isolated B2C Customer Authentication module (`services/identity-api` `/v1/customer-auth/*`).
 *
 * SSR ergonomics & security:
 * - Public flows (`getPublicConfig`, `register`, `login`, `verifyOtp`, `resetPassword`,
 *   `verifyEmail`, `oauthStart`, `oauthExchange`, `refresh`, `logout`) run with `skipAuth: true`
 *   so an SSR client initialized with `apiKey` never leaks unnecessary credentials.
 * - Customer self-service flows (`getMe`, `updateMe`, `deleteMe`) accept `accessToken` and send
 *   exclusively `Authorization: Bearer <accessToken>` (suppressing `X-Api-Key`).
 * - Server-to-server code issuance (`requestOtp`, `forgotPassword`, `requestEmailVerification`)
 *   and admin methods use the client's configured `X-Api-Key` or B2B Bearer token.
 */
export class CustomerAuthModule {
  constructor(private readonly http: HttpClient) {}

  // ── Public / Storefront Flows (skipAuth: true) ─────────────────────────────

  public async getPublicConfig(
    tenantSlug: string,
    options?: RequestOptions,
  ): Promise<CustomerAuthPublicConfig> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthPublicConfig>({
      service: 'identity',
      method: 'GET',
      path: `/v1/customer-auth/${slug}/public-config`,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async register(
    tenantSlug: string,
    payload: CustomerRegisterPayload,
    options?: RequestOptions,
  ): Promise<CustomerAuthTokenResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthTokenResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/register`,
      body: payload,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async login(
    tenantSlug: string,
    payload: CustomerLoginPayload,
    options?: RequestOptions,
  ): Promise<CustomerAuthTokenResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthTokenResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/login`,
      body: payload,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async verifyOtp(
    tenantSlug: string,
    payload: CustomerOtpVerifyPayload,
    options?: RequestOptions,
  ): Promise<CustomerAuthTokenResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthTokenResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/otp/verify`,
      body: payload,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async resetPassword(
    tenantSlug: string,
    payload: CustomerPasswordResetPayload,
    options?: RequestOptions,
  ): Promise<void> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    await this.http.requestVoid({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/password/reset`,
      body: payload,
      skipAuth: true,
      options,
    });
  }

  public async verifyEmail(
    tenantSlug: string,
    payload: CustomerEmailVerifyPayload,
    options?: RequestOptions,
  ): Promise<void> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const email = payload.email.trim();
    if (!email) {
      throw new IkedaValidationError('email must be a non-empty string', { field: 'email' });
    }
    const code = payload.code.trim();
    if (!NUMERIC_CODE_6_RE.test(code)) {
      throw new IkedaValidationError('code must be an exact 6-digit numeric string', {
        field: 'code',
      });
    }
    await this.http.requestVoid({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/email/verify`,
      body: { email, code },
      skipAuth: true,
      options,
    });
  }

  public async oauthStart(
    tenantSlug: string,
    provider: CustomerOAuthProviderName,
    payload: CustomerOAuthStartPayload,
    options?: RequestOptions,
  ): Promise<CustomerOAuthStartResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const prov = encodePathSegment(provider, 'provider');
    const res = await this.http.requestData<CustomerOAuthStartResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/oauth/${prov}/start`,
      body: payload,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async oauthExchange(
    tenantSlug: string,
    provider: CustomerOAuthProviderName,
    payload: CustomerOAuthExchangePayload,
    options?: RequestOptions,
  ): Promise<CustomerAuthTokenResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const prov = encodePathSegment(provider, 'provider');
    const res = await this.http.requestData<CustomerAuthTokenResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/oauth/${prov}/exchange`,
      body: payload,
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async refresh(
    refreshToken: string,
    options?: RequestOptions,
  ): Promise<CustomerAuthTokenResponse> {
    const res = await this.http.requestData<CustomerAuthTokenResponse>({
      service: 'identity',
      method: 'POST',
      path: '/v1/customer-auth/refresh',
      body: { refresh_token: refreshToken },
      skipAuth: true,
      options,
    });
    return res.data;
  }

  public async logout(refreshToken: string, options?: RequestOptions): Promise<void> {
    await this.http.requestVoid({
      service: 'identity',
      method: 'POST',
      path: '/v1/customer-auth/logout',
      body: { refresh_token: refreshToken },
      skipAuth: true,
      options,
    });
  }

  // ── Authenticated End-Customer Self-Service (Bearer Customer JWT only) ─────

  public async getMe(
    accessToken: string,
    options?: RequestOptions,
  ): Promise<CustomerAccountView> {
    const res = await this.http.requestData<CustomerAccountView>({
      service: 'identity',
      method: 'GET',
      path: '/v1/customer-auth/me',
      bearerTokenOverride: accessToken,
      options,
    });
    return res.data;
  }

  public async updateMe(
    accessToken: string,
    payload: UpdateCustomerProfilePayload,
    options?: RequestOptions,
  ): Promise<CustomerAccountView> {
    const res = await this.http.requestData<CustomerAccountView>({
      service: 'identity',
      method: 'PATCH',
      path: '/v1/customer-auth/me',
      body: payload,
      bearerTokenOverride: accessToken,
      options,
    });
    return res.data;
  }

  public async deleteMe(accessToken: string, options?: RequestOptions): Promise<void> {
    await this.http.requestVoid({
      service: 'identity',
      method: 'DELETE',
      path: '/v1/customer-auth/me',
      bearerTokenOverride: accessToken,
      options,
    });
  }

  // ── Server-to-Server Token Delivery (requires tenant X-Api-Key) ────────────

  public async requestOtp(
    tenantSlug: string,
    email: string,
    options?: RequestOptions,
  ): Promise<CustomerAuthCodeRequestResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthCodeRequestResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/otp/request`,
      body: { email },
      options,
    });
    return res.data;
  }

  public async forgotPassword(
    tenantSlug: string,
    email: string,
    options?: RequestOptions,
  ): Promise<CustomerAuthCodeRequestResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthCodeRequestResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/password/forgot`,
      body: { email },
      options,
    });
    return res.data;
  }

  public async requestEmailVerification(
    tenantSlug: string,
    email: string,
    options?: RequestOptions,
  ): Promise<CustomerAuthCodeRequestResponse> {
    const slug = encodePathSegment(tenantSlug, 'tenantSlug');
    const res = await this.http.requestData<CustomerAuthCodeRequestResponse>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/${slug}/email/verification/request`,
      body: { email },
      options,
    });
    return res.data;
  }

  // ── B2B Admin Management (requires customer_auth:read / customer_auth:write) ─

  public async getConfig(options?: RequestOptions): Promise<CustomerAuthConfig> {
    const res = await this.http.requestData<CustomerAuthConfig>({
      service: 'identity',
      method: 'GET',
      path: '/v1/customer-auth/admin/config',
      options,
    });
    return res.data;
  }

  public async upsertConfig(
    payload: UpsertCustomerAuthConfigPayload,
    options?: RequestOptions,
  ): Promise<CustomerAuthConfig> {
    const res = await this.http.requestData<CustomerAuthConfig>({
      service: 'identity',
      method: 'PUT',
      path: '/v1/customer-auth/admin/config',
      body: payload,
      options,
    });
    return res.data;
  }

  public async listProviders(options?: RequestOptions): Promise<CustomerOAuthProviderAdminView[]> {
    const res = await this.http.requestData<CustomerOAuthProviderAdminView[]>({
      service: 'identity',
      method: 'GET',
      path: '/v1/customer-auth/admin/providers',
      options,
    });
    return res.data;
  }

  public async upsertProvider(
    provider: CustomerOAuthProviderName,
    payload: UpsertCustomerOAuthProviderPayload,
    options?: RequestOptions,
  ): Promise<CustomerOAuthProviderAdminView> {
    const prov = encodePathSegment(provider, 'provider');
    const res = await this.http.requestData<CustomerOAuthProviderAdminView>({
      service: 'identity',
      method: 'PUT',
      path: `/v1/customer-auth/admin/providers/${prov}`,
      body: payload,
      options,
    });
    return res.data;
  }

  public async deleteProvider(
    provider: CustomerOAuthProviderName,
    options?: RequestOptions,
  ): Promise<void> {
    const prov = encodePathSegment(provider, 'provider');
    await this.http.requestVoid({
      service: 'identity',
      method: 'DELETE',
      path: `/v1/customer-auth/admin/providers/${prov}`,
      options,
    });
  }

  public async listAccounts(
    params?: AdminListCustomerAccountsParams,
    options?: RequestOptions,
  ): Promise<PaginatedResult<CustomerAccountView>> {
    const crmClientId =
      params?.crm_client_id !== undefined
        ? assertUuid(params.crm_client_id, 'crm_client_id')
        : undefined;
    return this.http.requestPaginated<CustomerAccountView>({
      service: 'identity',
      method: 'GET',
      path: '/v1/customer-auth/admin/accounts',
      query: {
        q: params?.q,
        is_active: params?.is_active,
        crm_client_id: crmClientId,
        page: params?.page,
        limit: params?.limit,
      },
      options,
    });
  }

  public async updateAccount(
    accountId: string,
    payload: AdminUpdateCustomerAccountPayload,
    options?: RequestOptions,
  ): Promise<CustomerAccountView> {
    const id = assertUuid(accountId, 'accountId');
    const body: AdminUpdateCustomerAccountPayload = {
      ...payload,
      crm_client_id:
        payload.crm_client_id !== undefined && payload.crm_client_id !== null
          ? assertUuid(payload.crm_client_id, 'crm_client_id')
          : payload.crm_client_id,
    };
    const res = await this.http.requestData<CustomerAccountView>({
      service: 'identity',
      method: 'PATCH',
      path: `/v1/customer-auth/admin/accounts/${id}`,
      body,
      options,
    });
    return res.data;
  }

  /**
   * Convenience helper to link or unlink a `crm_client_id` on a customer account.
   */
  public async linkCrmClient(
    accountId: string,
    crmClientId: string | null,
    options?: RequestOptions,
  ): Promise<CustomerAccountView> {
    return this.updateAccount(accountId, { crm_client_id: crmClientId }, options);
  }

  public async revokeSessions(
    accountId: string,
    options?: RequestOptions,
  ): Promise<RevokeCustomerSessionsResult> {
    const id = assertUuid(accountId, 'accountId');
    const res = await this.http.requestData<RevokeCustomerSessionsResult>({
      service: 'identity',
      method: 'POST',
      path: `/v1/customer-auth/admin/accounts/${id}/revoke-sessions`,
      options,
    });
    return res.data;
  }

  public async deleteAccount(accountId: string, options?: RequestOptions): Promise<void> {
    const id = assertUuid(accountId, 'accountId');
    await this.http.requestVoid({
      service: 'identity',
      method: 'DELETE',
      path: `/v1/customer-auth/admin/accounts/${id}`,
      options,
    });
  }
}
