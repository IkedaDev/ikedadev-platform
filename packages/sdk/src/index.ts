export { createIkedaClient, IkedaClient, type IkedaClientConfig } from './client.js';

export {
  HttpClient,
  assertUuid,
  encodePathSegment,
  type HttpClientConfig,
  type HttpRequestParams,
  type IkedaAuthConfig,
  type IkedaRetryConfig,
  type IkedaRoutingConfig,
  type ResolvedAuthCredential,
} from './http.js';

export {
  IkedaApiError,
  IkedaError,
  IkedaNetworkError,
  IkedaSecurityError,
  IkedaTimeoutError,
  IkedaValidationError,
  isModuleDisabledError,
  type IkedaApiErrorOptions,
  type IkedaErrorOptions,
} from './errors.js';

export {
  CRITERIA_LIMITS,
  CriteriaBuilder,
  FilterGroupBuilder,
  criteria,
  resolveCriteria,
} from './criteria.js';

export {
  ContentModule,
  type GalleryConditionalResult,
  type GalleryRequestOptions,
  type ListArticlesParams,
  type ListGalleriesParams,
  type ListSectionsParams,
} from './modules/content.js';
export { CatalogModule } from './modules/catalog.js';
export { IdentityModule } from './modules/identity.js';
export { CustomerAuthModule } from './modules/customer-auth.js';
export { EventsModule } from './modules/events.js';
export { CrmModule } from './modules/crm.js';
export { BookingsModule } from './modules/bookings.js';
export { MediaModule } from './modules/media.js';
export { NotificationsModule } from './modules/notifications.js';
export { OffersModule } from './modules/offers.js';
export { BillingModule } from './modules/billing.js';
export { InventoryModule } from './modules/inventory.js';

export {
  MONOLITH_SERVICE_PREFIXES,
  type ApiResponse,
  type AppErrorBody,
  type ConditionalResult,
  type Criteria,
  type FilterCondition,
  type FilterGroup,
  type FilterOperator,
  type FilterRule,
  type IkedaServiceName,
  type OrderBy,
  type OrderDirection,
  type PaginatedApiResponse,
  type PaginatedResult,
  type Pagination,
  type PaginationMeta,
  type RequestOptions,
  type ValidationErrorDetail,
} from './types/core.js';

export { SITE_SECTION_BLUEPRINT_SCHEMA_VERSION } from './types/content.js';

export type {
  Article,
  ArticleSeo,
  ArticleStatus,
  ContentCategory,
  ContentTag,
  Gallery,
  GalleryItem,
  GalleryItemMetadata,
  GallerySeo,
  GalleryStatus,
  ImportSectionsResult,
  PreviewArticle,
  SectionFieldDefinition,
  SectionFieldType,
  SectionImportMode,
  SectionStatus,
  SiteSection,
  SiteSectionBlueprint,
  SiteSectionBlueprintItem,
  SiteSettingFieldDefinition,
  SiteSettingFieldType,
  SiteSettingMediaContext,
  SiteSettingOption,
  SiteSettings,
  SiteSettingsBlueprint,
} from './types/content.js';

export type {
  BundleCatalogItem,
  BundleComponent,
  BundleItemDetails,
  CatalogCategory,
  CatalogItem,
  CatalogItemBase,
  CatalogItemType,
  CatalogItemVariant,
  CatalogOptionAxis,
  CatalogVariant,
  ItemDetails,
  ProductCatalogItem,
  ProductItemDetails,
  ServiceCatalogItem,
  ServiceItemDetails,
} from './types/catalog.js';

export type {
  GetSiteStatusOptions,
  PublicTenantBranding,
  SiteStatusProbeConfig,
  SiteStatusResult,
  SiteStatusState,
  Tenant,
  TenantBranding,
  TenantBrandingConfig,
  TenantConfig,
  TenantFeaturesConfig,
  TenantLocaleConfig,
  TenantSiteStatus,
  TenantStatus,
  ThemeMode,
} from './types/identity.js';

export type {
  Calendar,
  CalendarEvent,
  CalendarEventStatus,
  CalendarSettings,
  CalendarWhatsappMode,
  CreateCalendarEventPayload,
  GetPublicCalendarScheduleParams,
  PublicCalendarSchedule,
  PublicCalendarsResponse,
  PublicTimeBlock,
  PublicWebCalendar,
  WorkingHoursInterval,
  WorkingHoursMap,
} from './types/events.js';

export type { CreateCrmClientPayload, CrmClient } from './types/crm.js';

export type {
  Booking,
  BookingItem,
  BookingItemInput,
  BookingStatus,
  CreateBookingPayload,
} from './types/bookings.js';

export type {
  AssetKind,
  ListMediaParams,
  MediaAsset,
  MediaContext,
  MediaStatus,
  MediaVisibility,
} from './types/media.js';

export type {
  ActiveOffersConditionalResult,
  ActiveOffersRequestOptions,
  AppliedOfferLineBreakdown,
  AppliedOfferSummary,
  CouponStatus,
  DiscountType,
  EvaluatedLine,
  EvaluateOffersInput,
  EvaluationLineInput,
  ListOfferRedemptionsParams,
  Offer,
  OfferConditionsV1,
  OfferEvaluationResult,
  OfferRedemption,
  OfferSchedule,
  OfferTarget,
  OfferType,
  PublicActiveOffer,
  RedeemOffersInput,
  RedeemOffersOptions,
  RedeemOffersResult,
  RedemptionReferenceType,
  RedemptionStatus,
  ScheduleWindow,
  TargetScopeType,
} from './types/offers.js';

export type {
  AdminListCustomerAccountsParams,
  AdminUpdateCustomerAccountPayload,
  CustomerAccountView,
  CustomerAuthCodeRequestResponse,
  CustomerAuthConfig,
  CustomerAuthPublicConfig,
  CustomerAuthTokenPurpose,
  CustomerAuthTokenResponse,
  CustomerEmailVerifyPayload,
  CustomerIdentity,
  CustomerLoginPayload,
  CustomerOAuthExchangePayload,
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderName,
  CustomerOAuthStartPayload,
  CustomerOAuthStartResponse,
  CustomerOtpVerifyPayload,
  CustomerPasswordResetPayload,
  CustomerRegisterPayload,
  IssuedCustomerAuthDelivery,
  PublicOAuthProviderInfo,
  RevokeCustomerSessionsResult,
  UpdateCustomerProfilePayload,
  UpsertCustomerAuthConfigPayload,
  UpsertCustomerOAuthProviderPayload,
} from './types/customer-auth.js';

export type {
  BillingInterval,
  BillingSummary,
  CreateCheckoutPayload,
  CreateInvoicePayload,
  CurrencyBillingSummary,
  GatewayEnvironment,
  GatewayProvider,
  GetBillingSummaryParams,
  Invoice,
  InvoiceItem,
  InvoiceItemInput,
  InvoiceStatus,
  PaymentSource,
  PaymentTransaction,
  PaymentTransactionStatus,
  RefundStatus,
  Subscription,
  SubscriptionPlan,
  SubscriptionStatus,
} from './types/billing.js';

export { SYSTEM_EMAIL_TEMPLATE_KEYS } from './types/notifications.js';

export type {
  DeliveryStatus,
  EmailDelivery,
  EmailProviderType,
  NotificationChannel,
  NotificationScope,
  SendDirectEmailPayload,
  SendEmailBasePayload,
  SendEmailPayload,
  SendSystemTemplateEmailPayload,
  SendTemplateEmailPayload,
  SystemEmailTemplateKey,
  SystemEmailTemplateVariablesMap,
} from './types/notifications.js';

export type {
  CreateMovementInput,
  CreateReservationInput,
  CreateTransferInput,
  GetStockBatchInput,
  GetStockBatchOptions,
  GetStockSummaryParams,
  IdempotentInventoryOptions,
  ListStockParams,
  MovementType,
  ReleaseReservationInput,
  ReservationStatus,
  SearchStockInput,
  StockBatchItemQuery,
  StockBatchItemResult,
  StockLevel,
  StockMovement,
  StockReservation,
  StockSummary,
  TransferMovementsResult,
  Warehouse,
} from './types/inventory.js';
