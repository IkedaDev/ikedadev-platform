import {
  CriteriaBuilder,
  createIkedaClient,
  IkedaApiError,
  isModuleDisabledError,
  type Article,
  type Booking,
  type CatalogCategory,
  type CatalogItem,
  type CustomerAuthPublicConfig,
  type Gallery,
  type IkedaClient,
  type Invoice,
  type OfferEvaluationResult,
  type PaymentTransaction,
  type PublicActiveOffer,
  type PublicCalendarSchedule,
  type SiteSection,
  type SiteSettings,
  type SiteStatusResult,
  type Subscription,
  type SubscriptionPlan,
} from '@ikedadev/sdk';
import { getAstroSiteStatus, LruEtagCache } from '@ikedadev/sdk/astro';
import {
  buildFallbackSchedule,
  FALLBACK_ACTIVE_OFFERS,
  FALLBACK_ARTICLES,
  FALLBACK_CATALOG_CATEGORIES,
  FALLBACK_CATALOG_ITEMS,
  FALLBACK_CUSTOMER_AUTH_CONFIG,
  FALLBACK_GALLERIES,
  FALLBACK_SECTIONS,
  FALLBACK_SITE_SETTINGS,
} from './fallback';
import { resolveSiteSettings, type ResolvedSiteSettings } from './site-settings';

const etagCache = new LruEtagCache({ maxEntries: 200, defaultTtlMs: 30_000 });
let warnedFallback = false;

function readEnv(key: string): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const nodeEnv = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return (metaEnv?.[key] ?? nodeEnv?.[key] ?? '').trim();
}

export function isAllowHttpUrls(): boolean {
  const val = readEnv('ALLOW_INSECURE_HTTP_URLS').toLowerCase();
  return val === 'true' || val === '1' || readEnv('NODE_ENV') !== 'production';
}

export function hasLiveCredentials(): boolean {
  return readEnv('IKEDA_API_KEY').length > 0 && readEnv('IKEDA_API_URL').length > 0;
}

export function getConfiguredCalendarId(): string {
  return readEnv('IKEDA_CALENDAR_ID');
}

export function getTenantSlug(): string {
  return readEnv('IKEDA_TENANT_SLUG') || 'demo-showcase';
}

let cachedClient: IkedaClient | null = null;

/**
 * Returns the singleton server/build-time `IkedaClient`, or `null` when
 * running locally without `IKEDA_API_KEY` (triggers typed fallback mode).
 */
export function getIkedaClient(): IkedaClient | null {
  const apiUrl = readEnv('IKEDA_API_URL');
  const apiKey = readEnv('IKEDA_API_KEY');

  if (!apiKey || !apiUrl) {
    if (!warnedFallback) {
      warnedFallback = true;
      console.warn(
        '[demo-site] IKEDA_API_KEY o IKEDA_API_URL no definidas; usando datos de demostración locales (fallback tipado).',
      );
    }
    return null;
  }

  if (!cachedClient) {
    cachedClient = createIkedaClient({
      routing: {
        mode: 'monolith',
        baseUrl: apiUrl,
      },
      auth: {
        type: 'apiKey',
        apiKey,
      },
    });
  }

  return cachedClient;
}

export async function getSiteAvailabilityStatus(): Promise<SiteStatusResult> {
  const client = getIkedaClient();
  if (!client) {
    return {
      suspended: false,
      status: 'ACTIVE',
      httpStatus: 200,
      reasons: [],
    };
  }
  const tenantId = readEnv('IKEDA_TENANT_ID') || undefined;
  return getAstroSiteStatus(client, { tenantId });
}

export async function getResolvedSiteSettings(): Promise<ResolvedSiteSettings> {
  const client = getIkedaClient();
  const allowHttp = isAllowHttpUrls();
  if (!client) {
    return resolveSiteSettings(FALLBACK_SITE_SETTINGS, allowHttp);
  }
  try {
    const res = await client.content.getSiteSettings();
    const raw: SiteSettings | null = res.notModified ? null : (res.data ?? null);
    return resolveSiteSettings(raw, allowHttp);
  } catch {
    return resolveSiteSettings(FALLBACK_SITE_SETTINGS, allowHttp);
  }
}

export async function getPublishedSections(): Promise<Record<string, SiteSection>> {
  const client = getIkedaClient();
  let sections: SiteSection[];

  if (!client) {
    sections = FALLBACK_SECTIONS;
  } else {
    const res = await etagCache.getSections(client, { status: 'PUBLISHED' });
    sections = res.data;
  }

  const map: Record<string, SiteSection> = {};
  for (const sec of sections) {
    map[sec.section_key] = sec;
  }
  return map;
}

export async function getCatalogCategories(): Promise<CatalogCategory[]> {
  const client = getIkedaClient();
  if (!client) return FALLBACK_CATALOG_CATEGORIES;
  return client.catalog.listCategories();
}

export async function getCatalogItems(): Promise<CatalogItem[]> {
  const client = getIkedaClient();
  if (!client) return FALLBACK_CATALOG_ITEMS;
  const res = await client.catalog.searchItems(
    CriteriaBuilder.create().eq('is_active', true).limit(100),
  );
  return res.data;
}

export async function getCatalogItemById(id: string): Promise<CatalogItem | null> {
  const client = getIkedaClient();
  if (!client) {
    return FALLBACK_CATALOG_ITEMS.find((it) => it.id === id) ?? null;
  }
  return client.catalog.getItemById(id);
}

export async function getBlogPosts(): Promise<Article[]> {
  const client = getIkedaClient();
  if (!client) return FALLBACK_ARTICLES;
  const res = await client.content.listArticles({ status: 'PUBLISHED', limit: 50 });
  return res.data;
}

export async function getBlogPostBySlug(slug: string): Promise<Article | null> {
  const client = getIkedaClient();
  if (!client) {
    return FALLBACK_ARTICLES.find((a) => a.slug === slug) ?? null;
  }
  const res = await etagCache.getArticleBySlug(client, slug);
  return res.data;
}

export async function getPublishedGalleries(): Promise<{
  galleries: Gallery[];
  moduleDisabled: boolean;
}> {
  const client = getIkedaClient();
  if (!client) {
    return { galleries: FALLBACK_GALLERIES, moduleDisabled: false };
  }
  const res = await etagCache.getGalleries(client, { status: 'PUBLISHED', includeItems: true });
  return {
    galleries: res.data,
    moduleDisabled: res.moduleDisabled === true,
  };
}

export async function getPublishedGalleryBySlug(slug: string): Promise<{
  gallery: Gallery | null;
  moduleDisabled: boolean;
}> {
  const client = getIkedaClient();
  if (!client) {
    return {
      gallery: FALLBACK_GALLERIES.find((g) => g.slug === slug) ?? null,
      moduleDisabled: false,
    };
  }
  const res = await etagCache.getGalleryBySlug(client, slug);
  return {
    gallery: res.data,
    moduleDisabled: res.moduleDisabled === true,
  };
}

export async function getActiveOffers(): Promise<{
  offers: PublicActiveOffer[];
  moduleDisabled: boolean;
}> {
  const client = getIkedaClient();
  if (!client) {
    return { offers: FALLBACK_ACTIVE_OFFERS, moduleDisabled: false };
  }
  try {
    const res = await client.offers.getActiveOffers({ onModuleDisabled: 'return-empty' });
    return {
      offers: res.notModified ? [] : (res.data ?? []),
      moduleDisabled: res.moduleDisabled === true,
    };
  } catch {
    return { offers: [], moduleDisabled: false };
  }
}

export async function evaluateServiceQuote(input: {
  serviceId: string;
  couponCode?: string | null;
  clientId?: string | null;
  scheduleAtIso?: string | null;
}): Promise<OfferEvaluationResult | null> {
  const client = getIkedaClient();
  const service = await getCatalogItemById(input.serviceId);
  if (!service) return null;

  if (!client) {
    const normalizedCoupon = input.couponCode?.trim().toUpperCase() || '';
    const isDemoCoupon = normalizedCoupon === 'BIENVENIDA10';
    const discountAmount = isDemoCoupon ? Math.round(service.base_price * 0.1) : 0;
    return {
      currency: service.currency,
      subtotal: service.base_price,
      discount_total: discountAmount,
      final_total: Math.max(0, service.base_price - discountAmount),
      applied_offers: isDemoCoupon
        ? [
            {
              offer_id: '60000000-0000-4000-8000-000000000002',
              offer_type: 'COUPON',
              code: 'BIENVENIDA10',
              name: 'Bienvenida Kōan 10% OFF',
              discount_type: 'PERCENTAGE_BPS',
              discount_value: 1000,
              priority: 10,
              discount_amount: discountAmount,
              is_stackable: true,
            },
          ]
        : [],
      lines: [
        {
          line_index: 0,
          item_id: service.id,
          variant_id: null,
          category_id: service.category_id,
          unit_price: service.base_price,
          quantity: 1,
          line_subtotal: service.base_price,
          discount_amount: discountAmount,
          final_line_total: Math.max(0, service.base_price - discountAmount),
          applied_offer_id: isDemoCoupon ? '60000000-0000-4000-8000-000000000002' : null,
          applied_offers: [],
        },
      ],
      coupon_status: normalizedCoupon ? (isDemoCoupon ? 'APPLIED' : 'NOT_FOUND') : null,
      evaluated_at: new Date().toISOString(),
      schedule_at: input.scheduleAtIso ?? new Date().toISOString(),
    };
  }

  return client.offers.evaluate({
    lines: [
      {
        item_id: service.id,
        category_id: service.category_id ?? undefined,
        unit_price: service.base_price,
        quantity: 1,
        currency: service.currency,
      },
    ],
    coupon_code: input.couponCode?.trim() || undefined,
    client_id: input.clientId ?? undefined,
    schedule_at: input.scheduleAtIso ?? undefined,
  });
}

export async function getCustomerAuthPublicConfig(): Promise<{
  enabled: boolean;
  config: CustomerAuthPublicConfig | null;
}> {
  const client = getIkedaClient();
  if (!client) {
    return { enabled: true, config: FALLBACK_CUSTOMER_AUTH_CONFIG };
  }
  try {
    const config = await client.customerAuth.getPublicConfig(getTenantSlug());
    return { enabled: true, config };
  } catch (err) {
    if (isModuleDisabledError(err)) {
      return { enabled: false, config: null };
    }
    if (err instanceof IkedaApiError && (err.status === 403 || err.status === 404)) {
      return { enabled: false, config: null };
    }
    return { enabled: false, config: null };
  }
}

export async function listCustomerBookings(crmClientId: string): Promise<Booking[]> {
  const client = getIkedaClient();
  if (!client) return [];
  try {
    const res = await client.bookings.searchBookings(
      CriteriaBuilder.create()
        .eq('client_id', crmClientId)
        .orderBy('starts_at', 'desc')
        .limit(50),
    );
    return res.data;
  } catch {
    return [];
  }
}

export async function listCustomerSubscriptions(
  crmClientId: string,
): Promise<{ subscriptions: Subscription[]; plansById: Record<string, SubscriptionPlan> }> {
  const client = getIkedaClient();
  if (!client) return { subscriptions: [], plansById: {} };
  try {
    const [subsRes, plans] = await Promise.all([
      client.billing.searchSubscriptions(
        CriteriaBuilder.create()
          .eq('client_id', crmClientId)
          .orderBy('created_at', 'desc')
          .limit(20),
      ),
      client.billing.listPlans().catch(() => [] as SubscriptionPlan[]),
    ]);
    const plansById: Record<string, SubscriptionPlan> = {};
    for (const plan of plans) {
      plansById[plan.id] = plan;
    }
    return { subscriptions: subsRes.data, plansById };
  } catch {
    return { subscriptions: [], plansById: {} };
  }
}

export interface CustomerInvoiceWithPayments {
  invoice: Invoice;
  payments: PaymentTransaction[];
}

export async function listCustomerInvoicesWithPayments(
  crmClientId: string,
): Promise<CustomerInvoiceWithPayments[]> {
  const client = getIkedaClient();
  if (!client) return [];
  try {
    const res = await client.billing.searchInvoices(
      CriteriaBuilder.create()
        .eq('client_id', crmClientId)
        .orderBy('created_at', 'desc')
        .limit(50),
    );
    const items = await Promise.all(
      res.data.map(async (invoice) => {
        const payments = await client.billing
          .listInvoicePayments(invoice.id)
          .catch(() => [] as PaymentTransaction[]);
        return { invoice, payments };
      }),
    );
    return items;
  } catch {
    return [];
  }
}

/**
 * Strictly enforces Anti-IDOR ownership (`invoice.client_id === crmClientId`)
 * before returning an invoice and its payment history.
 */
export async function getOwnedCustomerInvoiceWithPayments(
  crmClientId: string,
  invoiceId: string,
): Promise<CustomerInvoiceWithPayments | null> {
  const client = getIkedaClient();
  if (!client) return null;
  try {
    const invoice = await client.billing.getInvoice(invoiceId);
    if (!invoice.client_id || invoice.client_id !== crmClientId) {
      return null;
    }
    const payments = await client.billing
      .listInvoicePayments(invoice.id)
      .catch(() => [] as PaymentTransaction[]);
    return { invoice, payments };
  } catch {
    return null;
  }
}

export async function getPublicSchedule(
  from: string,
  to: string,
  slotDurationMinutes: number,
): Promise<PublicCalendarSchedule> {
  const client = getIkedaClient();
  const calendarId = getConfiguredCalendarId();
  if (!client || !calendarId) {
    return buildFallbackSchedule(from);
  }
  return client.events.getPublicCalendarSchedule(calendarId, {
    from,
    to,
    slotDurationMinutes,
  });
}

export async function createServerBooking(input: {
  serviceId: string;
  startsAtIso: string;
  endsAtIso: string;
  fullName: string;
  email: string;
  phone: string;
  notes?: string;
  couponCode?: string;
  verifiedCrmClientId?: string | null;
  idempotencyKey: string;
}): Promise<{ bookingCode: string; simulated: boolean; discountApplied: number }> {
  const client = getIkedaClient();
  if (!client) {
    return {
      bookingCode: `DEMO-${input.startsAtIso.slice(0, 10).replaceAll('-', '')}-LOCAL`,
      simulated: true,
      discountApplied: 0,
    };
  }

  const service = await client.catalog.getItemById(input.serviceId);
  if (!service || service.item_type !== 'SERVICE') {
    throw new Error('Servicio seleccionado inválido o inactivo.');
  }

  // 1. Prefer verified authenticated crm_client_id; otherwise find or create CRM client by email
  let crmClientId = input.verifiedCrmClientId || null;
  if (!crmClientId) {
    const found = await client.crm.searchClients(
      CriteriaBuilder.create().eq('email', input.email.trim().toLowerCase()).limit(1),
    );
    let crmClient = found.data[0];
    if (!crmClient) {
      crmClient = await client.crm.createClient({
        full_name: input.fullName,
        email: input.email.trim().toLowerCase(),
        phone: input.phone,
        notes: 'Registrado desde reserva web Kōan Studio',
      });
    }
    crmClientId = crmClient.id;
  }

  // 2. Evaluate optional coupon / public promotions via offers-api
  let discountAmount = 0;
  let appliedOfferId: string | null = null;
  try {
    const quote = await client.offers.evaluate({
      lines: [
        {
          item_id: service.id,
          category_id: service.category_id ?? undefined,
          unit_price: service.base_price,
          quantity: 1,
          currency: service.currency,
        },
      ],
      coupon_code: input.couponCode?.trim() || undefined,
      client_id: crmClientId,
      schedule_at: input.startsAtIso,
    });
    discountAmount = quote.discount_total;
    appliedOfferId = quote.lines[0]?.applied_offer_id ?? null;
  } catch {
    // Graceful degradation if offers module is disabled
  }

  // 3. Create calendar event block (if calendar configured)
  const calendarId = getConfiguredCalendarId() || undefined;
  let eventId: string | undefined;
  if (calendarId) {
    const event = await client.events.createEvent(
      {
        calendar_id: calendarId,
        title: `${service.name} — ${input.fullName}`,
        starts_at: input.startsAtIso,
        ends_at: input.endsAtIso,
        timezone: 'America/Santiago',
        status: 'CONFIRMED',
      },
      { idempotencyKey: `evt-${input.idempotencyKey}` },
    );
    eventId = event.id;
  }

  // 4. Create immutable booking in bookings-api
  const booking: Booking = await client.bookings.createBooking(
    {
      client_id: crmClientId,
      calendar_id: calendarId ?? null,
      event_id: eventId ?? null,
      starts_at: input.startsAtIso,
      ends_at: input.endsAtIso,
      timezone: 'America/Santiago',
      currency: service.currency,
      notes: input.notes ?? null,
      metadata: {
        ...(input.couponCode?.trim() ? { coupon_code: input.couponCode.trim().toUpperCase() } : {}),
        ...(appliedOfferId ? { applied_offer_id: appliedOfferId } : {}),
        ...(discountAmount > 0 ? { quoted_discount_amount: discountAmount } : {}),
      },
      items: [
        {
          catalog_item_id: service.id,
          name_snapshot: service.name,
          unit_price_snapshot: service.base_price,
          duration_minutes_snapshot: service.duration_minutes,
          buffer_minutes_snapshot: service.buffer_minutes,
          quantity: 1,
        },
      ],
    },
    { idempotencyKey: `bk-${input.idempotencyKey}` },
  );

  return { bookingCode: booking.booking_code, simulated: false, discountApplied: discountAmount };
}
