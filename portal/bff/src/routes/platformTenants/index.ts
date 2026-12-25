import { Hono } from 'hono';
import { forbiddenResponse, isPlatformAdmin } from '../../auth/permissions.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { accessAndWebhooksRoutes } from './accessAndWebhooks.js';
import { subscriptionsRoutes } from './subscriptions.js';
import { tenantsRoutes } from './tenants.js';

export const platformTenantsRoutes = new Hono();

// Strict platform:admin guard for every route under /api/platform/tenants/*
// Registered strictly BEFORE mounting sub-routers.
platformTenantsRoutes.use('*', async (c, next) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol platform:admin para administrar negocios de la plataforma.',
    );
  }
  await next();
});

platformTenantsRoutes.route('/', tenantsRoutes);
platformTenantsRoutes.route('/', accessAndWebhooksRoutes);
platformTenantsRoutes.route('/', subscriptionsRoutes);
