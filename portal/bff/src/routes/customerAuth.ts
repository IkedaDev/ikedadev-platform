import { Hono } from 'hono';
import { z } from 'zod';
import {
  canReadCustomerAuth,
  canSendNotifications,
  canWriteCustomerAuth,
  forbiddenResponse,
  hasFeature,
  isTenantAdmin,
  moduleDisabledResponse,
} from '../auth/permissions.js';
import { crmClient } from '../clients/crmClient.js';
import { UpstreamApiError, type RequestContext } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { config } from '../config.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import {
  buildCustomerActivationUrl,
  dispatchCustomerActivationEmail,
} from '../notifications/customerActivationEmail.js';
import type {
  AdminListCustomerAccountsQuery,
  AdminUpdateCustomerAccountCommand,
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderKey,
  UpsertCustomerOAuthProviderCommand,
} from '../types/platform.js';
import { isValidUuid } from '../utils/validation.js';

export const ALLOWED_OAUTH_PROVIDERS = new Set<CustomerOAuthProviderKey>(['google', 'facebook']);

export function isProductionEnv(): boolean {
  const env = (process.env.NODE_ENV ?? '').trim().toLowerCase();
  return env === 'production' || env === 'prod';
}

export function allowLocalhostHttpOrigins(): boolean {
  if (isProductionEnv()) return false;
  return config.ALLOW_INSECURE_HTTP_URLS || !config.BFF_PUBLIC_URL.startsWith('https://');
}

export type OriginValidationResult =
  | { ok: true; origin: string }
  | { ok: false; message: string };

/**
 * Strictly validates a bare redirect origin (`https://app.example.com` or
 * `http://localhost:4321` / `http://127.0.0.1:4321` in non-production environments).
 * Rejects wildcards, embedded credentials, paths, query strings, and fragments.
 */
export function validateAllowedRedirectOrigin(
  raw: string,
  allowLocalHttp = allowLocalhostHttpOrigins(),
): OriginValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: 'El origen no puede estar vacío.' };
  }
  if (trimmed.includes('*')) {
    return {
      ok: false,
      message: `El origen "${trimmed}" no puede contener comodines (*).`,
    };
  }
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return {
      ok: false,
      message: `El origen "${trimmed}" contiene espacios o caracteres inválidos.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      message: `El origen "${trimmed}" no es una URL válida (usa formato https://dominio.com).`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      message: `El origen "${trimmed}" no puede incluir credenciales embebidas.`,
    };
  }

  if (parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    return {
      ok: false,
      message: `El origen "${trimmed}" no debe incluir rutas, parámetros ni fragmentos (usa solo esquema://host[:puerto]).`,
    };
  }

  if (!parsed.hostname) {
    return {
      ok: false,
      message: `El origen "${trimmed}" debe incluir un dominio válido.`,
    };
  }

  if (parsed.protocol === 'https:') {
    return { ok: true, origin: parsed.origin };
  }

  if (parsed.protocol === 'http:') {
    const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (allowLocalHttp && isLocalhost) {
      return { ok: true, origin: parsed.origin };
    }
    return {
      ok: false,
      message: isLocalhost
        ? `En producción solo se permiten orígenes https:// (http://localhost no está permitido).`
        : `El origen "${trimmed}" debe usar https:// (no se permite http:// para dominios externos).`,
    };
  }

  return {
    ok: false,
    message: `El origen "${trimmed}" tiene un esquema no soportado. Usa https://.`,
  };
}

export function sanitizeProviderAdminView(
  view: CustomerOAuthProviderAdminView & Record<string, unknown>,
): CustomerOAuthProviderAdminView {
  return {
    id: view.id,
    tenant_id: view.tenant_id,
    provider: view.provider,
    is_enabled: Boolean(view.is_enabled),
    client_id: view.client_id,
    has_client_secret: Boolean(view.has_client_secret),
    scopes: Array.isArray(view.scopes) ? view.scopes : [],
    extra_config:
      view.extra_config && typeof view.extra_config === 'object' && !Array.isArray(view.extra_config)
        ? view.extra_config
        : {},
    created_at: view.created_at,
    updated_at: view.updated_at,
  };
}

function normalizeProviderParam(raw: string): CustomerOAuthProviderKey | null {
  const normalized = raw.trim().toLowerCase();
  if (ALLOWED_OAUTH_PROVIDERS.has(normalized as CustomerOAuthProviderKey)) {
    return normalized as CustomerOAuthProviderKey;
  }
  return null;
}

const upsertConfigSchema = z.object({
  allow_self_registration: z.boolean(),
  password_enabled: z.boolean(),
  otp_enabled: z.boolean(),
  require_email_verification: z.boolean(),
  allowed_redirect_origins: z
    .array(z.string().trim().min(1, 'El origen no puede estar vacío').max(255))
    .max(25, 'Puedes configurar como máximo 25 orígenes permitidos')
    .default([]),
  access_token_ttl_seconds: z.coerce
    .number()
    .int('El TTL del token de acceso debe ser un número entero')
    .min(60, 'El TTL del token de acceso debe ser al menos 60 segundos')
    .max(86_400, 'El TTL del token de acceso no puede superar 86.400 segundos (24 horas)'),
  refresh_token_ttl_days: z.coerce
    .number()
    .int('El TTL del token de refresco debe ser un número entero')
    .min(1, 'El TTL del token de refresco debe ser al menos 1 día')
    .max(365, 'El TTL del token de refresco no puede superar 365 días'),
});

const upsertProviderSchema = z.object({
  is_enabled: z.boolean(),
  client_id: z
    .string()
    .trim()
    .min(1, 'El Client ID es obligatorio')
    .max(512, 'El Client ID no puede superar 512 caracteres'),
  client_secret: z
    .string()
    .max(1024, 'El Client Secret no puede superar 1024 caracteres')
    .optional(),
  scopes: z
    .array(z.string().trim().min(1).max(128))
    .max(20, 'Máximo 20 scopes por proveedor')
    .optional()
    .default([]),
  extra_config: z.record(z.string(), z.unknown()).optional(),
});

const updateAccountBodySchema = z.object({
  is_active: z.boolean().optional(),
  full_name: z.string().trim().max(150, 'El nombre no puede superar 150 caracteres').optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const createAccountBodySchema = z.object({
  email: z
    .string()
    .trim()
    .email('Ingresa un correo electrónico válido.')
    .max(254, 'El correo electrónico no puede superar 254 caracteres.'),
  full_name: z.string().trim().max(150, 'El nombre no puede superar 150 caracteres.').optional(),
  crm_client_id: z.string().trim().optional(),
  send_activation_email: z.boolean().optional().default(false),
  generate_activation_link: z.boolean().optional().default(false),
  activation_origin: z.string().trim().max(255).optional(),
});

const issueActivationLinkBodySchema = z
  .object({
    send_email: z.boolean().optional().default(false),
    generate_link: z.boolean().optional().default(false),
    activation_origin: z.string().trim().max(255).optional(),
  })
  .refine((data) => data.send_email || data.generate_link, {
    message: 'Debes solicitar enviar correo o generar un enlace de activación.',
  });

export function resolveValidatedActivationOrigin(
  requestedOrigin: string | undefined,
  allowedOrigins: string[],
  allowLocalHttp = allowLocalhostHttpOrigins(),
): OriginValidationResult {
  if (allowedOrigins.length === 0) {
    return {
      ok: false,
      message:
        'Debes configurar al menos un origen permitido en "Orígenes de redirección" antes de generar enlaces de activación.',
    };
  }

  const trimmed = requestedOrigin?.trim();
  if (!trimmed) {
    return { ok: true, origin: allowedOrigins[0] };
  }

  const parsed = validateAllowedRedirectOrigin(trimmed, allowLocalHttp);
  if (!parsed.ok) {
    return parsed;
  }

  if (!allowedOrigins.includes(parsed.origin)) {
    return {
      ok: false,
      message:
        'El origen de activación seleccionado no pertenece a los orígenes permitidos del negocio.',
    };
  }

  return { ok: true, origin: parsed.origin };
}

async function resolveTenantBrandingForEmail(
  ctx: RequestContext & { roles?: string[]; tenantId?: string },
): Promise<{ tenantName: string; logoUrl: string | null }> {
  if (!isTenantAdmin(ctx.roles) || !ctx.tenantId) {
    return { tenantName: 'tu cuenta', logoUrl: null };
  }
  try {
    const tenant = await identityClient.getTenant(ctx.tenantId, { ctx });
    const branding = (tenant.config?.branding ?? {}) as Record<string, unknown>;
    const logoUrl = typeof branding.logo_url === 'string' ? branding.logo_url : null;
    const displayName =
      typeof branding.display_name === 'string' && branding.display_name.trim()
        ? branding.display_name.trim()
        : tenant.name;
    return { tenantName: displayName || 'tu cuenta', logoUrl };
  } catch {
    return { tenantName: 'tu cuenta', logoUrl: null };
  }
}

export const customerAuthRoutes = new Hono();

// GET /api/customer-auth/config
customerAuthRoutes.get('/config', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCustomerAuth(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permiso para ver la configuración de acceso de clientes.',
    );
  }
  const data = await identityClient.getCustomerAuthConfig(ctx);
  return c.json({ data });
});

// PUT /api/customer-auth/config
customerAuthRoutes.put('/config', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permiso para modificar la configuración de acceso de clientes.',
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = upsertConfigSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos de configuración inválidos.',
      },
      422,
    );
  }

  const normalizedOrigins: string[] = [];
  const allowLocalHttp = allowLocalhostHttpOrigins();
  for (const rawOrigin of parsed.data.allowed_redirect_origins) {
    const check = validateAllowedRedirectOrigin(rawOrigin, allowLocalHttp);
    if (!check.ok) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: check.message,
        },
        422,
      );
    }
    if (!normalizedOrigins.includes(check.origin)) {
      normalizedOrigins.push(check.origin);
    }
  }

  const updated = await identityClient.upsertCustomerAuthConfig(
    {
      ...parsed.data,
      allowed_redirect_origins: normalizedOrigins,
    },
    ctx,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.config.updated',
      resource_type: 'customer_auth_config',
      resource_id: updated.tenant_id,
      properties: {
        allow_self_registration: updated.allow_self_registration,
        password_enabled: updated.password_enabled,
        otp_enabled: updated.otp_enabled,
        require_email_verification: updated.require_email_verification,
        allowed_redirect_origins_count: updated.allowed_redirect_origins.length,
        access_token_ttl_seconds: updated.access_token_ttl_seconds,
        refresh_token_ttl_days: updated.refresh_token_ttl_days,
      },
    },
    ctx,
  );

  return c.json({ data: updated });
});

// GET /api/customer-auth/providers
customerAuthRoutes.get('/providers', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCustomerAuth(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permiso para ver los proveedores OAuth de clientes.',
    );
  }
  const providers = await identityClient.listCustomerAuthProviders(ctx);
  const sanitized = providers.map((p) =>
    sanitizeProviderAdminView(p as CustomerOAuthProviderAdminView & Record<string, unknown>),
  );
  return c.json({ data: sanitized });
});

// PUT /api/customer-auth/providers/:provider
customerAuthRoutes.put('/providers/:provider', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permiso para configurar proveedores OAuth de clientes.',
    );
  }

  const provider = normalizeProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Proveedor OAuth no soportado. Valores permitidos: google, facebook.',
      },
      422,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = upsertProviderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos del proveedor OAuth inválidos.',
      },
      422,
    );
  }

  const trimmedSecret = parsed.data.client_secret?.trim();
  const payload: UpsertCustomerOAuthProviderCommand = {
    is_enabled: parsed.data.is_enabled,
    client_id: parsed.data.client_id,
    scopes: parsed.data.scopes,
    ...(parsed.data.extra_config !== undefined ? { extra_config: parsed.data.extra_config } : {}),
    ...(trimmedSecret ? { client_secret: trimmedSecret } : {}),
  };

  const saved = await identityClient.upsertCustomerAuthProvider(provider, payload, ctx);
  const sanitized = sanitizeProviderAdminView(
    saved as CustomerOAuthProviderAdminView & Record<string, unknown>,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.provider.upserted',
      resource_type: 'customer_oauth_provider',
      resource_id: sanitized.id,
      properties: {
        provider: sanitized.provider,
        is_enabled: sanitized.is_enabled,
        rotated_secret: Boolean(trimmedSecret),
        scopes_count: sanitized.scopes.length,
      },
    },
    ctx,
  );

  return c.json({ data: sanitized });
});

// DELETE /api/customer-auth/providers/:provider
customerAuthRoutes.delete('/providers/:provider', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permiso para eliminar proveedores OAuth de clientes.',
    );
  }

  const provider = normalizeProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Proveedor OAuth no soportado. Valores permitidos: google, facebook.',
      },
      422,
    );
  }

  await identityClient.deleteCustomerAuthProvider(provider, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.provider.deleted',
      resource_type: 'customer_oauth_provider',
      properties: { provider },
    },
    ctx,
  );

  return c.json({ success: true });
});

// GET /api/customer-auth/accounts
customerAuthRoutes.get('/accounts', async (c) => {
  const ctx = getCtx(c);
  if (!canReadCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para consultar las cuentas de clientes.');
  }

  const query: AdminListCustomerAccountsQuery = {};
  const q = c.req.query('q')?.trim();
  if (q) {
    query.q = q.slice(0, 120);
  }

  const isActiveRaw = c.req.query('is_active');
  if (isActiveRaw !== undefined && isActiveRaw !== '') {
    if (isActiveRaw === 'true') {
      query.is_active = true;
    } else if (isActiveRaw === 'false') {
      query.is_active = false;
    } else {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'El filtro is_active debe ser true o false.',
        },
        422,
      );
    }
  }

  const crmClientId = c.req.query('crm_client_id')?.trim();
  if (crmClientId) {
    if (!isValidUuid(crmClientId)) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'El parámetro crm_client_id debe ser un UUID válido.',
        },
        422,
      );
    }
    query.crm_client_id = crmClientId;
  }

  const pageRaw = c.req.query('page');
  if (pageRaw !== undefined && pageRaw !== '') {
    const page = Number(pageRaw);
    if (!Number.isInteger(page) || page < 1) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'El parámetro page debe ser un entero positivo.',
        },
        422,
      );
    }
    query.page = page;
  }

  const limitRaw = c.req.query('limit');
  if (limitRaw !== undefined && limitRaw !== '') {
    const limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'El parámetro limit debe ser un entero entre 1 y 100.',
        },
        422,
      );
    }
    query.limit = limit;
  }

  const result = await identityClient.listCustomerAuthAccounts(query, ctx);
  return c.json({
    data: result.data,
    pagination: result.pagination,
  });
});

// POST /api/customer-auth/accounts
customerAuthRoutes.post('/accounts', async (c) => {
  c.header('Cache-Control', 'no-store');
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para crear cuentas de clientes.');
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = createAccountBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos inválidos para crear la cuenta.',
      },
      422,
    );
  }

  const {
    email,
    full_name,
    crm_client_id,
    send_activation_email,
    generate_activation_link,
    activation_origin,
  } = parsed.data;

  const trimmedCrmId = crm_client_id && crm_client_id.length > 0 ? crm_client_id : undefined;
  if (trimmedCrmId) {
    if (!isValidUuid(trimmedCrmId)) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'crm_client_id debe ser un UUID válido.',
        },
        422,
      );
    }

    if (!hasFeature(ctx.features, 'crm')) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message:
            'No se puede vincular una ficha de CRM porque el módulo CRM no está activo en este negocio.',
        },
        422,
      );
    }

    // Anti-IDOR: verify that the CRM client exists inside the caller's tenant
    try {
      await crmClient.getClient(trimmedCrmId, ctx);
    } catch (err) {
      if (err instanceof UpstreamApiError && err.status === 404) {
        return c.json(
          {
            success: false,
            code: 'CLIENT_NOT_FOUND',
            message: 'La ficha de CRM indicada no existe en este negocio.',
          },
          404,
        );
      }
      throw err;
    }
  }

  if (send_activation_email) {
    if (!hasFeature(ctx.features, 'notifications')) {
      return moduleDisabledResponse(c, 'notifications');
    }
    if (!canSendNotifications(ctx.roles)) {
      return forbiddenResponse(
        c,
        'No tienes permiso para enviar correos de activación (se requiere notifications:send).',
      );
    }
  }

  const wantsActivation = send_activation_email || generate_activation_link;
  let validatedOrigin: string | undefined;
  if (wantsActivation) {
    const authCfg = await identityClient.getCustomerAuthConfig(ctx);
    const originCheck = resolveValidatedActivationOrigin(
      activation_origin,
      authCfg.allowed_redirect_origins,
    );
    if (!originCheck.ok) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: originCheck.message,
        },
        422,
      );
    }
    validatedOrigin = originCheck.origin;
  }

  const created = await identityClient.createCustomerAuthAccount(
    {
      email,
      ...(full_name ? { full_name } : {}),
      ...(trimmedCrmId ? { crm_client_id: trimmedCrmId } : {}),
      mark_email_verified: true,
      issue_activation_token: wantsActivation,
    },
    ctx,
  );

  let emailSent = false;
  let emailWarning: string | null = null;
  let returnedActivationUrl: string | undefined;
  const expiresAt = created.activation?.expires_at;

  if (wantsActivation && created.activation && validatedOrigin) {
    const activationUrl = buildCustomerActivationUrl(
      validatedOrigin,
      created.activation.token,
      created.account.email,
    );

    if (send_activation_email) {
      const branding = await resolveTenantBrandingForEmail(ctx);
      const dispatch = await dispatchCustomerActivationEmail(
        {
          to: created.account.email,
          accountId: created.account.id,
          tenantName: branding.tenantName,
          logoUrl: branding.logoUrl,
          customerName: created.account.full_name,
          activationUrl,
          expiresAt: created.activation.expires_at,
        },
        ctx,
      );
      emailSent = dispatch.sent;
      emailWarning = dispatch.warning;
    }

    // Expose link if explicitly requested OR as a copyable WhatsApp fallback when email failed
    if (generate_activation_link || (send_activation_email && !emailSent)) {
      returnedActivationUrl = activationUrl;
    }
  }

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.account.created',
      resource_type: 'customer_account',
      resource_id: created.account.id,
      properties: {
        has_crm_link: Boolean(created.account.crm_client_id),
        issued_activation_token: wantsActivation,
        email_sent: emailSent,
        generated_link: Boolean(returnedActivationUrl),
      },
    },
    ctx,
  );

  return c.json(
    {
      data: {
        account: created.account,
        email_sent: emailSent,
        email_warning: emailWarning,
        ...(returnedActivationUrl ? { activation_url: returnedActivationUrl } : {}),
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      },
    },
    201,
  );
});

// POST /api/customer-auth/accounts/:id/activation-link
customerAuthRoutes.post('/accounts/:id/activation-link', async (c) => {
  c.header('Cache-Control', 'no-store');
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para emitir enlaces de activación.');
  }

  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El ID de cuenta de cliente debe ser un UUID válido.',
      },
      422,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = issueActivationLinkBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos inválidos para generar activación.',
      },
      422,
    );
  }

  const { send_email, generate_link, activation_origin } = parsed.data;

  if (send_email) {
    if (!hasFeature(ctx.features, 'notifications')) {
      return moduleDisabledResponse(c, 'notifications');
    }
    if (!canSendNotifications(ctx.roles)) {
      return forbiddenResponse(
        c,
        'No tienes permiso para enviar correos de activación (se requiere notifications:send).',
      );
    }
  }

  const authCfg = await identityClient.getCustomerAuthConfig(ctx);
  const originCheck = resolveValidatedActivationOrigin(
    activation_origin,
    authCfg.allowed_redirect_origins,
  );
  if (!originCheck.ok) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: originCheck.message,
      },
      422,
    );
  }

  const issued = await identityClient.issueCustomerAuthActivationToken(id, ctx);
  const activationUrl = buildCustomerActivationUrl(
    originCheck.origin,
    issued.token,
    issued.email,
  );

  let emailSent = false;
  let emailWarning: string | null = null;
  if (send_email) {
    const branding = await resolveTenantBrandingForEmail(ctx);
    const dispatch = await dispatchCustomerActivationEmail(
      {
        to: issued.email,
        accountId: id,
        tenantName: branding.tenantName,
        logoUrl: branding.logoUrl,
        customerName: issued.full_name,
        activationUrl,
        expiresAt: issued.expires_at,
      },
      ctx,
    );
    emailSent = dispatch.sent;
    emailWarning = dispatch.warning;
  }

  const returnedActivationUrl =
    generate_link || (send_email && !emailSent) ? activationUrl : undefined;

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.account.activation_issued',
      resource_type: 'customer_account',
      resource_id: id,
      properties: {
        email_sent: emailSent,
        generated_link: Boolean(returnedActivationUrl),
      },
    },
    ctx,
  );

  return c.json({
    data: {
      email_sent: emailSent,
      email_warning: emailWarning,
      ...(returnedActivationUrl ? { activation_url: returnedActivationUrl } : {}),
      expires_at: issued.expires_at,
    },
  });
});

// PATCH /api/customer-auth/accounts/:id
customerAuthRoutes.patch('/accounts/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para modificar cuentas de clientes.');
  }

  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El ID de cuenta de cliente debe ser un UUID válido.',
      },
      422,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El cuerpo de la solicitud es inválido.',
      },
      422,
    );
  }

  const bodyObj = rawBody as Record<string, unknown>;
  const parsed = updateAccountBodySchema.safeParse(bodyObj);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos de actualización inválidos.',
      },
      422,
    );
  }

  const cmd: AdminUpdateCustomerAccountCommand = {};
  if (parsed.data.is_active !== undefined) {
    cmd.is_active = parsed.data.is_active;
  }
  if (parsed.data.full_name !== undefined) {
    cmd.full_name = parsed.data.full_name;
  }
  if (parsed.data.metadata !== undefined) {
    cmd.metadata = parsed.data.metadata;
  }

  // Explicit tri-state for crm_client_id:
  // - absent (`undefined`): leave unchanged (do not include key)
  // - `null`: unlink CRM client
  // - valid UUID string: link CRM client
  // - anything else: 422
  if (Object.prototype.hasOwnProperty.call(bodyObj, 'crm_client_id')) {
    const rawCrmId = bodyObj.crm_client_id;
    if (rawCrmId === null) {
      cmd.crm_client_id = null;
    } else if (typeof rawCrmId === 'string' && isValidUuid(rawCrmId.trim())) {
      cmd.crm_client_id = rawCrmId.trim();
    } else if (rawCrmId !== undefined) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'crm_client_id debe ser un UUID válido o null para desvincular.',
        },
        422,
      );
    }
  }

  if (Object.keys(cmd).length === 0) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Debes enviar al menos un campo para actualizar la cuenta.',
      },
      422,
    );
  }

  const updated = await identityClient.updateCustomerAuthAccount(id, cmd, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.account.updated',
      resource_type: 'customer_account',
      resource_id: updated.id,
      properties: {
        ...(cmd.is_active !== undefined ? { is_active: cmd.is_active } : {}),
        ...(Object.prototype.hasOwnProperty.call(cmd, 'crm_client_id')
          ? { crm_client_id: cmd.crm_client_id }
          : {}),
      },
    },
    ctx,
  );

  return c.json({ data: updated });
});

// POST /api/customer-auth/accounts/:id/revoke-sessions
customerAuthRoutes.post('/accounts/:id/revoke-sessions', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para revocar sesiones de clientes.');
  }

  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El ID de cuenta de cliente debe ser un UUID válido.',
      },
      422,
    );
  }

  const result = await identityClient.revokeCustomerAuthAccountSessions(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.account.sessions_revoked',
      resource_type: 'customer_account',
      resource_id: id,
      properties: {
        revoked_sessions: result.revoked_sessions,
      },
    },
    ctx,
  );

  return c.json({ data: result });
});

// DELETE /api/customer-auth/accounts/:id
customerAuthRoutes.delete('/accounts/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteCustomerAuth(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permiso para eliminar cuentas de clientes.');
  }

  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'El ID de cuenta de cliente debe ser un UUID válido.',
      },
      422,
    );
  }

  await identityClient.deleteCustomerAuthAccount(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'customer_auth.account.deleted',
      resource_type: 'customer_account',
      resource_id: id,
    },
    ctx,
  );

  return c.json({ success: true });
});
