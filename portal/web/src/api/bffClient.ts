import { BASE_URL } from './http';
import { authSettingsApi } from './modules/authSettings';
import { billingApi } from './modules/billing';
import { contentMediaApi } from './modules/contentMedia';
import { crmCatalogApi } from './modules/crmCatalog';
import { customerAuthApi } from './modules/customerAuth';
import { identityTelemetryApi } from './modules/identityTelemetry';
import { inventoryApi } from './modules/inventory';
import { notificationsOffersApi } from './modules/notificationsOffers';
import { platformApi } from './modules/platform';
import { schedulingApi } from './modules/scheduling';

export {
  BffApiError,
  registerGlobalErrorNotifier,
  registerUnauthorizedHandler,
  type GlobalErrorNotifier,
  type UnauthorizedHandler,
} from './http';

export const bffClient = {
  baseUrl: BASE_URL,
  ...authSettingsApi,
  ...crmCatalogApi,
  ...schedulingApi,
  ...identityTelemetryApi,
  ...contentMediaApi,
  ...billingApi,
  ...platformApi,
  ...notificationsOffersApi,
  ...customerAuthApi,
  ...inventoryApi,
};
