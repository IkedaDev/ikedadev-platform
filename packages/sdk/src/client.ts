import {
  IkedaApiError,
  IkedaNetworkError,
  IkedaSecurityError,
  IkedaTimeoutError,
  IkedaValidationError,
} from './errors.js';
import { HttpClient, assertUuid, type HttpClientConfig } from './http.js';
import { BillingModule } from './modules/billing.js';
import { BookingsModule } from './modules/bookings.js';
import { CatalogModule } from './modules/catalog.js';
import { ContentModule } from './modules/content.js';
import { CrmModule } from './modules/crm.js';
import { CustomerAuthModule } from './modules/customer-auth.js';
import { EventsModule } from './modules/events.js';
import { IdentityModule } from './modules/identity.js';
import { InventoryModule } from './modules/inventory.js';
import { MediaModule } from './modules/media.js';
import { NotificationsModule } from './modules/notifications.js';
import { OffersModule } from './modules/offers.js';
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
  public readonly customerAuth: CustomerAuthModule;
  public readonly events: EventsModule;
  public readonly crm: CrmModule;
  public readonly bookings: BookingsModule;
  public readonly media: MediaModule;
  public readonly notifications: NotificationsModule;
  public readonly offers: OffersModule;
  public readonly billing: BillingModule;
  public readonly inventory: InventoryModule;

  constructor(config: IkedaClientConfig) {
    this.http = new HttpClient(config);
    this.content = new ContentModule(this.http);
    this.catalog = new CatalogModule(this.http);
    this.identity = new IdentityModule(this.http);
    this.customerAuth = new CustomerAuthModule(this.http);
    this.events = new EventsModule(this.http);
    this.crm = new CrmModule(this.http);
    this.bookings = new BookingsModule(this.http);
    this.media = new MediaModule(this.http);
    this.notifications = new NotificationsModule(this.http);
    this.offers = new OffersModule(this.http);
    this.billing = new BillingModule(this.http);
    this.inventory = new InventoryModule(this.http);
  }

  /**
   * Performs a lightweight authenticated check to determine whether the tenant's site
   * is active or suspended, without throwing on `401`, `5xx`, timeout, or network errors.
   *
   * Primary path: calls `GET /v1/tenants/me/status` in a single request (exposing `reason`
   * and `reasons` when suspended, or `{ suspended: false, status: 'ACTIVE', reasons: [] }`
   * when active). If the backend responds `404`/`405` (older deployment without the endpoint),
   * falls back transparently to `GET /v1/tenants/{tenantId}` or the domain probe.
   *
   * - `200 OK` (`ACTIVE`) -> `{ suspended: false, status: 'ACTIVE', httpStatus: 200, reasons: [] }`
   * - `200 OK` (`SUSPENDED`) -> `{ suspended: true, status: 'SUSPENDED', httpStatus: 200, reason, reasons }`
   * - `401 Unauthorized` -> `{ suspended: true, status: 'SUSPENDED', httpStatus: 401, reason: 'UNKNOWN', reasons: [] }`
   * - Domain probe `403` with `code === 'MODULE_DISABLED'` -> `{ suspended: false, status: 'ACTIVE', httpStatus: 403 }`
   * - `5xx`, timeout, or network failure -> `{ suspended: false, status: 'ERROR' }`
   *   so transient outages never mark a site as suspended.
   */
  public async getSiteStatus(options?: GetSiteStatusOptions): Promise<SiteStatusResult> {
    const validTenantId =
      options?.tenantId !== undefined ? assertUuid(options.tenantId, 'tenantId') : undefined;

    if (!options?.probe) {
      try {
        const siteStatus = await this.identity.getMyTenantStatus(options?.requestOptions);
        const normalizedStatus = siteStatus.status.trim().toUpperCase();
        if (normalizedStatus === 'SUSPENDED' || normalizedStatus === 'INACTIVE') {
          const reasons = Array.isArray(siteStatus.reasons) ? siteStatus.reasons : [];
          const primaryReason =
            (typeof siteStatus.primary_reason === 'string' && siteStatus.primary_reason.trim()) ||
            reasons[0] ||
            'UNKNOWN';
          return {
            suspended: true,
            status: 'SUSPENDED',
            httpStatus: 200,
            reason: primaryReason,
            reasons,
          };
        }
        return {
          suspended: false,
          status: 'ACTIVE',
          httpStatus: 200,
          reasons: [],
        };
      } catch (err) {
        const isMissingEndpoint =
          err instanceof IkedaApiError && (err.status === 404 || err.status === 405);
        if (!isMissingEndpoint) {
          return classifySiteStatusError(err, false);
        }
        // Fallback for older backends that do not expose GET /v1/tenants/me/status yet
      }
    }

    if (validTenantId !== undefined) {
      try {
        const tenant = await this.identity.getTenant(validTenantId, options?.requestOptions);
        const normalizedStatus = tenant.status.trim().toUpperCase();
        if (normalizedStatus === 'SUSPENDED' || normalizedStatus === 'INACTIVE') {
          const reasons = Array.isArray(tenant.suspension_reasons)
            ? tenant.suspension_reasons
            : [];
          return {
            suspended: true,
            status: 'SUSPENDED',
            httpStatus: 200,
            reason: reasons[0] ?? 'UNKNOWN',
            reasons,
            tenant,
          };
        }
        return {
          suspended: false,
          status: 'ACTIVE',
          httpStatus: 200,
          reasons: [],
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
        reasons: [],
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
        reason: 'UNKNOWN',
        reasons: [],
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
