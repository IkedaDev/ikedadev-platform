import {
  IkedaApiError,
  IkedaNetworkError,
  IkedaSecurityError,
  IkedaTimeoutError,
  IkedaValidationError,
} from './errors.js';
import { HttpClient, assertUuid, type HttpClientConfig } from './http.js';
import { CatalogModule } from './modules/catalog.js';
import { ContentModule } from './modules/content.js';
import { EventsModule } from './modules/events.js';
import { IdentityModule } from './modules/identity.js';
import type { GetSiteStatusOptions, SiteStatusResult } from './types/identity.js';

export type IkedaClientConfig = HttpClientConfig;

/**
 * Official IkedaDev Platform SDK client.
 *
 * Modular architecture covering `content`, `catalog`, `identity`, and `events`
 * with zero-breaking-change expansion for remaining services.
 */
export class IkedaClient {
  public readonly http: HttpClient;
  public readonly content: ContentModule;
  public readonly catalog: CatalogModule;
  public readonly identity: IdentityModule;
  public readonly events: EventsModule;

  constructor(config: IkedaClientConfig) {
    this.http = new HttpClient(config);
    this.content = new ContentModule(this.http);
    this.catalog = new CatalogModule(this.http);
    this.identity = new IdentityModule(this.http);
    this.events = new EventsModule(this.http);
  }

  /**
   * Performs a lightweight authenticated check to determine whether the tenant's site
   * is active or suspended, without throwing on `401`, `5xx`, timeout, or network errors.
   *
   * - `401 Unauthorized` -> `{ suspended: true, status: 'SUSPENDED', httpStatus: 401 }`
   * - `200 OK` -> `{ suspended: false, status: 'ACTIVE', httpStatus: 200 }`
   * - Domain probe `403` with `code === 'MODULE_DISABLED'` -> `{ suspended: false, status: 'ACTIVE', httpStatus: 403 }`
   *   (confirms `authenticate_api_key` succeeded on an active tenant before module gating)
   * - Identity `403` (e.g. another tenant's UUID), `5xx`, timeout, or network failure ->
   *   `{ suspended: false, status: 'ERROR' }` so transient outages never mark a site as suspended.
   */
  public async getSiteStatus(options?: GetSiteStatusOptions): Promise<SiteStatusResult> {
    if (options?.tenantId !== undefined) {
      const validTenantId = assertUuid(options.tenantId, 'tenantId');
      try {
        const tenant = await this.identity.getTenant(validTenantId, options.requestOptions);
        const normalizedStatus = tenant.status.trim().toUpperCase();
        if (normalizedStatus === 'SUSPENDED' || normalizedStatus === 'INACTIVE') {
          return {
            suspended: true,
            status: 'SUSPENDED',
            httpStatus: 200,
            tenant,
          };
        }
        return {
          suspended: false,
          status: 'ACTIVE',
          httpStatus: 200,
          tenant,
        };
      } catch (err) {
        return classifySiteStatusError(err, false);
      }
    }

    const service = options?.probe?.service ?? 'content';
    const path = options?.probe?.path ?? (service === 'catalog' ? '/v1/categories' : '/v1/sections');
    try {
      await this.http.requestData<unknown>({
        service,
        method: 'GET',
        path,
        query: { limit: 1 },
        options: options?.requestOptions,
      });
      return {
        suspended: false,
        status: 'ACTIVE',
        httpStatus: 200,
      };
    } catch (err) {
      return classifySiteStatusError(err, true);
    }
  }
}

function classifySiteStatusError(err: unknown, isDomainProbe: boolean): SiteStatusResult {
  if (err instanceof IkedaValidationError || err instanceof IkedaSecurityError) {
    throw err;
  }

  if (err instanceof IkedaApiError) {
    if (err.status === 401) {
      return {
        suspended: true,
        status: 'SUSPENDED',
        httpStatus: 401,
        code: err.code,
        message: err.message,
      };
    }

    if (isDomainProbe && err.status === 403 && err.code === 'MODULE_DISABLED') {
      return {
        suspended: false,
        status: 'ACTIVE',
        httpStatus: 403,
        code: err.code,
        message: err.message,
      };
    }

    return {
      suspended: false,
      status: 'ERROR',
      httpStatus: err.status,
      code: err.code,
      message: err.message,
    };
  }

  if (err instanceof IkedaTimeoutError || err instanceof IkedaNetworkError) {
    return {
      suspended: false,
      status: 'ERROR',
      code: err.code,
      message: err.message,
    };
  }

  return {
    suspended: false,
    status: 'ERROR',
    code: 'UNKNOWN_ERROR',
    message: err instanceof Error ? err.message : String(err),
  };
}

/**
 * Creates a new `IkedaClient` instance with validated routing, security guards, and transport.
 */
export function createIkedaClient(config: IkedaClientConfig): IkedaClient {
  return new IkedaClient(config);
}
