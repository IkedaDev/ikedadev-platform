import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { SessionRefreshTransientError } from './auth/sessionStore.js';
import { requireFeature } from './auth/permissions.js';
import { billingClient } from './clients/billingClient.js';
import { bookingsClient } from './clients/bookingsClient.js';
import { catalogClient } from './clients/catalogClient.js';
import { contentClient } from './clients/contentClient.js';
import { crmClient } from './clients/crmClient.js';
import { eventsClient } from './clients/eventsClient.js';
import { UpstreamApiError } from './clients/http.js';
import { identityClient } from './clients/identityClient.js';
import { inventoryClient } from './clients/inventoryClient.js';
import { mediaClient } from './clients/mediaClient.js';
import { notificationsClient } from './clients/notificationsClient.js';
import { offersClient } from './clients/offersClient.js';
import { telemetryClient } from './clients/telemetryClient.js';
import { config, parseAllowedOrigins, resolveCorsOrigin } from './config.js';
import { enforceReadOnlyViewAs, requireAuth } from './middleware/auth.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { authRoutes } from './routes/auth.js';
import { billingRoutes, platformBillingGatewaysRoutes } from './routes/billing.js';
import { bookingsRoutes } from './routes/bookings.js';
import { calendarsRoutes } from './routes/calendars.js';
import { catalogWebhooksRoutes, categoriesRoutes, itemsRoutes } from './routes/catalog/index.js';
import { clientsRoutes } from './routes/clients.js';
import { contentRoutes } from './routes/content/index.js';
import { customerAuthRoutes } from './routes/customerAuth.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { eventsRoutes } from './routes/events.js';
import { gatewayWebhooksRoutes } from './routes/gatewayWebhooks.js';
import { identityRoutes } from './routes/identity.js';
import { internalBillingWebhookRoutes } from './routes/internalBillingWebhook.js';
import { internalCronRoutes } from './routes/internalCron.js';
import { inventoryRoutes } from './routes/inventory.js';
import { mediaRoutes } from './routes/media.js';
import { notificationsRoutes, platformNotificationsRoutes } from './routes/notifications.js';
import { offersRoutes } from './routes/offers/index.js';
import { myPlanRoutes, platformBillingRoutes } from './routes/platformBilling.js';
import { platformDeploymentsRoutes } from './routes/platformDeployments.js';
import { platformTenantsRoutes } from './routes/platformTenants/index.js';
import { publishHooksRoutes } from './routes/publishHooks.js';
import { qstashWebhooksRoutes } from './routes/qstashWebhooks.js';
import { publicBrandingRoutes, settingsRoutes } from './routes/settings.js';
import { telemetryRoutes } from './routes/telemetry.js';

const app = new Hono();

const allowedOrigins = parseAllowedOrigins(config.CORS_ORIGIN);

app.use('*', requestIdMiddleware);
app.use('*', logger());
app.use(
  '*',
  cors({
    origin: (origin) => resolveCorsOrigin(origin, allowedOrigins),
    allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    exposeHeaders: ['X-Request-Id', 'Retry-After'],
    credentials: true,
  }),
);

// Public Health endpoint with upstream microservice checks
app.get('/health', async (c) => {
  const [
    events,
    crm,
    identity,
    catalog,
    bookings,
    telemetry,
    content,
    media,
    billing,
    notifications,
    offers,
    inventory,
  ] = await Promise.all([
    eventsClient.health(),
    crmClient.health(),
    identityClient.health(),
    catalogClient.health(),
    bookingsClient.health(),
    telemetryClient.health(),
    contentClient.health(),
    mediaClient.health(),
    billingClient.health(),
    notificationsClient.health(),
    offersClient.health(),
    inventoryClient.health(),
  ]);

  const services = {
    events,
    crm,
    identity,
    catalog,
    bookings,
    telemetry,
    content,
    media,
    billing,
    notifications,
    offers,
    inventory,
  };
  // Identity must be healthy; any other module returning 404 is an uncompiled optional monolith feature
  const allMountedHealthy =
    identity.ok && Object.values(services).every((s) => s.ok || s.status === 404);

  return c.json({
    status: allMountedHealthy ? 'healthy' : 'degraded',
    service: 'portal-bff',
    timestamp: new Date().toISOString(),
    upstreams: services,
  });
});

// Native Auth Routes (identity-api Argon2id + RS256 JWKS + HttpOnly Session)
app.route('/auth', authRoutes);

// Public white-label tenant branding lookup (mounted outside requireAuth)
app.route('/api/branding', publicBrandingRoutes);

// Public payment gateway webhook passthrough (outside requireAuth; raw body + HMAC forwarded to billing-api)
app.route('/webhooks/gateways', gatewayWebhooksRoutes);

// Public Upstash QStash callback passthrough (outside requireAuth; strict allowlist + raw body + Upstash-Signature)
app.route('/webhooks/qstash', qstashWebhooksRoutes);

// Internal HMAC-SHA256 signed billing lifecycle webhook receiver (outside browser requireAuth;
// authenticated strictly by `X-Ikeda-Signature` + `X-Ikeda-Timestamp`)
app.route('/internal/webhooks', internalBillingWebhookRoutes);

// Internal cron endpoints (outside browser requireAuth; fail-closed X-Api-Key timingSafeEqual)
app.route('/internal/cron', internalCronRoutes);

// Protect all other `/api/*` endpoints with native session/JWT authentication
app.use('/api/*', requireAuth);
// Enforce read-only guard while a server-side `viewAs` preview session is active
app.use('/api/*', enforceReadOnlyViewAs);

// Commercial module (feature) guards per domain prefix (fail-fast before proxying to Rust)
// `/api/content/*` applies its own granular `blog` / `site_sections` / `gallery` guards inside contentRoutes.
app.use('/api/clients', requireFeature('crm'));
app.use('/api/clients/*', requireFeature('crm'));
app.use('/api/categories', requireFeature('catalog'));
app.use('/api/categories/*', requireFeature('catalog'));
app.use('/api/items', requireFeature('catalog'));
app.use('/api/items/*', requireFeature('catalog'));
app.use('/api/catalog/*', requireFeature('catalog'));
app.use('/api/calendars', requireFeature('events'));
app.use('/api/calendars/*', requireFeature('events'));
app.use('/api/events', requireFeature('events'));
app.use('/api/events/*', requireFeature('events'));
app.use('/api/bookings', requireFeature('bookings'));
app.use('/api/bookings/*', requireFeature('bookings'));
app.use('/api/media', requireFeature('media'));
app.use('/api/media/*', requireFeature('media'));
app.use('/api/telemetry', requireFeature('telemetry'));
app.use('/api/telemetry/*', requireFeature('telemetry'));
app.use('/api/billing', requireFeature('billing'));
app.use('/api/billing/*', requireFeature('billing'));
app.use('/api/notifications', requireFeature('notifications'));
app.use('/api/notifications/*', requireFeature('notifications'));
app.use('/api/offers', requireFeature('offers'));
app.use('/api/offers/*', requireFeature('offers'));
app.use('/api/inventory', requireFeature('inventory'));
app.use('/api/inventory/*', requireFeature('inventory'));
app.use('/api/customer-auth', requireFeature('customer_auth'));
app.use('/api/customer-auth/*', requireFeature('customer_auth'));

// BFF Orchestration & CRUD Routes
app.route('/api/settings', settingsRoutes);
app.route('/api/dashboard', dashboardRoutes);
app.route('/api/billing', billingRoutes);
app.route('/api/bookings', bookingsRoutes);
app.route('/api/clients', clientsRoutes);
app.route('/api/categories', categoriesRoutes);
app.route('/api/items', itemsRoutes);
app.route('/api/catalog/webhooks', catalogWebhooksRoutes);
app.route('/api/calendars', calendarsRoutes);
app.route('/api/events', eventsRoutes);
app.route('/api/identity', identityRoutes);
app.route('/api/telemetry', telemetryRoutes);
app.route('/api/content', contentRoutes);
app.route('/api/media', mediaRoutes);
app.route('/api/notifications', notificationsRoutes);
app.route('/api/offers', offersRoutes);
app.route('/api/inventory', inventoryRoutes);
app.route('/api/customer-auth', customerAuthRoutes);
app.route('/api/publish-hooks', publishHooksRoutes);
app.route('/api/platform/tenants', platformTenantsRoutes);
app.route('/api/platform', platformDeploymentsRoutes);
app.route('/api/platform/billing-gateways', platformBillingGatewaysRoutes);
app.route('/api/platform/billing', platformBillingRoutes);
app.route('/api/platform/notifications', platformNotificationsRoutes);
app.route('/api/my-plan', myPlanRoutes);

app.notFound((c) =>
  c.json(
    {
      success: false,
      code: 'NOT_FOUND',
      message: `Ruta no encontrada: ${c.req.method} ${c.req.path}`,
    },
    404,
  ),
);

app.onError((err, c) => {
  if (err instanceof SessionRefreshTransientError) {
    return c.json(
      {
        success: false,
        code: err.code,
        message: err.message,
      },
      (err.status === 429 ? 429 : 503) as ContentfulStatusCode,
    );
  }

  if (err instanceof UpstreamApiError) {
    const status = (
      err.status >= 400 && err.status <= 599 ? err.status : 502
    ) as ContentfulStatusCode;

    const code =
      err.upstreamCode ??
      (status === 401
        ? 'UNAUTHENTICATED'
        : status === 403
          ? 'FORBIDDEN'
          : status === 404
            ? 'NOT_FOUND'
            : status === 409
              ? 'CONFLICT'
              : status === 413
                ? 'PAYLOAD_TOO_LARGE'
                : status === 422
                  ? 'VALIDATION_ERROR'
                  : 'UPSTREAM_ERROR');

    return c.json(
      {
        success: false,
        code,
        service: err.service,
        message: err.message,
        details: err.details,
      },
      status,
    );
  }

  console.error('[BFF Unhandled Error]', err);
  return c.json(
    {
      success: false,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Error interno del BFF',
    },
    500,
  );
});

serve(
  {
    fetch: app.fetch,
    port: config.PORT,
  },
  (info) => {
    console.log(`🚀 Tenant Portal BFF escuchando en http://localhost:${info.port}`);
    console.log(`   CORS_ORIGIN:      ${config.CORS_ORIGIN}`);
    console.log(`   AUTH_MODE:        Native RS256/JWKS (via ${config.IDENTITY_API_URL})`);
    console.log(`   EVENTS_API_URL:   ${config.EVENTS_API_URL}`);
    console.log(`   CRM_API_URL:      ${config.CRM_API_URL}`);
    console.log(`   IDENTITY_API_URL: ${config.IDENTITY_API_URL}`);
    console.log(`   CATALOG_API_URL:   ${config.CATALOG_API_URL}`);
    console.log(`   BOOKINGS_API_URL:  ${config.BOOKINGS_API_URL}`);
    console.log(`   TELEMETRY_API_URL: ${config.TELEMETRY_API_URL}`);
    console.log(`   CONTENT_API_URL:   ${config.CONTENT_API_URL}`);
    console.log(`   MEDIA_API_URL:     ${config.MEDIA_API_URL}`);
    console.log(`   BILLING_API_URL:       ${config.BILLING_API_URL}`);
    console.log(`   OFFERS_API_URL:        ${config.OFFERS_API_URL}`);
    console.log(`   INVENTORY_API_URL:     ${config.INVENTORY_API_URL}`);
    console.log(
      `   NOTIFICATIONS_API_URL: ${config.NOTIFICATIONS_API_URL ?? config.EMAIL_API_URL ?? '(disabled / no-op)'}`,
    );
  },
);
