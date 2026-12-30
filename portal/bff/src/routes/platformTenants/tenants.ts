import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { forceRefreshSessionById, markTenantSessionsForRefresh } from '../../auth/sessionStore.js';
import { billingClient } from '../../clients/billingClient.js';
import { identityClient } from '../../clients/identityClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { config } from '../../config.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type {
  PlatformTenantOnboardingResult,
  PlatformTenantsSummary,
  Tenant,
  UpdateTenantCommand,
} from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import { cacheTenantBranding, mergeTenantConfigWithDefaults } from '../settings.js';
import {
  buildInitialTenantConfig,
  createTenantSchema,
  formatStepError,
  isPlainObject,
  onboardTenantSchema,
  updateTenantSchema,
} from './schemas.js';

export const tenantsRoutes = new Hono();

// GET /api/platform/tenants — Filtered/paginated list + global KPI summary
tenantsRoutes.get('/', async (c) => {
  const ctx = getCtx(c);
  const rawSearch = c.req.query('search')?.trim() || undefined;
  const rawStatus = c.req.query('status')?.trim().toUpperCase() || undefined;
  const rawPage = c.req.query('page');
  const rawLimit = c.req.query('limit');

  if (rawStatus && rawStatus !== 'ACTIVE' && rawStatus !== 'SUSPENDED') {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El parámetro status debe ser ACTIVE o SUSPENDED',
      },
      422,
    );
  }

  const page = rawPage ? Number(rawPage) : 1;
  const limit = rawLimit ? Number(rawLimit) : 20;
  if (!Number.isInteger(page) || page < 1) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El parámetro page debe ser un entero mayor o igual a 1',
      },
      422,
    );
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El parámetro limit debe ser un entero entre 1 y 100',
      },
      422,
    );
  }

  const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  // Fetch filtered table page + global unfiltered KPI counts in parallel
  const [listRes, totalRes, activeRes, suspendedRes, recentRes] = await Promise.all([
    identityClient.listTenants({ search: rawSearch, status: rawStatus, page, limit }, ctx),
    identityClient.listTenants({ page: 1, limit: 1 }, ctx),
    identityClient.listTenants({ status: 'ACTIVE', page: 1, limit: 1 }, ctx),
    identityClient.listTenants({ status: 'SUSPENDED', page: 1, limit: 1 }, ctx),
    identityClient.listTenants({ created_after: thirtyDaysAgoIso, page: 1, limit: 1 }, ctx),
  ]);

  const summary: PlatformTenantsSummary = {
    total: totalRes.pagination.total_items,
    active: activeRes.pagination.total_items,
    suspended: suspendedRes.pagination.total_items,
    recent_30d: recentRes.pagination.total_items,
  };

  return c.json({
    success: true,
    data: listRes.data,
    pagination: listRes.pagination,
    summary,
  });
});

// POST /api/platform/tenants — Simple tenant provisioning
tenantsRoutes.post('/', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = createTenantSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de negocio inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const input = parsed.data;
  const tenantConfig = buildInitialTenantConfig(input);
  const tenant = await identityClient.createTenant(
    {
      name: input.name,
      slug: input.slug,
      config: tenantConfig,
    },
    ctx,
  );

  const normalized = mergeTenantConfigWithDefaults(tenant.config);
  cacheTenantBranding(tenant.slug, normalized.branding);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.tenant.created',
      resource_type: 'tenant',
      resource_id: tenant.id,
      properties: {
        slug: tenant.slug,
        name: tenant.name,
        features: normalized.features,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: tenant }, 201);
});

// POST /api/platform/tenants/onboard — Quick onboarding orchestration
// Registered strictly BEFORE `/:id`.
tenantsRoutes.post('/onboard', async (c) => {
  const ctx = getCtx(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = onboardTenantSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de alta rápida inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const input = parsed.data;
  const tenantConfig = buildInitialTenantConfig(input);

  // Step 1: Create tenant
  const tenant = await identityClient.createTenant(
    {
      name: input.name,
      slug: input.slug,
      config: tenantConfig,
    },
    ctx,
  );

  const normalized = mergeTenantConfigWithDefaults(tenant.config);
  cacheTenantBranding(tenant.slug, normalized.branding);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.tenant.created',
      resource_type: 'tenant',
      resource_id: tenant.id,
      properties: {
        slug: tenant.slug,
        name: tenant.name,
        onboarding: true,
        with_initial_admin: Boolean(input.initialAdmin),
        with_initial_api_key: Boolean(input.initialApiKey),
      },
    },
    ctx,
  );

  const result: PlatformTenantOnboardingResult = { tenant };
  const warnings: string[] = [];

  // Step 2: Optional initial tenant:admin user (with must_change_password = true)
  if (input.initialAdmin) {
    try {
      result.initialAdmin = await identityClient.createTenantUser(
        tenant.id,
        {
          email: input.initialAdmin.email,
          full_name: input.initialAdmin.fullName,
          initial_password: input.initialAdmin.password,
          roles: ['tenant:admin'],
          must_change_password: true,
        },
        ctx,
      );
    } catch (err) {
      warnings.push(
        `El negocio se creó correctamente, pero falló la creación del administrador inicial (${input.initialAdmin.email}): ${formatStepError(err)}`,
      );
    }
  }

  // Step 3: Optional initial M2M API Key
  if (input.initialApiKey) {
    try {
      result.initialApiKey = await identityClient.createTenantApiKey(
        tenant.id,
        {
          name: input.initialApiKey.name,
          scopes: input.initialApiKey.scopes,
        },
        ctx,
      );
    } catch (err) {
      warnings.push(
        `El negocio se creó correctamente, pero falló la emisión de la API Key inicial (${input.initialApiKey.name}): ${formatStepError(err)}`,
      );
    }
  }

  // Step 4: Optional initial SaaS platform subscription in billing-api (strictly scoped to new tenant.id)
  if (input.initialSubscription) {
    try {
      const sub = input.initialSubscription;
      const now = new Date();
      let currentPeriodEnd: string | undefined;
      if (sub.status === 'TRIALING' && sub.trial_days) {
        currentPeriodEnd = new Date(
          now.getTime() + sub.trial_days * 24 * 60 * 60 * 1000,
        ).toISOString();
      }
      result.initialSubscription = await billingClient.createPlatformSubscription(
        {
          target_tenant_id: tenant.id,
          plan_code: sub.plan_code,
          plan_name: sub.plan_name,
          status: sub.status,
          billing_interval: sub.billing_interval,
          interval_count: sub.interval_count,
          amount: sub.amount,
          currency: sub.currency,
          tax_rate_bps: sub.tax_rate_bps,
          tax_included: sub.tax_included,
          gateway_provider: sub.gateway_provider,
          current_period_start: now.toISOString(),
          ...(currentPeriodEnd ? { current_period_end: currentPeriodEnd } : {}),
          entitlements_snapshot: tenantConfig.features,
          metadata: {
            onboarded_with_subscription: true,
          },
        },
        ctx,
      );
    } catch (err) {
      warnings.push(
        `El negocio se creó correctamente, pero falló la creación de la suscripción SaaS inicial (${input.initialSubscription.plan_code}): ${formatStepError(err)}`,
      );
    }
  }

  if (warnings.length > 0) {
    result.warnings = warnings;
  }

  return c.json({ success: true, data: result }, 201);
});

// GET /api/platform/tenants/:id
tenantsRoutes.get('/:id', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  const tenant = await identityClient.getTenant(id, { ctx });
  return c.json({ success: true, data: tenant });
});

// PATCH /api/platform/tenants/:id
tenantsRoutes.patch('/:id', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = updateTenantSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de negocio inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const patch = parsed.data;
  const wouldSelfSuspend =
    patch.status === 'SUSPENDED' ||
    patch.add_suspension_reason !== undefined ||
    (Array.isArray(patch.suspension_reasons) && patch.suspension_reasons.length > 0);
  if (ctx.tenantId && id.toLowerCase() === ctx.tenantId.toLowerCase() && wouldSelfSuspend) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'No puedes suspender tu propio negocio activo.',
      },
      400,
    );
  }

  let currentTenant: Tenant | null = null;
  const needsConfigMerge =
    patch.branding !== undefined || patch.locale !== undefined || patch.features !== undefined;

  if (
    needsConfigMerge ||
    patch.status !== undefined ||
    patch.suspension_reasons !== undefined ||
    patch.add_suspension_reason !== undefined ||
    patch.remove_suspension_reason !== undefined
  ) {
    currentTenant = await identityClient.getTenant(id, { ctx });
  }

  const cmd: UpdateTenantCommand = {};
  if (patch.name !== undefined) cmd.name = patch.name;
  if (patch.slug !== undefined) cmd.slug = patch.slug;
  if (patch.status !== undefined) cmd.status = patch.status;
  if (patch.suspension_reasons !== undefined) cmd.suspension_reasons = patch.suspension_reasons;
  if (patch.add_suspension_reason !== undefined) {
    cmd.add_suspension_reason = patch.add_suspension_reason;
  }
  if (patch.remove_suspension_reason !== undefined) {
    cmd.remove_suspension_reason = patch.remove_suspension_reason;
  }

  if (needsConfigMerge && currentTenant) {
    const existingConfig = isPlainObject(currentTenant.config) ? currentTenant.config : {};
    const currentSettings = mergeTenantConfigWithDefaults(existingConfig);
    const existingFeatures = isPlainObject(existingConfig.features)
      ? { ...existingConfig.features }
      : {};
    delete existingFeatures.content;
    cmd.config = {
      ...existingConfig,
      branding: {
        ...(isPlainObject(existingConfig.branding) ? existingConfig.branding : {}),
        ...currentSettings.branding,
        ...(patch.branding ?? {}),
      },
      locale: {
        ...(isPlainObject(existingConfig.locale) ? existingConfig.locale : {}),
        ...currentSettings.locale,
        ...(patch.locale ?? {}),
      },
      features: {
        ...existingFeatures,
        ...currentSettings.features,
        ...(patch.features ?? {}),
      },
    };
  }

  const updated = await identityClient.patchTenant(id, cmd, { ctx });
  const normalized = mergeTenantConfigWithDefaults(updated.config);
  cacheTenantBranding(updated.slug, normalized.branding);

  const claimsChanged =
    patch.features !== undefined ||
    patch.status !== undefined ||
    patch.suspension_reasons !== undefined ||
    patch.add_suspension_reason !== undefined ||
    patch.remove_suspension_reason !== undefined;

  if (claimsChanged) {
    await markTenantSessionsForRefresh(id);
  }

  if (
    patch.features !== undefined &&
    ctx.authMethod === 'session' &&
    ctx.tenantId?.toLowerCase() === id.toLowerCase()
  ) {
    await forceRefreshSessionById(getCookie(c, config.SESSION_COOKIE_NAME));
  }

  const previousStatus = currentTenant?.status;
  if (patch.status && patch.status !== previousStatus) {
    telemetryClient.emitAuditEventAsync(
      {
        event_name:
          patch.status === 'SUSPENDED'
            ? 'platform.tenant.suspended'
            : 'platform.tenant.reactivated',
        resource_type: 'tenant',
        resource_id: updated.id,
        properties: {
          slug: updated.slug,
          previous_status: previousStatus ?? null,
          new_status: updated.status,
        },
      },
      ctx,
    );
  } else {
    telemetryClient.emitAuditEventAsync(
      {
        event_name: 'platform.tenant.updated',
        resource_type: 'tenant',
        resource_id: updated.id,
        properties: {
          slug: updated.slug,
          updated_fields: Object.keys(patch),
        },
      },
      ctx,
    );
  }

  return c.json({ success: true, data: updated });
});

// DELETE /api/platform/tenants/:id (Soft Delete)
tenantsRoutes.delete('/:id', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  if (ctx.tenantId && id.toLowerCase() === ctx.tenantId.toLowerCase()) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'No puedes eliminar tu propio negocio activo.',
      },
      400,
    );
  }

  await identityClient.deleteTenant(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'platform.tenant.deleted',
      resource_type: 'tenant',
      resource_id: id,
      properties: { soft_delete: true },
    },
    ctx,
  );

  return c.json({ success: true, message: 'Negocio eliminado correctamente' });
});
