import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  Article,
  ArticleRevision,
  ArticleStatus,
  AuthMeResponse,
  AvailabilityResult,
  BffHealth,
  BookingStatus,
  BulkCatalogItemInput,
  BulkClientInput,
  BulkImportResult,
  Calendar,
  CalendarEventInstance,
  CalendarEventRecord,
  CalendarSettings,
  CatalogItem,
  CatalogItemMutationPayload,
  CatalogVariant,
  CatalogVariantMutationPayload,
  Category,
  Client,
  ClientBookingsHistory,
  ClientCustomField,
  ClientTag,
  ContentCategory,
  ContentTag,
  CreatedApiKey,
  CreatedTenantUserResult,
  CreateOfferPayload,
  Criteria,
  CustomerSubscription,
  CustomFieldType,
  DuplicateMode,
  EvaluateOffersPayload,
  ExportResponse,
  TagTone,
  DashboardSummary,
  EmailDelivery,
  EmailProviderConfig,
  EnrichedBooking,
  Gallery,
  GalleryItem,
  GalleryItemMetadata,
  GallerySeo,
  GalleryStatus,
  ImportSectionsPayload,
  Offer,
  OfferEvaluationResult,
  OfferRedemption,
  UpdateOfferPayload,
  ImportSectionsResult,
  Invoice,
  MediaAsset,
  MediaContext,
  MediaQuotaUsage,
  MediaVisibility,
  MyPlanResponse,
  NotifyExpiringPlatformResult,
  OnboardTenantPayload,
  OnboardTenantResult,
  PaginatedResponse,
  PaymentGatewayPublicView,
  PaymentRefund,
  PaymentTransaction,
  PlatformBillingOverview,
  PlatformBillingWebhook,
  PlatformBillingWebhookTestResult,
  PlatformCheckoutGatewayOption,
  PlatformRecurringSetupResult,
  PlatformSubscription,
  PlatformSubscriptionCheckoutResult,
  PlatformTenant,
  PlatformTenantsResponse,
  PresignedUpload,
  PreviewTokenResponse,
  ProcessDueResult,
  PublicBrandingResponse,
  PublishHookModule,
  PublishHooksSummaryResponse,
  PublishWebhook,
  SyncPublishHooksPayload,
  SyncPublishHooksResult,
  FlushPublishHooksResult,
  SectionFieldDefinition,
  SectionStatus,
  SendEmailPayload,
  SiteSection,
  SiteSectionBlueprint,
  SiteSettingFieldDefinition,
  SiteSettings,
  SubscriptionLifecycleEvent,
  SubscriptionPlan,
  UpsertEmailProviderConfigPayload,
  TelemetryEvent,
  TelemetryEventKind,
  TelemetryMetricsSummary,
  TenantSettingsResponse,
  TenantSettingsUpdate,
  TenantUser,
  TrackEventInput,
  UpdatePlatformTenantPayload,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
  WorkingHoursMap,
} from '../types/api';

const BASE_URL = (import.meta.env.VITE_BFF_URL || 'http://localhost:4000').replace(/\/+$/, '');

export class BffApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly details?: unknown;
  public notified = false;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'BffApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type GlobalErrorNotifier = (error: BffApiError) => void;
export type UnauthorizedHandler = () => void;

let globalErrorNotifier: GlobalErrorNotifier | null = null;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function registerGlobalErrorNotifier(notifier: GlobalErrorNotifier | null): () => void {
  globalErrorNotifier = notifier;
  return () => {
    if (globalErrorNotifier === notifier) {
      globalErrorNotifier = null;
    }
  };
}

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) {
      unauthorizedHandler = null;
    }
  };
}

function humanizeErrorMessage(status: number, rawMessage?: string): string {
  const trimmed = rawMessage?.trim();
  const isTechnicalOrEmpty =
    !trimmed ||
    /^Error HTTP \d+$/i.test(trimmed) ||
    /^(Forbidden|Unauthorized|Bad Request|Internal Server Error|Not Found|Bad Gateway|Service Unavailable|Gateway Timeout)$/i.test(
      trimmed,
    );

  if (!isTechnicalOrEmpty) {
    return trimmed;
  }

  switch (status) {
    case 400:
      return 'La solicitud contiene datos inválidos. Revisa los campos e intenta nuevamente.';
    case 401:
      return 'Tu sesión ha expirado. Inicia sesión nuevamente.';
    case 403:
      return 'No tienes permisos para realizar esta acción.';
    case 404:
      return 'El recurso solicitado no existe o ya fue eliminado.';
    case 409:
      return 'Existe un conflicto con el estado actual del registro.';
    case 422:
      return 'Algunos campos no son válidos. Revisa el formulario e intenta nuevamente.';
    case 503:
    case 504:
      return 'El servicio está temporalmente no disponible. Intenta nuevamente en unos segundos.';
    default:
      return status >= 500
        ? 'Ocurrió un error inesperado en el servidor. Intenta nuevamente.'
        : 'No se pudo completar la operación.';
  }
}

function notifyIfHandledStatus(error: BffApiError, silent?: boolean): void {
  if (silent || !globalErrorNotifier) return;
  if (error.status !== 401) {
    error.notified = true;
    globalErrorNotifier(error);
  }
}

const PUBLIC_AUTH_PATHS = new Set([
  '/auth/login',
  '/auth/me',
  '/auth/forgot-password',
  '/auth/reset-password',
]);

async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options?: {
    body?: unknown;
    query?: Record<string, string | number | undefined>;
    headers?: Record<string, string>;
    silent?: boolean;
    skipUnauthorizedHandler?: boolean;
    signal?: AbortSignal;
  },
): Promise<T> {
  const url = new URL(`${BASE_URL}${path}`);
  if (options?.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options?.headers ?? {}),
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method,
      headers,
      credentials: 'include',
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const apiErr = new BffApiError(
      0,
      'No se pudo conectar con el servidor. Verifica tu conexión a internet e intenta nuevamente.',
      'NETWORK_ERROR',
      err,
    );
    notifyIfHandledStatus(apiErr, options?.silent);
    throw apiErr;
  }

  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const rawMsg = typeof data?.message === 'string' ? data.message : undefined;
    const apiErr = new BffApiError(
      res.status,
      humanizeErrorMessage(res.status, rawMsg),
      typeof data?.code === 'string' ? data.code : undefined,
      data?.details ?? data?.errors ?? data,
    );
    const isProtectedRoute =
      path.startsWith('/api/') ||
      (path.startsWith('/auth/') && !PUBLIC_AUTH_PATHS.has(path.split('?')[0]));
    if (
      res.status === 401 &&
      isProtectedRoute &&
      !options?.skipUnauthorizedHandler &&
      unauthorizedHandler
    ) {
      unauthorizedHandler();
    }
    notifyIfHandledStatus(apiErr, options?.silent);
    throw apiErr;
  }

  return data as T;
}

function unwrapData<T>(payload: T | { success?: boolean; data?: T }): T {
  if (
    payload !== null &&
    typeof payload === 'object' &&
    'data' in payload &&
    (payload as { data?: T }).data !== undefined
  ) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}

export const bffClient = {
  baseUrl: BASE_URL,

  login: (payload: { email: string; password: string; tenant_slug?: string }) =>
    request<AuthMeResponse>('POST', '/auth/login', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  getMe: () => request<AuthMeResponse>('GET', '/auth/me', { silent: true }),

  refreshSession: () => request<AuthMeResponse>('POST', '/auth/refresh', { silent: true }),

  logout: () => request<{ success: boolean }>('POST', '/auth/logout'),

  switchTenant: (targetTenantId: string | null) =>
    request<AuthMeResponse>('POST', '/auth/switch-tenant', {
      body: { target_tenant_id: targetTenantId },
    }),

  startViewAs: (userId: string) =>
    request<AuthMeResponse>('POST', '/auth/view-as', {
      body: { user_id: userId },
    }),

  stopViewAs: () => request<AuthMeResponse>('DELETE', '/auth/view-as'),

  changePassword: (payload: { current_password: string; new_password: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/change-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  forgotPassword: (payload: { email: string; tenant_slug?: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/forgot-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  resetPassword: (payload: { token: string; new_password: string }) =>
    request<{ success: boolean; message: string }>('POST', '/auth/reset-password', {
      body: payload,
      silent: true,
      skipUnauthorizedHandler: true,
    }),

  health: () => request<BffHealth>('GET', '/health', { silent: true }),

  // Tenant Settings & Public Branding
  getSettings: async (opts?: {
    silent?: boolean;
    skipUnauthorizedHandler?: boolean;
  }): Promise<TenantSettingsResponse> => {
    const res = await request<TenantSettingsResponse | { success: boolean; data: TenantSettingsResponse }>(
      'GET',
      '/api/settings',
      {
        silent: opts?.silent ?? true,
        skipUnauthorizedHandler: opts?.skipUnauthorizedHandler,
      },
    );
    return unwrapData(res);
  },

  updateSettings: async (payload: TenantSettingsUpdate): Promise<TenantSettingsResponse> => {
    const res = await request<TenantSettingsResponse | { success: boolean; data: TenantSettingsResponse }>(
      'PATCH',
      '/api/settings',
      { body: payload },
    );
    return unwrapData(res);
  },

  getPublicBranding: async (slug: string): Promise<PublicBrandingResponse> => {
    const safeSlug = encodeURIComponent(slug.trim().toLowerCase());
    const res = await request<PublicBrandingResponse | { success: boolean; data: PublicBrandingResponse }>(
      'GET',
      `/api/branding/${safeSlug}`,
      { silent: true },
    );
    return unwrapData(res);
  },

  // Dashboard
  getDashboard: async () => {
    const res = await request<{ success: boolean; data: DashboardSummary }>('GET', '/api/dashboard');
    return res.data;
  },

  // CRM Clients
  searchClients: (criteria: Criteria) =>
    request<PaginatedResponse<Client>>('POST', '/api/clients/search', { body: criteria }),

  createClient: async (payload: {
    full_name: string;
    email?: string | null;
    phone?: string | null;
    tax_id?: string | null;
    address?: string | null;
    notes?: string | null;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: Client }>('POST', '/api/clients', {
      body: payload,
    });
    return res.data;
  },

  updateClient: async (
    id: string,
    payload: Partial<{
      full_name: string;
      email: string | null;
      phone: string | null;
      tax_id: string | null;
      address: string | null;
      notes: string | null;
      is_active: boolean;
      tags: string[];
      metadata: Record<string, unknown>;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: Client }>('PATCH', `/api/clients/${id}`, {
      body: payload,
    });
    return res.data;
  },

  deleteClient: (id: string) => request<{ success: boolean }>('DELETE', `/api/clients/${id}`),

  bulkImportClients: async (payload: {
    duplicate_mode: DuplicateMode;
    items: BulkClientInput[];
  }): Promise<BulkImportResult> => {
    const res = await request<{ success: boolean; data: BulkImportResult }>(
      'POST',
      '/api/clients/bulk',
      { body: payload, silent: true },
    );
    return res.data;
  },

  exportClients: async (params?: {
    search?: string;
    tag?: string;
    is_active?: boolean;
  }): Promise<ExportResponse<Client>> => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.tag?.trim()) qs.set('tag', params.tag.trim());
    if (typeof params?.is_active === 'boolean') qs.set('is_active', String(params.is_active));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<ExportResponse<Client>>('GET', `/api/clients/export${suffix}`);
  },

  listClientCustomFields: async (options?: { silent?: boolean }): Promise<ClientCustomField[]> => {
    const res = await request<{ success: boolean; data: ClientCustomField[] }>(
      'GET',
      '/api/clients/custom-fields',
      { silent: options?.silent },
    );
    return res.data;
  },

  createClientCustomField: async (payload: {
    label: string;
    key?: string;
    field_type: CustomFieldType;
    options?: string[];
    placeholder?: string | null;
    is_required?: boolean;
    sort_order?: number;
  }): Promise<ClientCustomField> => {
    const res = await request<{ success: boolean; data: ClientCustomField }>(
      'POST',
      '/api/clients/custom-fields',
      { body: payload },
    );
    return res.data;
  },

  updateClientCustomField: async (
    id: string,
    payload: Partial<{
      label: string;
      field_type: CustomFieldType;
      options: string[];
      placeholder: string | null;
      is_required: boolean;
      sort_order: number;
    }>,
  ): Promise<ClientCustomField> => {
    const res = await request<{ success: boolean; data: ClientCustomField }>(
      'PATCH',
      `/api/clients/custom-fields/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteClientCustomField: (id: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/clients/custom-fields/${encodeURIComponent(id)}`,
    ),

  listClientTags: async (options?: { silent?: boolean }): Promise<ClientTag[]> => {
    const res = await request<{ success: boolean; data: ClientTag[] }>('GET', '/api/clients/tags', {
      silent: options?.silent,
    });
    return res.data;
  },

  createClientTag: async (payload: { name: string; tone?: TagTone }): Promise<ClientTag> => {
    const res = await request<{ success: boolean; data: ClientTag }>('POST', '/api/clients/tags', {
      body: payload,
    });
    return res.data;
  },

  updateClientTag: async (
    id: string,
    payload: Partial<{ name: string; tone: TagTone }>,
  ): Promise<ClientTag> => {
    const res = await request<{ success: boolean; data: ClientTag }>(
      'PATCH',
      `/api/clients/tags/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteClientTag: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/clients/tags/${encodeURIComponent(id)}`),

  getClientBookings: async (
    clientId: string,
    options?: { silent?: boolean },
  ): Promise<ClientBookingsHistory> => {
    const res = await request<{ success: boolean; data: ClientBookingsHistory }>(
      'GET',
      `/api/clients/${encodeURIComponent(clientId)}/bookings`,
      { silent: options?.silent },
    );
    return res.data;
  },

  // Catalog Categories & Items
  listCategories: async () => {
    const res = await request<{ success: boolean; data: Category[] }>('GET', '/api/categories');
    return res.data;
  },

  createCategory: async (payload: {
    name: string;
    slug: string;
    description?: string | null;
    display_order?: number;
  }) => {
    const res = await request<{ success: boolean; data: Category }>('POST', '/api/categories', {
      body: payload,
    });
    return res.data;
  },

  updateCategory: async (
    id: string,
    payload: Partial<{
      name: string;
      slug: string;
      description: string | null;
      display_order: number;
      is_active: boolean;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: Category }>(
      'PATCH',
      `/api/categories/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCategory: (id: string) => request<{ success: boolean }>('DELETE', `/api/categories/${id}`),

  searchItems: (criteria: Criteria) =>
    request<PaginatedResponse<CatalogItem>>('POST', '/api/items/search', { body: criteria }),

  createItem: async (payload: CatalogItemMutationPayload) => {
    const res = await request<{ success: boolean; data: CatalogItem }>('POST', '/api/items', {
      body: payload,
    });
    return res.data;
  },

  updateItem: async (id: string, payload: CatalogItemMutationPayload) => {
    const res = await request<{ success: boolean; data: CatalogItem }>(
      'PATCH',
      `/api/items/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteItem: (id: string) => request<{ success: boolean }>('DELETE', `/api/items/${id}`),

  getItem: async (id: string): Promise<CatalogItem> => {
    const res = await request<{ success: boolean; data: CatalogItem }>('GET', `/api/items/${id}`);
    return res.data;
  },

  listItemVariants: async (itemId: string): Promise<CatalogVariant[]> => {
    const res = await request<{ success: boolean; data: CatalogVariant[] }>(
      'GET',
      `/api/items/${itemId}/variants`,
    );
    return res.data;
  },

  createItemVariant: async (
    itemId: string,
    payload: CatalogVariantMutationPayload & { name: string },
  ): Promise<CatalogVariant> => {
    const res = await request<{ success: boolean; data: CatalogVariant }>(
      'POST',
      `/api/items/${itemId}/variants`,
      { body: payload },
    );
    return res.data;
  },

  updateItemVariant: async (
    itemId: string,
    variantId: string,
    payload: CatalogVariantMutationPayload,
  ): Promise<CatalogVariant> => {
    const res = await request<{ success: boolean; data: CatalogVariant }>(
      'PATCH',
      `/api/items/${itemId}/variants/${variantId}`,
      { body: payload },
    );
    return res.data;
  },

  deleteItemVariant: (itemId: string, variantId: string) =>
    request<{ success: boolean }>('DELETE', `/api/items/${itemId}/variants/${variantId}`),

  bulkImportItems: async (payload: {
    duplicate_mode: DuplicateMode;
    items: BulkCatalogItemInput[];
  }): Promise<BulkImportResult> => {
    const res = await request<{ success: boolean; data: BulkImportResult }>(
      'POST',
      '/api/items/bulk',
      { body: payload, silent: true },
    );
    return res.data;
  },

  exportItems: async (params?: {
    search?: string;
    item_type?: string;
    category_id?: string;
  }): Promise<ExportResponse<CatalogItem>> => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.item_type && params.item_type !== 'ALL') qs.set('item_type', params.item_type);
    if (params?.category_id) qs.set('category_id', params.category_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<ExportResponse<CatalogItem>>('GET', `/api/items/export${suffix}`);
  },

  // Calendars & Availability
  listCalendars: async () => {
    const res = await request<{ success: boolean; data: Calendar[] }>('GET', '/api/calendars');
    return res.data;
  },

  createCalendar: async (payload: {
    name: string;
    timezone: string;
    allow_overlaps: boolean;
    is_public?: boolean;
    owner_user_id?: string | null;
    is_web_default?: boolean;
    public_label?: string | null;
    contact_phone?: string | null;
    display_order?: number;
    working_hours?: WorkingHoursMap | null;
  }) => {
    const res = await request<{ success: boolean; data: Calendar }>('POST', '/api/calendars', {
      body: payload,
    });
    return res.data;
  },

  updateCalendar: async (
    id: string,
    payload: {
      name?: string;
      timezone?: string;
      allow_overlaps?: boolean;
      is_public?: boolean;
      owner_user_id?: string | null;
      is_web_default?: boolean;
      public_label?: string | null;
      contact_phone?: string | null;
      display_order?: number;
      working_hours?: WorkingHoursMap | null;
    },
  ) => {
    const res = await request<{ success: boolean; data: Calendar }>(
      'PATCH',
      `/api/calendars/${id}`,
      { body: payload },
    );
    return res.data;
  },

  getCalendarSettings: async () => {
    const res = await request<{ success: boolean; data: CalendarSettings }>(
      'GET',
      '/api/calendars/settings',
    );
    return res.data;
  },

  updateCalendarSettings: async (payload: CalendarSettings) => {
    const res = await request<{ success: boolean; data: CalendarSettings }>(
      'PATCH',
      '/api/calendars/settings',
      { body: payload },
    );
    return res.data;
  },

  // Calendar free events / time blocks (without service/booking)
  listCalendarEvents: async (params: {
    calendar_id: string;
    starts_at: string;
    ends_at: string;
  }) => {
    const res = await request<{ success: boolean; data: CalendarEventInstance[] }>(
      'GET',
      '/api/events',
      { query: params },
    );
    return res.data;
  },

  getCalendarEvent: async (id: string) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'GET',
      `/api/events/${id}`,
    );
    return res.data;
  },

  createCalendarEvent: async (payload: {
    calendar_id: string;
    title: string;
    description?: string | null;
    starts_at: string;
    ends_at: string;
    timezone?: string;
    rrule?: string | null;
  }) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'POST',
      '/api/events',
      { body: payload },
    );
    return res.data;
  },

  updateCalendarEvent: async (
    id: string,
    payload: {
      title?: string;
      description?: string | null;
      starts_at?: string;
      ends_at?: string;
      rrule?: string | null;
    },
  ) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'PATCH',
      `/api/events/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCalendarEvent: (id: string) =>
    request<{ success: boolean; message: string }>('DELETE', `/api/events/${id}`),

  getAvailability: async (
    calendarId: string,
    params: { starts_at: string; ends_at: string; slot_duration_minutes?: number },
  ) => {
    const res = await request<{ success: boolean; data: AvailabilityResult }>(
      'GET',
      `/api/calendars/${calendarId}/availability`,
      { query: params },
    );
    return res.data;
  },

  // Bookings (BFF Orchestrated: catalog-api + events-api + bookings-api)
  listBookings: async (params: {
    start?: string;
    end?: string;
    calendarId?: string;
    status?: BookingStatus;
  }) => {
    const res = await request<{ success: boolean; data: EnrichedBooking[] }>(
      'GET',
      '/api/bookings',
      { query: params },
    );
    return res.data;
  },

  createBooking: async (payload: {
    clientId: string;
    calendarId: string;
    catalogItemIds: string[];
    startsAt: string;
    notes?: string;
  }) => {
    const res = await request<{ success: boolean; data: EnrichedBooking }>(
      'POST',
      '/api/bookings',
      { body: payload },
    );
    return res.data;
  },

  transitionBookingStatus: async (
    id: string,
    payload: {
      status: BookingStatus;
      cancellationReason?: string;
    },
  ) => {
    const res = await request<{ success: boolean; data: EnrichedBooking }>(
      'PATCH',
      `/api/bookings/${id}/status`,
      { body: payload },
    );
    return res.data;
  },

  deleteBooking: (id: string) => request<{ success: boolean }>('DELETE', `/api/bookings/${id}`),

  // Identity
  listUsers: async () => {
    const res = await request<{ success: boolean; data: TenantUser[] }>(
      'GET',
      '/api/identity/users',
    );
    return res.data;
  },

  createUser: async (payload: {
    email: string;
    full_name: string;
    initial_password?: string;
    temporary_password?: string;
    roles: string[];
    must_change_password?: boolean;
  }) => {
    const res = await request<{ success: boolean; data: TenantUser }>(
      'POST',
      '/api/identity/users',
      { body: payload },
    );
    return res.data;
  },

  deleteUser: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/identity/users/${id}`),

  updateUserRoles: async (id: string, roles: string[]) => {
    const res = await request<{ success: boolean; data: TenantUser }>(
      'PATCH',
      `/api/identity/users/${id}/roles`,
      { body: { roles } },
    );
    return res.data;
  },

  listApiKeyScopes: async () => {
    const res = await request<{ success: boolean; data: ApiKeyScopeCatalog }>(
      'GET',
      '/api/identity/api-keys/scopes',
    );
    return res.data;
  },

  listApiKeys: async () => {
    const res = await request<{ success: boolean; data: ApiKeySummary[] }>(
      'GET',
      '/api/identity/api-keys',
    );
    return res.data;
  },

  createApiKey: async (payload: { name: string; scopes: string[] }) => {
    const res = await request<{ success: boolean; data: CreatedApiKey }>(
      'POST',
      '/api/identity/api-keys',
      { body: payload },
    );
    return res.data;
  },

  revokeApiKey: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/identity/api-keys/${id}`),

  // Telemetry & Audit
  trackTelemetryEvents: async (events: TrackEventInput[]) => {
    const res = await request<{ success: boolean; data: { accepted: number } }>(
      'POST',
      '/api/telemetry/track',
      { body: { events }, silent: true },
    );
    return res.data;
  },

  listTelemetryEvents: (params?: {
    page?: number;
    limit?: number;
    kind?: TelemetryEventKind;
    event_name?: string;
    source?: string;
  }) =>
    request<PaginatedResponse<TelemetryEvent>>('GET', '/api/telemetry/events', {
      query: params,
    }),

  getClientTimeline: (
    clientId: string,
    params?: {
      page?: number;
      limit?: number;
      kind?: TelemetryEventKind;
    },
    options?: { silent?: boolean },
  ) =>
    request<PaginatedResponse<TelemetryEvent>>(
      'GET',
      `/api/telemetry/clients/${encodeURIComponent(clientId)}/timeline`,
      { query: params, silent: options?.silent },
    ),

  getTelemetryMetrics: async (params?: {
    from?: string;
    to?: string;
    kind?: TelemetryEventKind;
    source?: string;
  }) => {
    const res = await request<{
      success: boolean;
      data: TelemetryMetricsSummary;
      meta?: { from: string; to: string };
    }>('GET', '/api/telemetry/metrics', {
      query: params,
    });
    return res.data;
  },

  // Content CMS (Headless Blog)
  listArticles: (params?: {
    page?: number;
    limit?: number;
    status?: ArticleStatus | '';
    q?: string;
    category_id?: string;
  }) =>
    request<PaginatedResponse<Article>>('GET', '/api/content/articles', {
      query: params,
    }),

  getArticle: async (id: string) => {
    const res = await request<{ success: boolean; data: Article }>(
      'GET',
      `/api/content/articles/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createArticle: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: Article }>('POST', '/api/content/articles', {
      body: payload,
    });
    return res.data;
  },

  updateArticle: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: Article }>(
      'PATCH',
      `/api/content/articles/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateArticleStatus: async (
    id: string,
    payload: { status: ArticleStatus; scheduled_for?: string | null },
  ) => {
    const res = await request<{ success: boolean; data: Article }>(
      'PATCH',
      `/api/content/articles/${encodeURIComponent(id)}/status`,
      { body: payload },
    );
    return res.data;
  },

  deleteArticle: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/articles/${encodeURIComponent(id)}`),

  listArticleRevisions: async (id: string) => {
    const res = await request<{ success: boolean; data: ArticleRevision[] }>(
      'GET',
      `/api/content/articles/${encodeURIComponent(id)}/revisions`,
    );
    return res.data;
  },

  restoreArticleRevision: async (articleId: string, revisionId: string) => {
    const res = await request<{ success: boolean; data: Article }>(
      'POST',
      `/api/content/articles/${encodeURIComponent(articleId)}/revisions/${encodeURIComponent(revisionId)}/restore`,
    );
    return res.data;
  },

  generateArticlePreviewToken: async (id: string) => {
    const res = await request<{ success: boolean; data: PreviewTokenResponse }>(
      'POST',
      `/api/content/articles/${encodeURIComponent(id)}/preview-token`,
    );
    return res.data;
  },

  listContentCategories: async () => {
    const res = await request<{ success: boolean; data: ContentCategory[] }>(
      'GET',
      '/api/content/categories',
    );
    return res.data;
  },

  createContentCategory: async (payload: {
    name: string;
    slug?: string;
    description?: string | null;
    display_order?: number;
  }) => {
    const res = await request<{ success: boolean; data: ContentCategory }>(
      'POST',
      '/api/content/categories',
      { body: payload },
    );
    return res.data;
  },

  updateContentCategory: async (
    id: string,
    payload: {
      name?: string;
      slug?: string;
      description?: string | null;
      display_order?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: ContentCategory }>(
      'PATCH',
      `/api/content/categories/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteContentCategory: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/categories/${encodeURIComponent(id)}`),

  listContentTags: async () => {
    const res = await request<{ success: boolean; data: ContentTag[] }>('GET', '/api/content/tags');
    return res.data;
  },

  createContentTag: async (payload: { name: string; slug?: string }) => {
    const res = await request<{ success: boolean; data: ContentTag }>('POST', '/api/content/tags', {
      body: payload,
    });
    return res.data;
  },

  deleteContentTag: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/tags/${encodeURIComponent(id)}`),

  // Transversal Media API (/api/media/*)
  listMediaAssets: (params?: { context?: MediaContext | ''; page?: number; page_size?: number }) =>
    request<PaginatedResponse<MediaAsset>>('GET', '/api/media', {
      query: {
        context: params?.context || undefined,
        page: params?.page,
        page_size: params?.page_size,
      },
    }),

  getMediaQuota: async () => {
    const res = await request<{ success: boolean; data: MediaQuotaUsage }>(
      'GET',
      '/api/media/quota',
    );
    return res.data;
  },

  presignMediaUpload: async (payload: {
    file_name: string;
    mime_type: string;
    size_bytes: number;
    context?: MediaContext;
    visibility?: MediaVisibility;
  }) => {
    const res = await request<{ success: boolean; data: PresignedUpload }>(
      'POST',
      '/api/media/presign',
      { body: payload },
    );
    return res.data;
  },

  confirmMediaUpload: async (payload: {
    asset_id: string;
    alt_text?: string | null;
    width?: number | null;
    height?: number | null;
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'POST',
      '/api/media/confirm',
      { body: payload },
    );
    return res.data;
  },

  updateMediaAsset: async (
    id: string,
    payload: { alt_text?: string | null; context?: MediaContext },
  ) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'PATCH',
      `/api/media/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteMediaAsset: (id: string, permanent = false) =>
    request<{ success: boolean }>('DELETE', `/api/media/${encodeURIComponent(id)}`, {
      query: permanent ? { permanent: 'true' } : undefined,
    }),

  restoreMediaAsset: async (id: string) => {
    const res = await request<{ success: boolean; data: MediaAsset }>(
      'POST',
      `/api/media/${encodeURIComponent(id)}/restore`,
    );
    return res.data;
  },

  listContentWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/content/webhooks',
    );
    return res.data;
  },

  createContentWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/content/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateContentWebhook: async (
    id: string,
    payload: {
      name?: string;
      target_url?: string;
      events?: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'PATCH',
      `/api/content/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteContentWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/webhooks/${encodeURIComponent(id)}`),

  testContentWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/content/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushContentWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/content/webhooks/flush',
    );
    return res.data;
  },

  flushContentWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/content/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },

  // Catalog Deploy Hooks (SSG)
  listCatalogWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/catalog/webhooks',
    );
    return res.data;
  },

  createCatalogWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/catalog/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateCatalogWebhook: async (
    id: string,
    payload: {
      name?: string;
      target_url?: string;
      events?: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'PATCH',
      `/api/catalog/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCatalogWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/catalog/webhooks/${encodeURIComponent(id)}`),

  testCatalogWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/catalog/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushCatalogWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/catalog/webhooks/flush',
    );
    return res.data;
  },

  flushCatalogWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/catalog/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },

  // Platform Super Admin — Tenants
  listPlatformTenants: (params?: {
    search?: string;
    status?: 'ACTIVE' | 'SUSPENDED' | '';
    page?: number;
    limit?: number;
  }) =>
    request<PlatformTenantsResponse>('GET', '/api/platform/tenants', {
      query: {
        search: params?.search,
        status: params?.status || undefined,
        page: params?.page,
        limit: params?.limit,
      },
    }),

  onboardPlatformTenant: async (payload: OnboardTenantPayload) => {
    const res = await request<{ success: boolean; data: OnboardTenantResult }>(
      'POST',
      '/api/platform/tenants/onboard',
      { body: payload },
    );
    return res.data;
  },

  getPlatformTenant: async (id: string) => {
    const res = await request<{ success: boolean; data: PlatformTenant }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  updatePlatformTenant: async (id: string, payload: UpdatePlatformTenantPayload) => {
    const res = await request<{ success: boolean; data: PlatformTenant }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenant: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/platform/tenants/${encodeURIComponent(id)}`),

  listPlatformTenantUsers: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: TenantUser[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users`,
    );
    return res.data;
  },

  createPlatformTenantUser: async (
    tenantId: string,
    payload: {
      email: string;
      full_name: string;
      initial_password?: string;
      roles?: string[];
      must_change_password?: boolean;
    },
  ) => {
    const res = await request<{ success: boolean; data: CreatedTenantUserResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantUser: (tenantId: string, userId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}`,
    ),

  listPlatformTenantApiKeys: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: ApiKeySummary[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys`,
    );
    return res.data;
  },

  createPlatformTenantApiKey: async (
    tenantId: string,
    payload: { name: string; scopes: string[]; expires_at?: string | null },
  ) => {
    const res = await request<{ success: boolean; data: CreatedApiKey }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys`,
      { body: payload },
    );
    return res.data;
  },

  revokePlatformTenantApiKey: (tenantId: string, keyId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/api-keys/${encodeURIComponent(keyId)}`,
    ),

  // Platform Tenant Lifecycle Deploy Hooks (Site Rebuild on features/status changes)
  listPlatformTenantWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks`,
    );
    return res.data;
  },

  createPlatformTenantWebhook: async (
    tenantId: string,
    payload: {
      name: string;
      target_url: string;
      events: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantWebhook: async (
    tenantId: string,
    webhookId: string,
    payload: {
      name?: string;
      target_url?: string;
      events?: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantWebhook: (tenantId: string, webhookId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}`,
    ),

  testPlatformTenantWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/test`,
    );
    return res.data;
  },

  flushPlatformTenantWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/flush`,
    );
    return res.data;
  },

  flushPlatformTenantWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/webhooks/${encodeURIComponent(webhookId)}/flush`,
    );
    return res.data;
  },

  // Site Sections (Dynamic Website Sections)
  listSiteSections: async (status?: SectionStatus) => {
    const res = await request<{ success: boolean; data: SiteSection[] }>(
      'GET',
      '/api/content/sections',
      { query: status ? { status } : undefined },
    );
    return res.data;
  },

  getSiteSection: async (id: string) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'GET',
      `/api/content/sections/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  getSiteSectionByKey: async (key: string) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'GET',
      `/api/content/sections/by-key/${encodeURIComponent(key)}`,
    );
    return res.data;
  },

  createSiteSection: async (payload: {
    section_key: string;
    title: string;
    description?: string | null;
    display_order?: number;
    fields_schema: SectionFieldDefinition[];
    content?: Record<string, unknown>;
    is_structure_locked?: boolean;
  }) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'POST',
      '/api/content/sections',
      { body: payload },
    );
    return res.data;
  },

  updateSiteSection: async (
    id: string,
    payload: {
      section_key?: string;
      title?: string;
      description?: string | null;
      display_order?: number;
      fields_schema?: SectionFieldDefinition[];
      content?: Record<string, unknown>;
      is_structure_locked?: boolean;
    },
  ) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'PATCH',
      `/api/content/sections/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateSiteSectionStatus: async (id: string, status: SectionStatus) => {
    const res = await request<{ success: boolean; data: SiteSection }>(
      'PATCH',
      `/api/content/sections/${encodeURIComponent(id)}/status`,
      { body: { status } },
    );
    return res.data;
  },

  deleteSiteSection: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/sections/${encodeURIComponent(id)}`),

  exportSiteSectionsBlueprint: async (includeContent = true): Promise<SiteSectionBlueprint> => {
    const res = await request<{ success: boolean; data: SiteSectionBlueprint }>(
      'GET',
      '/api/content/sections/export',
      { query: { include_content: includeContent ? 'true' : 'false' } },
    );
    return res.data;
  },

  importSiteSectionsBlueprint: async (
    payload: ImportSectionsPayload,
  ): Promise<ImportSectionsResult> => {
    const res = await request<{ success: boolean; data: ImportSectionsResult }>(
      'POST',
      '/api/content/sections/import',
      { body: payload },
    );
    return res.data;
  },

  getSiteSettings: async (): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'GET',
      '/api/content/site-settings',
    );
    return res.data;
  },

  updateSiteSettings: async (payload: {
    values: Record<string, unknown>;
  }): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'PATCH',
      '/api/content/site-settings',
      { body: payload },
    );
    return res.data;
  },

  putSiteSettingsSchema: async (payload: {
    template_id: string;
    schema_version?: number;
    settings_schema: SiteSettingFieldDefinition[];
  }): Promise<SiteSettings> => {
    const res = await request<{ success: boolean; data: SiteSettings }>(
      'PUT',
      '/api/content/site-settings/schema',
      { body: payload },
    );
    return res.data;
  },

  // Galleries
  listGalleries: async (params?: {
    status?: GalleryStatus;
    category?: string;
    tag?: string;
    featured?: boolean;
    year?: number;
    include_items?: boolean;
  }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.category) query.set('category', params.category);
    if (params?.tag) query.set('tag', params.tag);
    if (params?.featured !== undefined) query.set('featured', params.featured ? 'true' : 'false');
    if (params?.year !== undefined) query.set('year', String(params.year));
    if (params?.include_items) query.set('include_items', 'true');
    const qs = query.toString();
    const res = await request<{ success: boolean; data: Gallery[] }>(
      'GET',
      `/api/content/galleries${qs ? `?${qs}` : ''}`,
    );
    return res.data;
  },

  getGallery: async (id: string) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'GET',
      `/api/content/galleries/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createGallery: async (payload: {
    title: string;
    slug?: string;
    description?: string | null;
    cover_image_url?: string | null;
    display_order?: number;
    event_date?: string | null;
    category?: string | null;
    tags?: string[];
    location?: string | null;
    credit?: string | null;
    is_featured?: boolean;
    seo?: GallerySeo;
    metadata?: Record<string, unknown>;
  }) => {
    const res = await request<{ success: boolean; data: Gallery }>('POST', '/api/content/galleries', {
      body: payload,
    });
    return res.data;
  },

  updateGallery: async (
    id: string,
    payload: {
      title?: string;
      slug?: string;
      description?: string | null;
      cover_image_url?: string | null;
      display_order?: number;
      event_date?: string | null;
      category?: string | null;
      tags?: string[];
      location?: string | null;
      credit?: string | null;
      is_featured?: boolean;
      seo?: GallerySeo;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  updateGalleryStatus: async (id: string, status: GalleryStatus) => {
    const res = await request<{ success: boolean; data: Gallery }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(id)}/status`,
      { body: { status } },
    );
    return res.data;
  },

  deleteGallery: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/content/galleries/${encodeURIComponent(id)}`),

  addGalleryItem: async (
    galleryId: string,
    payload: {
      image_url: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      display_order?: number;
      metadata?: GalleryItemMetadata;
    },
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem }>(
      'POST',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items`,
      { body: payload },
    );
    return res.data;
  },

  addGalleryItemsBatch: async (
    galleryId: string,
    items: Array<{
      image_url: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      metadata?: GalleryItemMetadata;
    }>,
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem[] }>(
      'POST',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/batch`,
      { body: { items } },
    );
    return res.data;
  },

  updateGalleryItem: async (
    galleryId: string,
    itemId: string,
    payload: {
      image_url?: string;
      title?: string | null;
      caption?: string | null;
      alt_text?: string | null;
      display_order?: number;
      metadata?: GalleryItemMetadata;
    },
  ) => {
    const res = await request<{ success: boolean; data: GalleryItem }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
      { body: payload },
    );
    return res.data;
  },

  reorderGalleryItems: async (galleryId: string, itemIds: string[]) => {
    const res = await request<{ success: boolean; data: GalleryItem[] }>(
      'PATCH',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/reorder`,
      { body: { item_ids: itemIds } },
    );
    return res.data;
  },

  deleteGalleryItem: (galleryId: string, itemId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/content/galleries/${encodeURIComponent(galleryId)}/items/${encodeURIComponent(itemId)}`,
    ),

  // =========================================================================
  // Billing (Gateways, Plans, Subscriptions, Invoices, Checkouts, Refunds)
  // =========================================================================

  listBillingGateways: async () => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView[] }>(
      'GET',
      '/api/billing/gateways',
    );
    return res.data;
  },

  createBillingGateway: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'POST',
      '/api/billing/gateways',
      { body: payload },
    );
    return res.data;
  },

  updateBillingGateway: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'PATCH',
      `/api/billing/gateways/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteBillingGateway: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/billing/gateways/${encodeURIComponent(id)}`),

  listBillingPlans: async () => {
    const res = await request<{ success: boolean; data: SubscriptionPlan[] }>(
      'GET',
      '/api/billing/plans',
    );
    return res.data;
  },

  createBillingPlan: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: SubscriptionPlan }>(
      'POST',
      '/api/billing/plans',
      { body: payload },
    );
    return res.data;
  },

  updateBillingPlan: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: SubscriptionPlan }>(
      'PATCH',
      `/api/billing/plans/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteBillingPlan: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/billing/plans/${encodeURIComponent(id)}`),

  listBillingSubscriptions: (params?: { status?: string; page?: number; limit?: number }) =>
    request<PaginatedResponse<CustomerSubscription>>('GET', '/api/billing/subscriptions', {
      query: {
        status: params?.status || undefined,
        page: params?.page,
        limit: params?.limit,
      },
    }),

  listExpiringSubscriptions: async (withinDays = 7) => {
    const res = await request<{ success: boolean; data: SubscriptionLifecycleEvent[] }>(
      'GET',
      '/api/billing/subscriptions/expiring-soon',
      { query: { within_days: withinDays }, silent: true },
    );
    return res.data;
  },

  createBillingSubscription: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      '/api/billing/subscriptions',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  pauseBillingSubscription: async (id: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/pause`,
    );
    return res.data;
  },

  resumeBillingSubscription: async (id: string) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/resume`,
    );
    return res.data;
  },

  cancelBillingSubscription: async (
    id: string,
    payload: { cancel_at_period_end?: boolean; reason?: string },
  ) => {
    const res = await request<{ success: boolean; data: CustomerSubscription }>(
      'POST',
      `/api/billing/subscriptions/${encodeURIComponent(id)}/cancel`,
      { body: payload },
    );
    return res.data;
  },

  processDueBillingSubscriptions: async () => {
    const res = await request<{ success: boolean; data: ProcessDueResult }>(
      'POST',
      '/api/billing/subscriptions/process-due',
      { body: {} },
    );
    return res.data;
  },

  listBillingInvoices: (params?: { status?: string; page?: number; limit?: number }) =>
    request<PaginatedResponse<Invoice>>('GET', '/api/billing/invoices', {
      query: {
        status: params?.status || undefined,
        page: params?.page,
        limit: params?.limit,
      },
    }),

  createBillingInvoice: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: Invoice }>('POST', '/api/billing/invoices', {
      body: payload,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
    return res.data;
  },

  voidBillingInvoice: async (id: string) => {
    const res = await request<{ success: boolean; data: Invoice }>(
      'POST',
      `/api/billing/invoices/${encodeURIComponent(id)}/void`,
    );
    return res.data;
  },

  checkoutBillingInvoice: async (
    id: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PaymentTransaction }>(
      'POST',
      `/api/billing/invoices/${encodeURIComponent(id)}/checkout`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  refundBillingPayment: async (
    paymentId: string,
    payload: { amount?: number; reason?: string },
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PaymentRefund }>(
      'POST',
      `/api/billing/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  // =========================================================================
  // Platform Admin: Tenant SaaS Subscriptions & Suspension Billing Webhooks
  // =========================================================================

  getPlatformTenantSubscription: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscription | null }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription`,
    );
    return res.data;
  },

  createPlatformTenantSubscription: async (
    tenantId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantSubscription: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}`,
      { body: payload },
    );
    return res.data;
  },

  listPlatformBillingGateways: async () => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView[] }>(
      'GET',
      '/api/platform/billing-gateways',
    );
    return res.data;
  },

  createPlatformBillingGateway: async (payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'POST',
      '/api/platform/billing-gateways',
      { body: payload },
    );
    return res.data;
  },

  updatePlatformBillingGateway: async (id: string, payload: Record<string, unknown>) => {
    const res = await request<{ success: boolean; data: PaymentGatewayPublicView }>(
      'PATCH',
      `/api/platform/billing-gateways/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformBillingGateway: (id: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/billing-gateways/${encodeURIComponent(id)}`,
    ),

  listPlatformTenantSubscriptionGateways: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformCheckoutGatewayOption[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/gateways`,
    );
    return res.data;
  },

  listPlatformTenantSubscriptionInvoices: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: Invoice[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/invoices`,
    );
    return res.data;
  },

  getPlatformBillingOverview: async () => {
    const res = await request<{ success: boolean; data: PlatformBillingOverview }>(
      'GET',
      '/api/platform/billing/overview',
    );
    return res.data;
  },

  getMyPlan: async () => {
    const res = await request<{ success: boolean; data: MyPlanResponse }>('GET', '/api/my-plan');
    return res.data;
  },

  checkoutMyPlan: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscriptionCheckoutResult }>(
      'POST',
      '/api/my-plan/checkout',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  setupMyPlanRecurring: async (payload: Record<string, unknown>, idempotencyKey?: string) => {
    const res = await request<{ success: boolean; data: PlatformRecurringSetupResult }>(
      'POST',
      '/api/my-plan/recurring',
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  cancelMyPlanRecurring: async () => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'DELETE',
      '/api/my-plan/recurring',
    );
    return res.data;
  },

  checkoutPlatformTenantSubscription: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PlatformSubscriptionCheckoutResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/checkout`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  setupPlatformTenantRecurring: async (
    tenantId: string,
    subId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) => {
    const res = await request<{ success: boolean; data: PlatformRecurringSetupResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/recurring`,
      {
        body: payload,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
    );
    return res.data;
  },

  cancelPlatformTenantRecurring: async (tenantId: string, subId: string) => {
    const res = await request<{ success: boolean; data: PlatformSubscription }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/subscription/${encodeURIComponent(subId)}/recurring`,
    );
    return res.data;
  },

  listPlatformTenantBillingWebhooks: async (tenantId: string) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook[] }>(
      'GET',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
    );
    return res.data;
  },

  createPlatformTenantBillingWebhook: async (
    tenantId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks`,
      { body: payload },
    );
    return res.data;
  },

  updatePlatformTenantBillingWebhook: async (
    tenantId: string,
    webhookId: string,
    payload: Record<string, unknown>,
  ) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhook }>(
      'PATCH',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
      { body: payload },
    );
    return res.data;
  },

  deletePlatformTenantBillingWebhook: (tenantId: string, webhookId: string) =>
    request<{ success: boolean }>(
      'DELETE',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}`,
    ),

  testPlatformTenantBillingWebhook: async (tenantId: string, webhookId: string) => {
    const res = await request<{ success: boolean; data: PlatformBillingWebhookTestResult }>(
      'POST',
      `/api/platform/tenants/${encodeURIComponent(tenantId)}/billing-webhooks/${encodeURIComponent(webhookId)}/test`,
    );
    return res.data;
  },

  notifyExpiringPlatformSubscriptions: async (payload?: {
    days_ahead?: number;
    tenant_id?: string;
  }) => {
    const res = await request<{ success: boolean; data: NotifyExpiringPlatformResult }>(
      'POST',
      '/api/platform/billing/notify-expiring',
      { body: payload ?? {} },
    );
    return res.data;
  },

  // Notifications API — Tenant
  getEmailConfig: async () => {
    const res = await request<{ success: boolean; data: EmailProviderConfig | null }>(
      'GET',
      '/api/notifications/config',
    );
    return res.data;
  },

  upsertEmailConfig: async (payload: UpsertEmailProviderConfigPayload) => {
    const res = await request<{ success: boolean; data: EmailProviderConfig }>(
      'PUT',
      '/api/notifications/config',
      { body: payload },
    );
    return res.data;
  },

  deleteEmailConfig: () => request<void>('DELETE', '/api/notifications/config'),

  sendTestEmail: async (to: string) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/notifications/test',
      { body: { to } },
    );
    return res.data;
  },

  sendEmail: async (payload: SendEmailPayload) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/notifications/send',
      { body: payload },
    );
    return res.data;
  },

  searchEmailDeliveries: (criteria: Criteria) =>
    request<PaginatedResponse<EmailDelivery>>('POST', '/api/notifications/deliveries/search', {
      body: criteria,
    }),

  // Notifications API — Platform (platform:admin only)
  getPlatformEmailConfig: async () => {
    const res = await request<{ success: boolean; data: EmailProviderConfig | null }>(
      'GET',
      '/api/platform/notifications/config',
    );
    return res.data;
  },

  upsertPlatformEmailConfig: async (payload: UpsertEmailProviderConfigPayload) => {
    const res = await request<{ success: boolean; data: EmailProviderConfig }>(
      'PUT',
      '/api/platform/notifications/config',
      { body: payload },
    );
    return res.data;
  },

  deletePlatformEmailConfig: () => request<void>('DELETE', '/api/platform/notifications/config'),

  sendPlatformTestEmail: async (to: string) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/platform/notifications/test',
      { body: { to } },
    );
    return res.data;
  },

  sendPlatformEmail: async (payload: SendEmailPayload) => {
    const res = await request<{ success: boolean; data: EmailDelivery }>(
      'POST',
      '/api/platform/notifications/send',
      { body: payload },
    );
    return res.data;
  },

  searchPlatformEmailDeliveries: (criteria: Criteria) =>
    request<PaginatedResponse<EmailDelivery>>(
      'POST',
      '/api/platform/notifications/deliveries/search',
      { body: criteria },
    ),

  // Offers & Coupons API
  searchOffers: (criteria: Criteria) =>
    request<PaginatedResponse<Offer>>('POST', '/api/offers/search', { body: criteria }),

  getOffer: async (id: string) => {
    const res = await request<{ success: boolean; data: Offer }>(
      'GET',
      `/api/offers/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  createOffer: async (payload: CreateOfferPayload) => {
    const res = await request<{ success: boolean; data: Offer }>('POST', '/api/offers', {
      body: payload,
    });
    return res.data;
  },

  updateOffer: async (id: string, payload: UpdateOfferPayload) => {
    const res = await request<{ success: boolean; data: Offer }>(
      'PATCH',
      `/api/offers/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteOffer: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/offers/${encodeURIComponent(id)}`),

  listOfferRedemptions: (offerId: string, params?: { page?: number; limit?: number }) =>
    request<PaginatedResponse<OfferRedemption>>(
      'GET',
      `/api/offers/${encodeURIComponent(offerId)}/redemptions`,
      { query: params },
    ),

  reverseOfferRedemption: async (redemptionId: string) => {
    const res = await request<{ success: boolean; data: OfferRedemption }>(
      'POST',
      `/api/offers/redemptions/${encodeURIComponent(redemptionId)}/reverse`,
    );
    return res.data;
  },

  evaluateOffers: async (payload: EvaluateOffersPayload) => {
    const res = await request<{ success: boolean; data: OfferEvaluationResult }>(
      'POST',
      '/api/offers/evaluate',
      { body: payload },
    );
    return res.data;
  },

  listOfferWebhooks: async () => {
    const res = await request<{ success: boolean; data: PublishWebhook[] }>(
      'GET',
      '/api/offers/webhooks',
    );
    return res.data;
  },

  createOfferWebhook: async (payload: {
    name: string;
    target_url: string;
    events?: string[];
    is_active?: boolean;
    trigger_mode?: WebhookTriggerMode;
    cooldown_seconds?: number;
  }) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'POST',
      '/api/offers/webhooks',
      { body: payload },
    );
    return res.data;
  },

  updateOfferWebhook: async (
    id: string,
    payload: {
      name?: string;
      target_url?: string;
      events?: string[];
      is_active?: boolean;
      trigger_mode?: WebhookTriggerMode;
      cooldown_seconds?: number;
    },
  ) => {
    const res = await request<{ success: boolean; data: PublishWebhook }>(
      'PATCH',
      `/api/offers/webhooks/${encodeURIComponent(id)}`,
      { body: payload },
    );
    return res.data;
  },

  deleteOfferWebhook: (id: string) =>
    request<{ success: boolean }>('DELETE', `/api/offers/webhooks/${encodeURIComponent(id)}`),

  testOfferWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookTestResult }>(
      'POST',
      `/api/offers/webhooks/${encodeURIComponent(id)}/test`,
    );
    return res.data;
  },

  flushOfferWebhooks: async () => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      '/api/offers/webhooks/flush',
    );
    return res.data;
  },

  flushOfferWebhook: async (id: string) => {
    const res = await request<{ success: boolean; data: WebhookFlushSummary }>(
      'POST',
      `/api/offers/webhooks/${encodeURIComponent(id)}/flush`,
    );
    return res.data;
  },

  // Unified Publish Hooks Hub (BFF Aggregator — zero cross-service Rust coupling)
  getPublishHooksSummary: async () => {
    const res = await request<{ success: boolean; data: PublishHooksSummaryResponse }>(
      'GET',
      '/api/publish-hooks/summary',
    );
    return res.data;
  },

  syncPublishHooks: async (payload: SyncPublishHooksPayload) => {
    const res = await request<{ success: boolean; data: SyncPublishHooksResult }>(
      'POST',
      '/api/publish-hooks/sync',
      { body: payload },
    );
    return res.data;
  },

  flushPublishHooks: async (module?: PublishHookModule) => {
    const res = await request<{ success: boolean; data: FlushPublishHooksResult }>(
      'POST',
      '/api/publish-hooks/flush',
      module ? { body: { module } } : undefined,
    );
    return res.data;
  },
};
