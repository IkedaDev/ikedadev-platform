import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';
import type { RequestOptions } from '../types/core.js';
import type { Tenant, TenantBranding, TenantSiteStatus } from '../types/identity.js';

export class IdentityModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Retrieves the sanitized availability status (`ACTIVE` or `SUSPENDED` + reasons)
   * for the tenant owning the configured `X-Api-Key` (`GET /v1/tenants/me/status`).
   */
  public async getMyTenantStatus(options?: RequestOptions): Promise<TenantSiteStatus> {
    const result = await this.http.requestData<TenantSiteStatus>({
      service: 'identity',
      method: 'GET',
      path: '/v1/tenants/me/status',
      options,
    });
    return result.data;
  }

  /**
   * Retrieves a tenant by UUID (`GET /v1/tenants/{id}`).
   *
   * Requires authentication as the own tenant or `platform:admin`.
   */
  public async getTenant(id: string, options?: RequestOptions): Promise<Tenant> {
    const validId = assertUuid(id, 'id');
    const result = await this.http.requestData<Tenant>({
      service: 'identity',
      method: 'GET',
      path: `/v1/tenants/${encodePathSegment(validId, 'id')}`,
      options,
    });
    return result.data;
  }

  /**
   * Retrieves a tenant via `GET /v1/tenants/{id}` and projects its white-label
   * `branding` and `locale` configuration safely.
   */
  public async getTenantBranding(
    tenantId: string,
    options?: RequestOptions,
  ): Promise<TenantBranding> {
    const tenant = await this.getTenant(tenantId, options);
    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      branding: tenant.config?.branding ?? {},
      locale: tenant.config?.locale ?? {},
    };
  }
}
