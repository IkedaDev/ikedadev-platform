import {
  CriteriaBuilder,
  createIkedaClient,
  type Article,
  type Booking,
  type CatalogCategory,
  type CatalogItem,
  type Gallery,
  type IkedaClient,
  type PublicCalendarSchedule,
  type SiteSection,
  type SiteStatusResult,
} from '@ikedadev/sdk';
import { getAstroSiteStatus, LruEtagCache } from '@ikedadev/sdk/astro';
import {
  buildFallbackSchedule,
  FALLBACK_ARTICLES,
  FALLBACK_CATALOG_CATEGORIES,
  FALLBACK_CATALOG_ITEMS,
  FALLBACK_GALLERIES,
  FALLBACK_SECTIONS,
} from './fallback';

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
  idempotencyKey: string;
}): Promise<{ bookingCode: string; simulated: boolean }> {
  const client = getIkedaClient();
  if (!client) {
    return {
      bookingCode: `DEMO-${input.startsAtIso.slice(0, 10).replaceAll('-', '')}-LOCAL`,
      simulated: true,
    };
  }

  const service = await client.catalog.getItemById(input.serviceId);
  if (!service || service.item_type !== 'SERVICE') {
    throw new Error('Servicio seleccionado inválido o inactivo.');
  }

  // 1. Find or create CRM client by email
  const found = await client.crm.searchClients(
    CriteriaBuilder.create().eq('email', input.email).limit(1),
  );
  let crmClient = found.data[0];
  if (!crmClient) {
    crmClient = await client.crm.createClient({
      full_name: input.fullName,
      email: input.email,
      phone: input.phone,
      notes: 'Registrado desde reserva web Kōan Studio',
    });
  }

  // 2. Create calendar event block (if calendar configured)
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

  // 3. Create immutable booking in bookings-api
  const booking: Booking = await client.bookings.createBooking(
    {
      client_id: crmClient.id,
      calendar_id: calendarId ?? null,
      event_id: eventId ?? null,
      starts_at: input.startsAtIso,
      ends_at: input.endsAtIso,
      timezone: 'America/Santiago',
      currency: service.currency,
      notes: input.notes ?? null,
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

  return { bookingCode: booking.booking_code, simulated: false };
}
