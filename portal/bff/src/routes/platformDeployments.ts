import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { forbiddenResponse, isPlatformAdmin } from '../auth/permissions.js';
import { UpstreamApiError } from '../clients/http.js';
import { config } from '../config.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import { FileOrGitHubCatalogClient } from '../provisioning/catalogClient.js';
import { CloudflareWorkersProvisioner } from '../provisioning/cloudflareClient.js';
import {
  createSiteOrchestratorWithDefaultClients,
  type SiteOrchestrator,
} from '../provisioning/siteOrchestrator.js';
import { ProvisioningError } from '../provisioning/types.js';
import { isValidUuid } from '../utils/validation.js';

const provisionBodySchema = z.object({
  template_id: z.string().trim().min(1, 'template_id es obligatorio').max(100),
  worker_name: z.string().trim().min(1).max(63).optional(),
  subdomain: z.string().trim().min(1).max(63).optional(),
  site_theme: z.string().trim().min(1).max(64).optional(),
  custom_domain: z.string().trim().max(253).nullable().optional(),
  deployment_mode: z.enum(['DEDICATED_WORKER', 'SHARED_EDGE_ENGINE']).optional(),
});

const syncBodySchema = z
  .object({
    site_theme: z.string().trim().min(1).max(64).optional(),
    rotate_api_key: z.boolean().optional(),
    reimport_blueprint: z.boolean().optional(),
  })
  .optional()
  .default({});

const updateDomainBodySchema = z.object({
  custom_domain: z.string().trim().max(253).nullable(),
  custom_domain_status: z.enum(['NONE', 'PENDING_DNS', 'ACTIVE', 'ERROR']).optional(),
});

function buildDefaultOrchestrator(): SiteOrchestrator {
  const catalog = new FileOrGitHubCatalogClient({
    source: config.KROPY_CATALOG_SOURCE,
    githubToken: config.KROPY_TENANTS_GITHUB_TOKEN,
  });

  const hasCloudflareCreds = Boolean(
    config.CLOUDFLARE_API_TOKEN &&
      config.CLOUDFLARE_ACCOUNT_ID &&
      config.CLOUDFLARE_ZONE_ID &&
      config.CLOUDFLARE_REPO_CONNECTION_UUID &&
      config.CLOUDFLARE_BUILD_TOKEN_UUID,
  );

  const provisioner = hasCloudflareCreds
    ? new CloudflareWorkersProvisioner({
        apiToken: config.CLOUDFLARE_API_TOKEN as string,
        accountId: config.CLOUDFLARE_ACCOUNT_ID as string,
        zoneId: config.CLOUDFLARE_ZONE_ID as string,
        repoConnectionUuid: config.CLOUDFLARE_REPO_CONNECTION_UUID as string,
        buildTokenUuid: config.CLOUDFLARE_BUILD_TOKEN_UUID as string,
      })
    : null;

  return createSiteOrchestratorWithDefaultClients({
    catalog,
    provisioner,
    defaultDomainBase: config.CLOUDFLARE_DEFAULT_DOMAIN_BASE,
    domainSuffix: config.CLOUDFLARE_DOMAIN_SUFFIX,
    publicApiUrl: config.IKEDA_PUBLIC_API_URL ?? config.BFF_PUBLIC_URL,
    gitBranch: config.CLOUDFLARE_GIT_BRANCH,
    githubToken: config.KROPY_TENANTS_GITHUB_TOKEN,
  });
}

function handleProvisioningError(err: unknown, c: Context) {
  if (err instanceof ProvisioningError) {
    const status = (err.status === 502 ? 503 : err.status) as ContentfulStatusCode;
    return c.json(
      {
        success: false,
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      status,
    );
  }
  if (err instanceof UpstreamApiError) {
    const status = (
      err.status === 502 ? 503 : err.status >= 400 && err.status <= 599 ? err.status : 503
    ) as ContentfulStatusCode;
    const code =
      err.upstreamCode ??
      (status === 403
        ? 'FORBIDDEN'
        : status === 404
          ? 'NOT_FOUND'
          : status === 409
            ? 'CONFLICT'
            : status === 422
              ? 'VALIDATION_ERROR'
              : 'UPSTREAM_ERROR');
    return c.json(
      {
        success: false,
        code,
        service: err.service,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      status,
    );
  }
  throw err;
}

/**
 * Factory for `/api/platform` site catalog & tenant deployment routes (injectable orchestrator for tests).
 */
export function createPlatformDeploymentsRoutes(orchestrator: SiteOrchestrator): Hono {
  const routes = new Hono();

  // Strict platform:admin guard registered BEFORE all handlers
  routes.use('*', async (c, next) => {
    const ctx = getCtx(c);
    if (!isPlatformAdmin(ctx.roles)) {
      return forbiddenResponse(
        c,
        'Se requiere rol platform:admin para administrar sitios web y despliegues.',
      );
    }
    await next();
  });

  // GET /api/platform/site-catalog
  routes.get('/site-catalog', async (c) => {
    try {
      const catalog = await orchestrator.listCatalog();
      return c.json({ success: true, data: catalog });
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  // GET /api/platform/tenants/:id/deployment
  routes.get('/tenants/:id/deployment', async (c) => {
    const ctx = getCtx(c);
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }
    try {
      const deployment = await orchestrator.getDeployment(id, ctx);
      return c.json({ success: true, data: deployment });
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  // POST /api/platform/tenants/:id/deployment/provision
  routes.post('/tenants/:id/deployment/provision', async (c) => {
    const ctx = getCtx(c);
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = provisionBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de aprovisionamiento inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    try {
      const outcome = await orchestrator.provision(id, parsed.data, ctx);
      return c.json(
        {
          success: true,
          data: outcome.deployment,
          warnings: outcome.warnings,
          skipped_modules: outcome.skipped_modules,
        },
        201,
      );
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  // POST /api/platform/tenants/:id/deployment/sync
  routes.post('/tenants/:id/deployment/sync', async (c) => {
    const ctx = getCtx(c);
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const raw = await c.req.json().catch(() => ({}));
    const parsed = syncBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de sincronización inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    try {
      const outcome = await orchestrator.sync(id, parsed.data, ctx);
      return c.json({
        success: true,
        data: outcome.deployment,
        warnings: outcome.warnings,
        skipped_modules: outcome.skipped_modules,
      });
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  // DELETE /api/platform/tenants/:id/deployment
  routes.delete('/tenants/:id/deployment', async (c) => {
    const ctx = getCtx(c);
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    try {
      await orchestrator.deleteDeployment(id, ctx);
      return c.json({
        success: true,
        message: 'Aprovisionamiento eliminado correctamente.',
      });
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  // PATCH /api/platform/tenants/:id/deployment/domain
  routes.patch('/tenants/:id/deployment/domain', async (c) => {
    const ctx = getCtx(c);
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = updateDomainBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de dominio personalizado inválidos',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    try {
      const deployment = await orchestrator.updateCustomDomain(id, parsed.data, ctx);
      return c.json({ success: true, data: deployment });
    } catch (err) {
      return handleProvisioningError(err, c);
    }
  });

  return routes;
}

export const platformDeploymentsRoutes = createPlatformDeploymentsRoutes(
  buildDefaultOrchestrator(),
);
