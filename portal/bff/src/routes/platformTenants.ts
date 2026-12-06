import { Hono } from 'hono';
import { z } from 'zod';
import { forbiddenResponse, isPlatformAdmin } from '../auth/permissions.js';
import { UpstreamApiError } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type {
  PlatformTenantOnboardingResult,
  PlatformTenantsSummary,
  Tenant,
  UpdateTenantCommand,
} from '../types/platform.js';
import {
  cacheTenantBranding,
  DEFAULT_TENANT_SETTINGS,
  isSafeLogoUrl,
  mergeTenantConfigWithDefaults,
} from './settings.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const brandingSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (v) => isSafeLogoUrl(v),
      'logoUrl debe estar vacío o ser una URL válida (http/https o ruta relativa)',
    )
    .optional(),
  primaryColor: z
    .string()
    .regex(HEX_COLOR_REGEX, 'primaryColor debe tener formato hexadecimal #RRGGBB')
    .optional(),
  accentColor: z
    .string()
    .regex(HEX_COLOR_REGEX, 'accentColor debe tener formato hexadecimal #RRGGBB')
    .optional(),
  themeMode: z.enum(['light', 'dark', 'system']).optional(),
});

const localeSchema = z.object({
  currency: z
    .string()
    .trim()
    .min(3)
    .max(5)
    .transform((v) => v.toUpperCase())
    .optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  language: z.enum(['es', 'en']).optional(),
});

const featuresSchema = z.object({
  crm: z.boolean().optional(),
  catalog: z.boolean().optional(),
  events: z.boolean().optional(),
  bookings: z.boolean().optional(),
  telemetry: z.boolean().optional(),
  blog: z.boolean().optional(),
  site_sections: z.boolean().optional(),
  media: z.boolean().optional(),
});

const createTenantSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del negocio es obligatorio').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'El slug debe tener al menos 2 caracteres')
    .max(64, 'El slug no puede superar 64 caracteres')
    .regex(SLUG_REGEX, 'El slug solo puede contener minúsculas, números y guiones'),
  branding: brandingSchema.optional(),
  locale: localeSchema.optional(),
  features: featuresSchema.optional(),
});

const onboardTenantSchema = createTenantSchema.extend({
  initialAdmin: z
    .object({
      email: z.string().trim().email('Email del administrador inválido'),
      fullName: z.string().trim().min(1, 'El nombre del administrador es obligatorio').max(120),
      password: z
        .string()
        .min(8, 'La contraseña debe tener al menos 8 caracteres')
        .max(128)
        .optional(),
    })
    .optional(),
  initialApiKey: z
    .object({
      name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio').max(100),
      scopes: z.array(z.string().trim().min(1)).default([]),
    })
    .optional(),
});

const updateTenantSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre no puede estar vacío').max(120).optional(),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2, 'El slug debe tener al menos 2 caracteres')
      .max(64, 'El slug no puede superar 64 caracteres')
      .regex(SLUG_REGEX, 'El slug solo puede contener minúsculas, números y guiones')
      .optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    branding: brandingSchema.optional(),
    locale: localeSchema.optional(),
    features: featuresSchema.optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.slug !== undefined ||
      d.status !== undefined ||
      d.branding !== undefined ||
      d.locale !== undefined ||
      d.features !== undefined,
    { message: 'Debes enviar al menos un campo para actualizar el negocio.' },
  );

const createTenantUserSchema = z.object({
  email: z.string().trim().email('Email inválido'),
  full_name: z.string().trim().min(1, 'El nombre completo es obligatorio').max(120),
  initial_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  temporary_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  roles: z.array(z.string().trim().min(1)).optional().default(['tenant:member']),
  must_change_password: z.boolean().optional(),
});

const createTenantApiKeySchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio').max(100),
  scopes: z.array(z.string().trim().min(1)).optional().default([]),
  expires_at: z.string().datetime().optional().nullable(),
});

const TENANT_WEBHOOK_EVENTS = ['tenant.features.updated', 'tenant.status.updated'] as const;
const TENANT_WEBHOOK_TRIGGER_MODES = ['DEBOUNCED', 'MANUAL'] as const;

const createTenantWebhookSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().url('URL de destino inválida'),
  events: z
    .array(z.enum(TENANT_WEBHOOK_EVENTS))
    .min(1, 'Selecciona al menos un evento')
    .default(['tenant.features.updated']),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(TENANT_WEBHOOK_TRIGGER_MODES).optional().default('DEBOUNCED'),
  cooldown_seconds: z.coerce
    .number()
    .int()
    .min(70, 'El cooldown mínimo es de 70 segundos para superar la caché de API Keys')
    .max(3600)
    .optional()
    .default(90),
});

const updateTenantWebhookSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  target_url: z.string().url('URL de destino inválida').optional(),
  events: z.array(z.enum(TENANT_WEBHOOK_EVENTS)).min(1).optional(),
  is_active: z.boolean().optional(),
  trigger_mode: z.enum(TENANT_WEBHOOK_TRIGGER_MODES).optional(),
  cooldown_seconds: z.coerce
    .number()
    .int()
    .min(70, 'El cooldown mínimo es de 70 segundos para superar la caché de API Keys')
    .max(3600)
    .optional(),
});

function buildInitialTenantConfig(input: {
  name: string;
  branding?: z.infer<typeof brandingSchema>;
  locale?: z.infer<typeof localeSchema>;
  features?: z.infer<typeof featuresSchema>;
}): Record<string, unknown> {
  return {
    branding: {
      ...DEFAULT_TENANT_SETTINGS.branding,
      displayName: input.branding?.displayName?.trim() || input.name.trim(),
      ...(input.branding ?? {}),
    },
    locale: {
      ...DEFAULT_TENANT_SETTINGS.locale,
      ...(input.locale ?? {}),
    },
    features: {
      ...DEFAULT_TENANT_SETTINGS.features,
      ...(input.features ?? {}),
    },
  };
}

function formatStepError(err: unknown): string {
  if (err instanceof UpstreamApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Error inesperado al ejecutar el paso';
}

export const platformTenantsRoutes = new Hono();

// Strict platform:admin guard for every route under /api/platform/tenants/*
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

// GET /api/platform/tenants — Filtered/paginated list + global KPI summary
platformTenantsRoutes.get('/', async (c) => {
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
platformTenantsRoutes.post('/', async (c) => {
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
platformTenantsRoutes.post('/onboard', async (c) => {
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

  if (warnings.length > 0) {
    result.warnings = warnings;
  }

  return c.json({ success: true, data: result }, 201);
});

// GET /api/platform/tenants/:id
platformTenantsRoutes.get('/:id', async (c) => {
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
platformTenantsRoutes.patch('/:id', async (c) => {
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
  if (ctx.tenantId && id.toLowerCase() === ctx.tenantId.toLowerCase() && patch.status === 'SUSPENDED') {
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

  if (needsConfigMerge || patch.status !== undefined) {
    currentTenant = await identityClient.getTenant(id, { ctx });
  }

  const cmd: UpdateTenantCommand = {};
  if (patch.name !== undefined) cmd.name = patch.name;
  if (patch.slug !== undefined) cmd.slug = patch.slug;
  if (patch.status !== undefined) cmd.status = patch.status;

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
platformTenantsRoutes.delete('/:id', async (c) => {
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

// GET /api/platform/tenants/:id/users
platformTenantsRoutes.get('/:id/users', async (c) => {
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
  const users = await identityClient.listTenantUsers(id, ctx);
  return c.json({ success: true, data: users });
});

// POST /api/platform/tenants/:id/users
platformTenantsRoutes.post('/:id/users', async (c) => {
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
  const parsed = createTenantUserSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de usuario inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const created = await identityClient.createTenantUser(id, parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/platform/tenants/:id/users/:userId
platformTenantsRoutes.delete('/:id/users/:userId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const userId = c.req.param('userId');
  if (!isValidUuid(id) || !isValidUuid(userId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y userId deben ser UUIDs válidos',
      },
      422,
    );
  }

  await identityClient.deleteTenantUser(id, userId, ctx);
  return c.json({ success: true, message: 'Usuario deshabilitado y eliminado' });
});

// GET /api/platform/tenants/:id/api-keys
platformTenantsRoutes.get('/:id/api-keys', async (c) => {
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
  const keys = await identityClient.listTenantApiKeys(id, ctx);
  return c.json({ success: true, data: keys });
});

// POST /api/platform/tenants/:id/api-keys
platformTenantsRoutes.post('/:id/api-keys', async (c) => {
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
  const parsed = createTenantApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de API Key inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const created = await identityClient.createTenantApiKey(id, parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/platform/tenants/:id/api-keys/:keyId
platformTenantsRoutes.delete('/:id/api-keys/:keyId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const keyId = c.req.param('keyId');
  if (!isValidUuid(id) || !isValidUuid(keyId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y keyId deben ser UUIDs válidos',
      },
      422,
    );
  }

  await identityClient.revokeTenantApiKey(id, keyId, ctx);
  return c.json({ success: true, message: 'API Key revocada' });
});

// =============================================================================
// Tenant Lifecycle Deploy Hooks (Site Rebuild on features/status changes)
// =============================================================================

// GET /api/platform/tenants/:id/webhooks
platformTenantsRoutes.get('/:id/webhooks', async (c) => {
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
  const data = await identityClient.listTenantWebhooks(id, ctx);
  return c.json({ success: true, data });
});

// POST /api/platform/tenants/:id/webhooks
platformTenantsRoutes.post('/:id/webhooks', async (c) => {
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
  const parsed = createTenantWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de Deploy Hook inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await identityClient.createTenantWebhook(id, parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

// POST /api/platform/tenants/:id/webhooks/flush
platformTenantsRoutes.post('/:id/webhooks/flush', async (c) => {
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
  const data = await identityClient.flushAllTenantWebhooks(id, ctx);
  return c.json({ success: true, data });
});

// PATCH /api/platform/tenants/:id/webhooks/:webhookId
platformTenantsRoutes.patch('/:id/webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateTenantWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de Deploy Hook inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await identityClient.updateTenantWebhook(id, webhookId, parsed.data, ctx);
  return c.json({ success: true, data });
});

// DELETE /api/platform/tenants/:id/webhooks/:webhookId
platformTenantsRoutes.delete('/:id/webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  await identityClient.deleteTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, message: 'Deploy Hook eliminado' });
});

// POST /api/platform/tenants/:id/webhooks/:webhookId/test
platformTenantsRoutes.post('/:id/webhooks/:webhookId/test', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const data = await identityClient.testTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, data });
});

// POST /api/platform/tenants/:id/webhooks/:webhookId/flush
platformTenantsRoutes.post('/:id/webhooks/:webhookId/flush', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const data = await identityClient.flushTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, data });
});
