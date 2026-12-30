import 'dotenv/config';
import { z } from 'zod';

export function parseAllowedOrigins(corsOrigin: string): string[] {
  return corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter((o) => Boolean(o) && o !== '*');
}

export function resolveCorsOrigin(origin: string | undefined, allowedOrigins: string[]): string {
  if (!origin) return '';
  if (allowedOrigins.includes(origin)) {
    return origin;
  }
  return '';
}

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(4000),
    BFF_PUBLIC_URL: z.string().url().default('http://localhost:4000'),
    WEB_APP_URL: z.string().url().default('http://localhost:5173'),
    // Trusted public base URL used to construct password reset links (falls back to WEB_APP_URL; never uses request Host/Origin)
    PORTAL_PUBLIC_URL: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().url().optional(),
    ),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),

    // Native Auth BFF Session cookie name
    SESSION_COOKIE_NAME: z.string().min(1).default('ikeda_bff_session'),

    // Optional Platform Admin API Key (used ONLY in internal signed billing webhook sync & CLI seed)
    PLATFORM_ADMIN_API_KEY: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),

    // Optional HMAC-SHA256 secret shared with billing-api (`BILLING_OUTBOUND_WEBHOOK_SECRET`)
    // for authenticating `POST /internal/webhooks/billing`
    BILLING_OUTBOUND_WEBHOOK_SECRET: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(16).optional(),
    ),

    // Optional protected platform home/collector tenant UUID (never auto-suspended by webhook)
    PLATFORM_COLLECTOR_TENANT_ID: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().uuid().optional(),
    ),

    // Upstream Rust services (supports standalone ports OR monolith path prefixes like http://ikeda-monolith:8080/crm)
    IDENTITY_API_URL: z.string().url().default('http://localhost:8082'),
    CRM_API_URL: z.string().url().default('http://localhost:8081'),
    EVENTS_API_URL: z.string().url().default('http://localhost:8080'),
    CATALOG_API_URL: z.string().url().default('http://localhost:8083'),
    BOOKINGS_API_URL: z.string().url().default('http://localhost:8084'),
    TELEMETRY_API_URL: z.string().url().default('http://localhost:8085'),
    CONTENT_API_URL: z.string().url().default('http://localhost:8086'),
    MEDIA_API_URL: z.string().url().default('http://localhost:8087'),
    BILLING_API_URL: z.string().url().default('http://localhost:8088'),
    OFFERS_API_URL: z.string().url().default('http://localhost:8090'),
    INVENTORY_API_URL: z.string().url().default('http://localhost:8091'),

    // Optional notifications-api URL (when unset, falls back to legacy EMAIL_API_URL or safe no-op)
    NOTIFICATIONS_API_URL: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().url().optional(),
    ),

    // Allow http:// image/media URLs in local dev (strictly false in HTTPS production)
    ALLOW_INSECURE_HTTP_URLS: z.preprocess((val) => {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        return ['1', 'true', 'yes'].includes(val.trim().toLowerCase());
      }
      return false;
    }, z.boolean().default(false)),

    // Legacy alias kept for backwards compatibility with NOTIFICATIONS_API_URL
    EMAIL_API_URL: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().url().optional(),
    ),

    // Site Provisioning Orchestrator (optional; missing Cloudflare creds yield controlled 503)
    KROPY_CATALOG_SOURCE: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    KROPY_TENANTS_GITHUB_TOKEN: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_API_TOKEN: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_ACCOUNT_ID: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_ZONE_ID: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_REPO_CONNECTION_UUID: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_BUILD_TOKEN_UUID: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(1).optional(),
    ),
    CLOUDFLARE_DEFAULT_DOMAIN_BASE: z.string().trim().min(3).default('ikedadev.com'),
    CLOUDFLARE_DOMAIN_SUFFIX: z
      .preprocess(
        (val) => (typeof val === 'string' ? val.trim().toLowerCase() : ''),
        z
          .string()
          .max(20)
          .regex(
            /^$|^-[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?$/,
            'CLOUDFLARE_DOMAIN_SUFFIX must be empty or a hyphen-prefixed DNS suffix like "-qa"',
          ),
      )
      .default(''),
    CLOUDFLARE_GIT_BRANCH: z.string().trim().min(1).default('main'),
    IKEDA_PUBLIC_API_URL: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().url().optional(),
    ),
  })
  .superRefine((data, ctx) => {
    const rawOrigins = data.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    if (rawOrigins.includes('*')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGIN'],
        message: "Wildcard '*' is not allowed in CORS_ORIGIN when credentials are enabled",
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid BFF environment variables:');
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = parsed.data;
export type AppConfig = typeof config;

export interface PortalBillingReturnUrls {
  success_url: string;
  failure_url: string;
  pending_url: string;
  back_url: string;
}

/**
 * Resolves canonical, server-trusted return URLs for online payment gateways
 * (Mercado Pago, Stripe, Transbank, Khipu, PayPal, etc.) without trusting request headers.
 */
export function resolvePortalBillingReturnUrls(): PortalBillingReturnUrls {
  const base = (config.PORTAL_PUBLIC_URL ?? config.WEB_APP_URL).replace(/\/+$/, '');
  return {
    success_url: `${base}/?billing=success`,
    failure_url: `${base}/?billing=failure`,
    pending_url: `${base}/?billing=pending`,
    back_url: `${base}/?billing=recurring_return`,
  };
}
