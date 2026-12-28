# `@ikedadev/sdk`

Official zero-dependency TypeScript SDK for **IkedaDev Platform** (`ikeda-monolith` and standalone microservices).
Built strictly on Web Standards (`fetch`, `Headers`, `URL`, `URLSearchParams`, `AbortSignal.timeout`, `crypto.subtle`) for **Node 20+**, **Astro (SSR/SSG)**, **Cloudflare Workers/Pages**, and **Hono BFFs**.

---

## Installation (GitHub Packages)

Add a `.npmrc` to your project pointing `@ikedadev` to GitHub Packages:

```ini
@ikedadev:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

Then install:

```bash
pnpm add @ikedadev/sdk
```

---

## Quickstart (`ikeda-monolith` — Default Mode)

```ts
import { createIkedaClient, criteria } from '@ikedadev/sdk';

// Server-side only when using `apiKey` (throws IkedaSecurityError in browser bundles)
export const ikeda = createIkedaClient({
  routing: {
    mode: 'monolith',
    baseUrl: process.env.IKEDA_API_URL!, // e.g. https://api.example.com
  },
  auth: {
    type: 'apiKey',
    apiKey: process.env.IKEDA_API_KEY!,
  },
  timeoutMs: 10_000,
});

// Content (Site Sections + Site Settings [Diseño & SEO Global] + Blog)
const sections = await ikeda.content.listSections({ status: 'PUBLISHED' });
// `settings_schema` supports: color | select | boolean | text | textarea | number | image | url
// Optional UX metadata per field: `placeholder`, `help_text`, `max_length`, `media_context` ('branding' | 'content' | 'general')
const siteSettings = await ikeda.content.getSiteSettings();
const articles = await ikeda.content.listArticles({ page: 1, limit: 10 });

// Catalog (Services, Products, Bundles)
const services = await ikeda.catalog.searchItems(
  criteria()
    .eq('is_active', true)
    .eq('item_type', 'SERVICE')
    .orderBy('created_at', 'desc')
    .paginate(1, 20),
);

// Structured Multi-Axis Variants (e.g. Color x Size) + variant_attributes.<key> filter
const shirts = await ikeda.catalog.searchItems(
  criteria()
    .eq('item_type', 'PRODUCT')
    .eq('variant_attributes.color', 'Negro')
    .in('variant_attributes.talla', ['S', 'M', 'L']),
);
// Each CatalogItem includes `option_schema: CatalogOptionAxis[]` and
// `variants: CatalogVariant[]` (ordered by `display_order ASC, created_at ASC`,
// with `attributes`, `image_url`, `price_override`, `duration_override`, `sku`).

// Identity (Tenant Branding)
const branding = await ikeda.identity.getTenantBranding(process.env.IKEDA_TENANT_ID!);

// Events (Opt-in Public Calendar Availability — zero PII, no auth required)
const publicClient = createIkedaClient({
  routing: { mode: 'monolith', baseUrl: 'https://api.example.com' },
  auth: { type: 'none' },
});
const schedule = await publicClient.events.getPublicCalendarSchedule(
  'e980cd04-26d5-4e45-9ded-711eb7e5e7fe',
  { from: '2026-12-07', to: '2026-12-13', slotDurationMinutes: 30 },
);
```

### Microservices Mode & Cloud Run IAM

```ts
const ikeda = createIkedaClient({
  routing: {
    mode: 'microservices',
    urls: {
      content: 'https://content-api-prod.run.app',
      catalog: 'https://catalog-api-prod.run.app',
      identity: 'https://identity-api-prod.run.app',
    },
  },
  auth: {
    type: 'bearer',
    token: async () => getSessionJwt(),
  },
  // Attaches X-Serverless-Authorization without overwriting Authorization
  getServerlessAuthToken: async (audienceUrl) => fetchGcpIdToken(audienceUrl),
});
```

---

## Astro SSR/SSG Integration (`@ikedadev/sdk/astro`)

### Multi-Tenant LRU `ETag` / `304` Cache

`LruEtagCache` bounds memory (`maxEntries`, default `200`), isolates every entry by a non-reversible **SHA-256 `tenantScope`** derived from the resolved credential on each request, respects `Cache-Control: no-store`, and caches `private` server-side entries safely per tenant.

```ts
import { LruEtagCache, resolvePreview } from '@ikedadev/sdk/astro';

const cache = new LruEtagCache({ maxEntries: 200, defaultTtlMs: 30_000 });

// In an Astro SSR page:
const { data: hero } = await cache.getSectionByKey(ikeda, 'hero-home');
const { data: article } = await cache.getArticleBySlug(ikeda, Astro.params.slug!);
const { data: galleries, moduleDisabled } = await cache.getGalleries(ikeda, {
  includeItems: true,
  category: 'Actos Escolares',
  featured: true,
  year: 2026,
});
const { data: gallery } = await cache.getGalleryBySlug(ikeda, 'eventos-2026');
const { data: activeOffers } = await cache.getActiveOffers(ikeda, {
  onModuleDisabled: 'return-empty',
});

// Draft preview route (/preview?token=...): always bypasses cache + sets Cache-Control: no-store
const { article: draft, headers } = await resolvePreview(ikeda, Astro.request);
for (const [k, v] of Object.entries(headers)) {
  Astro.response.headers.set(k, v);
}
```

### Offers & Coupons (`client.offers` + `@ikedadev/sdk/astro`)

```ts
import { formatOfferDiscountLabel, isOfferScheduleActiveAt } from '@ikedadev/sdk/astro';

// 1. Public automatic promotions for Astro SSG/SSR (ETag/304 + graceful MODULE_DISABLED)
const active = await ikeda.offers.getActiveOffers({ onModuleDisabled: 'return-empty' });
if (!active.notModified) {
  for (const offer of active.data) {
    const liveNow = isOfferScheduleActiveAt(offer.conditions.schedule);
    const label = formatOfferDiscountLabel(offer, 'es-CL');
    console.log(offer.name, label, { liveNow });
  }
}

// 2. Pure cart evaluation (BFF / server-side checkout)
const quote = await ikeda.offers.evaluate({
  lines: [{ item_id: '...', unit_price: 25000, quantity: 1, currency: 'CLP' }],
  coupon_code: 'BIENVENIDA15',
  schedule_at: '2026-12-22T14:00:00Z',
});

// 3. Transactional redemption with mandatory Idempotency-Key & reversal
const redeemed = await ikeda.offers.redeem(
  {
    lines: [{ item_id: '...', unit_price: 25000, quantity: 1, currency: 'CLP' }],
    coupon_code: 'BIENVENIDA15',
    reference_type: 'ORDER',
    reference_id: '...',
  },
  { idempotencyKey: 'order-2026-0001' },
);
// Release quota on cancellation without deleting history:
// await ikeda.offers.reverseRedemption(redeemed.redemptions[0].id);
```

### Inventory & Live Storefront Availability (`client.inventory`)

```ts
// 1. Live stock availability lookup in batch (up to 200 items, graceful MODULE_DISABLED fallback)
const availability = await ikeda.inventory.getStockBatch(
  {
    items: [
      { catalog_item_id: '...', variant_id: null },
      { catalog_item_id: '...', variant_id: '...' },
    ],
  },
  { onModuleDisabled: 'return-empty' },
);

// 2. Reserve stock during checkout (mandatory Idempotency-Key) & commit/release
const hold = await ikeda.inventory.createReservation(
  {
    warehouse_id: '...',
    catalog_item_id: '...',
    quantity: 1,
    ttl_seconds: 900,
    reference_type: 'ORDER',
    reference_id: '...',
  },
  { idempotencyKey: 'checkout-order-2026-0001' },
);
await ikeda.inventory.commitReservation(hold.id);
// Or release on checkout cancellation:
// await ikeda.inventory.releaseReservation(hold.id, { reason: 'Payment expired' });
```

### Astro Content Loaders (Optional)

```ts
import { defineCollection } from 'astro:content';
import {
  sectionsLoader,
  articlesLoader,
  galleriesLoader,
  catalogLoader,
} from '@ikedadev/sdk/astro';

export const collections = {
  sections: defineCollection({ loader: sectionsLoader({ client: ikeda }) }),
  articles: defineCollection({ loader: articlesLoader({ client: ikeda }) }),
  galleries: defineCollection({ loader: galleriesLoader({ client: ikeda }) }),
  catalog: defineCollection({ loader: catalogLoader({ client: ikeda }) }),
};
```

### Site Suspension Guard for Astro SSG (Deploy Hook Integration)

Register your Cloudflare Pages Deploy Hook in `identity-api` `tenant_webhooks` (`tenant.status.updated`, `DEBOUNCED >= 70s`). During static builds, `getAstroSiteStatus` performs a single memoized call to `GET /v1/tenants/me/status` per build (with automatic fallback to legacy `GET /v1/tenants/{id}` / domain probe on `404`/`405` and `reason: 'UNKNOWN'` on `401`), exposes `reason` (`BILLING`, `ADMIN`, `MAINTENANCE`, `ABUSE`, custom codes, or `UNKNOWN`) and `reasons`, and distinguishes suspension from transient network/`5xx` errors (`ERROR`, never treated as suspended):

```astro
---
// src/layouts/Layout.astro
import { getAstroSiteStatus } from '@ikedadev/sdk/astro';
import { ikeda } from '../lib/ikeda';

const siteStatus = await getAstroSiteStatus(ikeda);
---
{siteStatus.suspended ? (
  <main>
    {siteStatus.reason === 'MAINTENANCE' ? (
      <h1>Sitio en mantenimiento programado</h1>
    ) : (
      <h1>Sitio temporalmente no disponible</h1>
    )}
  </main>
) : (
  <slot />
)}
```

```ts
// src/pages/blog/[slug].astro — skip generating dynamic pages when suspended
import { getAstroSiteStatus } from '@ikedadev/sdk/astro';
import { ikeda } from '../../lib/ikeda';

export async function getStaticPaths() {
  const siteStatus = await getAstroSiteStatus(ikeda, {
    tenantId: import.meta.env.IKEDA_TENANT_ID,
  });
  if (siteStatus.suspended) return [];

  const { data: articles } = await ikeda.content.listArticles({ limit: 100 });
  return articles.map((article) => ({ params: { slug: article.slug }, props: { article } }));
}
```

```astro
---
// src/pages/404.astro — show suspension notice instead of generic 404 when suspended
import { getAstroSiteStatus } from '@ikedadev/sdk/astro';
import { ikeda } from '../lib/ikeda';

const siteStatus = await getAstroSiteStatus(ikeda, {
  tenantId: import.meta.env.IKEDA_TENANT_ID,
});
---
{siteStatus.suspended ? (
  <main><h1>Sitio temporalmente suspendido</h1></main>
) : (
  <main><h1>Página no encontrada</h1></main>
)}
```

### Notifications (`client.notifications` + `SYSTEM_EMAIL_TEMPLATE_KEYS`)

`ikeda.notifications.sendEmail` supports both **template mode** (resolved server-side as `Tenant Override -> Platform Default`) and **direct mode** (`subject` + `html`/`text`), with automatic `Idempotency-Key` header propagation from either `options.idempotencyKey` or `payload.idempotency_key`:

```ts
import { SYSTEM_EMAIL_TEMPLATE_KEYS } from '@ikedadev/sdk';

// 1. Reserved system template (typed placeholder variables + Tenant Override -> Platform Default)
await ikeda.notifications.sendEmail(
  {
    to: ['cliente@example.com'],
    template_key: SYSTEM_EMAIL_TEMPLATE_KEYS.AUTH_CUSTOMER_LOGIN_OTP,
    variables: {
      otp_code: '482913',
      customer_name: 'Camila Rojas',
      tenant_name: 'Estudio Kropy',
      expires_in_minutes: 10,
    },
    idempotency_key: 'otp-2026-0001',
  },
);

// 2. Custom tenant template key
await ikeda.notifications.sendEmail(
  {
    to: ['cliente@example.com'],
    template_key: 'booking.reminder',
    variables: { booking_code: 'BK-2026-0042' },
  },
  { idempotencyKey: 'reminder-BK-2026-0042' },
);

// 3. Direct / freeform email (backwards compatible)
await ikeda.notifications.sendEmail({
  to: ['cliente@example.com'],
  subject: 'Confirmación de cita',
  html: '<p>Tu reserva fue confirmada.</p>',
  text: 'Tu reserva fue confirmada.',
});
```

Available reserved keys in `SYSTEM_EMAIL_TEMPLATE_KEYS`:
`auth.customer.welcome`, `auth.customer.verify_email`, `auth.customer.login_otp`, `auth.customer.reset_password`, `billing.receipt`.

---

## Error Taxonomy

All SDK errors extend `IkedaError` and **never** serialize `X-Api-Key`, `Authorization`, `Cookie`, or `X-Serverless-Authorization`.

| Error Class | When It Is Thrown | Key Properties |
| :--- | :--- | :--- |
| `IkedaSecurityError` | Using `apiKey` in a browser (`window`/`document`), mixing `apiKey` + `bearer`, or injecting auth headers in `defaultHeaders`. | `code` (`API_KEY_IN_BROWSER`, `CONFLICTING_AUTH`, `FORBIDDEN_HEADER`) |
| `IkedaValidationError` | Invalid UUID, empty slug/key, Criteria limits exceeded, batch > 100 IDs, or missing `tenantScope` in cache. | `code`, `field?` |
| `IkedaApiError` | Non-2xx HTTP response from an IkedaDev API (`400`, `401`, `403`, `404`, `409`, `422`, `429`, `5xx`). | `status`, `code`, `message`, `requestId?`, `details?`, `retryAfterSecs?` |
| `IkedaTimeoutError` | Request exceeded `timeoutMs` (default `10_000`). | `timeoutMs`, `requestId?` |
| `IkedaNetworkError` | Transport failure or caller `AbortSignal` abort. | `requestId?`, `cause?` |
