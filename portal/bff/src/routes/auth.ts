import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { canViewAsTarget, isPlatformAdmin, isTenantAdmin } from '../auth/permissions.js';
import {
  clearSessionViewAs,
  createSession,
  CustomerActorForbiddenError,
  SessionRefreshTransientError,
  deleteSession,
  forceRefreshSession,
  getValidSession,
  isCustomerActorToken,
  setSessionViewAs,
  switchSessionTenant,
  updateSessionUserFlag,
  type BffSession,
  type SessionUser,
  type ViewAsState,
} from '../auth/sessionStore.js';
import { authClient } from '../clients/authClient.js';
import { identityClient } from '../clients/identityClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import { config, parseAllowedOrigins } from '../config.js';
import {
  customerActorForbiddenResponse,
  readOnlyViewAsResponse,
  sessionRefreshTransientResponse,
} from '../middleware/auth.js';
import { dispatchPasswordResetEmail } from '../notifications/passwordResetEmail.js';

const IS_HTTPS = config.BFF_PUBLIC_URL.startsWith('https://');
const ALLOWED_ORIGINS = parseAllowedOrigins(config.CORS_ORIGIN);

const maxPasswordUtf8Bytes = (value: string) => Buffer.byteLength(value, 'utf8') <= 128;

const loginSchema = z.object({
  email: z.string().trim().email('Ingresa un correo electrónico válido'),
  password: z
    .string()
    .min(1, 'Ingresa tu contraseña')
    .refine(maxPasswordUtf8Bytes, 'La contraseña excede el límite permitido de 128 bytes'),
  tenant_slug: z.string().trim().max(100).optional(),
});

const changePasswordSchema = z.object({
  current_password: z
    .string()
    .min(1, 'Ingresa tu contraseña actual')
    .refine(maxPasswordUtf8Bytes, 'La contraseña excede el límite permitido de 128 bytes'),
  new_password: z
    .string()
    .min(8, 'La nueva contraseña debe tener al menos 8 caracteres')
    .refine(maxPasswordUtf8Bytes, 'La nueva contraseña excede el límite permitido de 128 bytes'),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Ingresa un correo electrónico válido'),
  tenant_slug: z.string().trim().max(100).optional(),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'El enlace de recuperación es inválido o incompleto').max(512),
  new_password: z
    .string()
    .min(8, 'La nueva contraseña debe tener al menos 8 caracteres')
    .refine(maxPasswordUtf8Bytes, 'La nueva contraseña excede el límite permitido de 128 bytes'),
});

const UNIFORM_FORGOT_PASSWORD_MESSAGE =
  'Si el correo está registrado en una cuenta activa, recibirás un enlace para restablecer tu contraseña en los próximos minutos.';

const viewAsSchema = z.object({
  user_id: z.string().uuid('user_id debe ser un UUID válido'),
});

export function buildAuthMePayload(session: BffSession) {
  const activeViewAs = session.viewAs ?? null;
  const effectiveUser: SessionUser = activeViewAs
    ? {
        ...session.user,
        id: activeViewAs.userId,
        email: activeViewAs.email,
        name: activeViewAs.fullName,
        roles: activeViewAs.roles,
        must_change_password: false,
      }
    : session.user;

  return {
    authenticated: true as const,
    user: effectiveUser,
    viewAs: activeViewAs
      ? {
          active: true as const,
          targetUser: {
            id: activeViewAs.userId,
            email: activeViewAs.email,
            fullName: activeViewAs.fullName,
            roles: activeViewAs.roles,
          },
          startedAt: activeViewAs.startedAt,
        }
      : null,
    realUser: activeViewAs
      ? {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name,
          roles: session.user.roles,
        }
      : null,
    expiresAt: new Date(session.expiresAt).toISOString(),
  };
}

function emitViewAsAuditEvent(
  eventName: 'auth.view_as.started' | 'auth.view_as.stopped',
  session: BffSession,
  target: ViewAsState,
  extraProperties?: Record<string, unknown>,
) {
  telemetryClient.emitAuditEventAsync(
    {
      event_name: eventName,
      resource_type: 'user',
      resource_id: target.userId,
      properties: {
        target_user_id: target.userId,
        target_email: target.email,
        target_roles: target.roles,
        ...(extraProperties ?? {}),
      },
    },
    {
      authorization: `Bearer ${session.accessToken}`,
      actorId: session.user.id,
      tenantId: session.user.tenant_id ?? undefined,
      roles: session.user.roles,
      authMethod: 'session',
    },
  );
}

export const authRoutes = new Hono();

// POST /auth/login — Native Auth login against identity-api, sets HttpOnly session cookie
authRoutes.post('/login', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para iniciar sesión.',
      },
      403,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos de acceso inválidos.',
      },
      400,
    );
  }

  const forwardedFor = c.req.header('X-Forwarded-For') ?? c.req.header('X-Real-IP');
  const userAgent = c.req.header('User-Agent');

  const result = await authClient.login(
    {
      email: parsed.data.email,
      password: parsed.data.password,
      ...(parsed.data.tenant_slug ? { tenant_slug: parsed.data.tenant_slug } : {}),
    },
    { forwardedFor, userAgent },
  );

  if (result.kind === 'tenant_selection_required') {
    return c.json(
      {
        success: false,
        code: 'TENANT_SELECTION_REQUIRED',
        message: 'Tu cuenta pertenece a más de una organización. Selecciona con cuál ingresar.',
        tenants: result.tenants,
      },
      409,
    );
  }

  if (result.kind === 'rate_limited') {
    c.header('Retry-After', String(result.retryAfterSecs));
    return c.json(
      {
        success: false,
        code: 'RATE_LIMITED',
        message: result.message,
        retry_after_secs: result.retryAfterSecs,
      },
      429,
    );
  }

  if (result.kind === 'unauthorized') {
    return c.json(
      {
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: result.message,
      },
      401,
    );
  }

  if (result.kind === 'error') {
    return c.json(
      {
        success: false,
        code: 'AUTH_SERVICE_ERROR',
        message: result.message,
      },
      result.status >= 400 && result.status <= 599 ? (result.status as 502) : 502,
    );
  }

  if (isCustomerActorToken(result.data.access_token)) {
    return customerActorForbiddenResponse(c);
  }

  // Rotate any previous BFF session ID to prevent session fixation
  const previousSessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  if (previousSessionId) {
    const oldSession = await deleteSession(previousSessionId);
    if (oldSession?.refreshToken) {
      await authClient.logout(oldSession.refreshToken);
    }
  }

  const session = await createSession(result.data);

  setCookie(c, config.SESSION_COOKIE_NAME, session.id, {
    httpOnly: true,
    secure: IS_HTTPS,
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 8, // 8 hours
  });

  return c.json(buildAuthMePayload(session));
});

// POST /auth/refresh — Forces an immediate refresh against identity-api to pick up live tenant_status/features
authRoutes.post('/refresh', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para actualizar sesión.',
      },
      403,
    );
  }

  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let refreshed;
  try {
    refreshed = await forceRefreshSession(sessionId);
  } catch (err) {
    if (err instanceof CustomerActorForbiddenError) {
      deleteCookie(c, config.SESSION_COOKIE_NAME, { path: '/', secure: IS_HTTPS });
      return customerActorForbiddenResponse(c);
    }
    if (err instanceof SessionRefreshTransientError) {
      return sessionRefreshTransientResponse(c, err);
    }
    throw err;
  }

  if (!refreshed) {
    deleteCookie(c, config.SESSION_COOKIE_NAME, { path: '/', secure: IS_HTTPS });
    return c.json({ authenticated: false, user: null }, 401);
  }

  return c.json(buildAuthMePayload(refreshed));
});

// GET /auth/me — Returns current authenticated user profile (auto-refreshes token if needed)
authRoutes.get('/me', async (c) => {
  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let session;
  try {
    session = await getValidSession(sessionId);
  } catch (err) {
    if (err instanceof CustomerActorForbiddenError) {
      deleteCookie(c, config.SESSION_COOKIE_NAME, { path: '/', secure: IS_HTTPS });
      return customerActorForbiddenResponse(c);
    }
    if (err instanceof SessionRefreshTransientError) {
      return sessionRefreshTransientResponse(c, err);
    }
    throw err;
  }

  if (!session) {
    deleteCookie(c, config.SESSION_COOKIE_NAME, { path: '/', secure: IS_HTTPS });
    return c.json({ authenticated: false, user: null }, 200);
  }

  return c.json(buildAuthMePayload(session));
});

// POST /auth/logout — Revokes refresh token in identity-api and destroys BFF session
authRoutes.post('/logout', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para cerrar sesión.',
      },
      403,
    );
  }
  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  const removed = await deleteSession(sessionId);
  deleteCookie(c, config.SESSION_COOKIE_NAME, { path: '/', secure: IS_HTTPS });

  if (removed?.viewAs) {
    emitViewAsAuditEvent('auth.view_as.stopped', removed, removed.viewAs, {
      reason: 'logout',
    });
  }

  if (removed?.refreshToken) {
    await authClient.logout(removed.refreshToken);
  }

  return c.json({
    success: true,
  });
});

// POST /auth/change-password — Changes password for authenticated session user
authRoutes.post('/change-password', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para cambiar contraseña.',
      },
      403,
    );
  }
  const headerAuth = c.req.header('Authorization');
  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let authorization: string | undefined;
  let currentRefreshToken: string | undefined;

  if (headerAuth?.startsWith('Bearer ')) {
    authorization = headerAuth;
  } else {
    let session;
    try {
      session = await getValidSession(sessionId);
    } catch (err) {
      if (err instanceof SessionRefreshTransientError) {
        return sessionRefreshTransientResponse(c, err);
      }
      throw err;
    }
    if (!session) {
      return c.json(
        {
          success: false,
          code: 'UNAUTHENTICATED',
          message: 'Sesión expirada o no autenticada.',
        },
        401,
      );
    }
    if (session.viewAs) {
      return readOnlyViewAsResponse(c, session.viewAs.fullName);
    }
    authorization = `Bearer ${session.accessToken}`;
    currentRefreshToken = session.refreshToken;
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos inválidos.',
      },
      400,
    );
  }

  const res = await authClient.changePassword(authorization, {
    ...parsed.data,
    ...(currentRefreshToken ? { current_refresh_token: currentRefreshToken } : {}),
  });
  if (!res.ok) {
    return c.json(
      {
        success: false,
        code: res.status === 401 ? 'INVALID_CURRENT_PASSWORD' : 'CHANGE_PASSWORD_FAILED',
        message: res.message,
      },
      (res.status >= 400 && res.status <= 599 ? res.status : 502) as 400,
    );
  }

  await updateSessionUserFlag(sessionId, false);
  return c.json({
    success: true,
    message: res.message,
  });
});

const switchTenantSchema = z.object({
  target_tenant_id: z
    .string()
    .uuid('target_tenant_id debe ser un UUID válido')
    .nullable(),
});

// POST /auth/switch-tenant — Allows platform:admin to operate in another active tenant or return home
authRoutes.post('/switch-tenant', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido.',
      },
      403,
    );
  }

  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let session;
  try {
    session = await getValidSession(sessionId);
  } catch (err) {
    if (err instanceof SessionRefreshTransientError) {
      return sessionRefreshTransientResponse(c, err);
    }
    throw err;
  }
  if (!session) {
    return c.json(
      {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Sesión expirada o no autenticada.',
      },
      401,
    );
  }

  if (!isPlatformAdmin(session.user.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Solo un administrador de plataforma puede operar en otros negocios.',
      },
      403,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = switchTenantSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'target_tenant_id inválido.',
      },
      422,
    );
  }

  const previousViewAs = session.viewAs ?? null;
  const result = await switchSessionTenant(session, parsed.data.target_tenant_id);
  if (!result.ok) {
    return c.json(
      {
        success: false,
        code: 'SWITCH_TENANT_FAILED',
        message: result.message,
      },
      (result.status >= 400 && result.status <= 599 ? result.status : 502) as 400,
    );
  }

  const updated = result.session;
  if (previousViewAs) {
    emitViewAsAuditEvent('auth.view_as.stopped', session, previousViewAs, {
      reason: 'switch_tenant',
    });
  }
  const isImpersonating = Boolean(updated.impersonatingTenant);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: isImpersonating ? 'platform.tenant.switched' : 'platform.tenant.switch_exited',
      resource_type: 'tenant',
      resource_id: updated.user.tenant_id ?? undefined,
      properties: {
        home_tenant_id: updated.homeTenantId ?? null,
        target_tenant_id: updated.user.tenant_id,
        target_tenant_slug: updated.impersonatingTenant?.slug ?? null,
      },
    },
    {
      authorization: `Bearer ${updated.accessToken}`,
      actorId: updated.user.id,
      tenantId: updated.user.tenant_id ?? undefined,
      roles: updated.user.roles,
      authMethod: 'session',
    },
  );

  return c.json(buildAuthMePayload(updated));
});

// POST /auth/view-as — Activates server-side read-only preview as another active user in the current tenant
authRoutes.post('/view-as', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido.',
      },
      403,
    );
  }

  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let session;
  try {
    session = await getValidSession(sessionId);
  } catch (err) {
    if (err instanceof SessionRefreshTransientError) {
      return sessionRefreshTransientResponse(c, err);
    }
    throw err;
  }
  if (!session) {
    return c.json(
      {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Sesión expirada o no autenticada.',
      },
      401,
    );
  }

  // Always authorize strictly against the real authenticated admin
  if (!isTenantAdmin(session.user.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Solo un administrador puede activar el modo de vista previa.',
      },
      403,
    );
  }

  if (
    session.user.tenant_status?.toUpperCase() === 'SUSPENDED' &&
    !isPlatformAdmin(session.user.roles)
  ) {
    return c.json(
      {
        success: false,
        code: 'TENANT_SUSPENDED_BILLING_ONLY',
        message:
          'Tu cuenta se encuentra suspendida por pago pendiente. Regulariza tu suscripción en Mi Plan para reactivar el acceso.',
      },
      403,
    );
  }

  // Prevent chained viewAs sessions so audit trails never drop a stop event
  if (session.viewAs) {
    return c.json(
      {
        success: false,
        code: 'VIEW_AS_ALREADY_ACTIVE',
        message:
          'Ya tienes una vista previa activa. Sal de la vista previa actual antes de ver como otro usuario.',
      },
      409,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = viewAsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'user_id inválido.',
      },
      422,
    );
  }

  if (parsed.data.user_id === session.user.id) {
    return c.json(
      {
        success: false,
        code: 'VIEW_AS_SELF_FORBIDDEN',
        message: 'No puedes previsualizar tu propia cuenta.',
      },
      422,
    );
  }

  // Query real tenant users from identity-api under RLS using the real admin's Bearer JWT
  const tenantUsers = await identityClient.listUsers({
    authorization: `Bearer ${session.accessToken}`,
    actorId: session.user.id,
    tenantId: session.user.tenant_id ?? undefined,
    roles: session.user.roles,
    authMethod: 'session',
  });

  const target = tenantUsers.find((u) => u.id === parsed.data.user_id);
  if (!target) {
    return c.json(
      {
        success: false,
        code: 'NOT_FOUND',
        message: 'El usuario indicado no pertenece al negocio activo o no existe.',
      },
      404,
    );
  }

  const check = canViewAsTarget(session.user.roles, session.user.id, {
    id: target.id,
    roles: target.roles,
    is_active: target.is_active,
  });
  if (!check.ok) {
    return c.json(
      {
        success: false,
        code: check.code,
        message: check.message,
      },
      check.status,
    );
  }

  const nextViewAs: ViewAsState = {
    userId: target.id,
    email: target.email,
    fullName: target.full_name || target.email,
    roles: [...target.roles],
    startedAt: new Date().toISOString(),
  };

  const updated = await setSessionViewAs(session.id, nextViewAs);
  if (!updated) {
    return c.json(
      {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Sesión expirada o no autenticada.',
      },
      401,
    );
  }

  emitViewAsAuditEvent('auth.view_as.started', updated, nextViewAs);
  return c.json(buildAuthMePayload(updated));
});

// DELETE /auth/view-as — Exits read-only preview and restores real admin context
authRoutes.delete('/view-as', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido.',
      },
      403,
    );
  }

  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let session;
  try {
    session = await getValidSession(sessionId);
  } catch (err) {
    if (err instanceof SessionRefreshTransientError) {
      return sessionRefreshTransientResponse(c, err);
    }
    throw err;
  }
  if (!session) {
    return c.json(
      {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Sesión expirada o no autenticada.',
      },
      401,
    );
  }

  const { session: updated, previousViewAs } = await clearSessionViewAs(session.id);
  if (!updated) {
    return c.json(
      {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Sesión expirada o no autenticada.',
      },
      401,
    );
  }

  if (previousViewAs) {
    emitViewAsAuditEvent('auth.view_as.stopped', updated, previousViewAs, {
      reason: 'manual_exit',
    });
  }

  return c.json(buildAuthMePayload(updated));
});

// POST /auth/forgot-password — Public, anti-enumeration password reset request
authRoutes.post('/forgot-password', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para solicitar recuperación de contraseña.',
      },
      403,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = forgotPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Ingresa un correo electrónico válido.',
      },
      400,
    );
  }

  const apiKey = config.PLATFORM_ADMIN_API_KEY?.trim();
  if (!apiKey) {
    console.warn('[password-reset] PLATFORM_ADMIN_API_KEY is not configured in BFF.');
    return c.json({
      success: true,
      message: UNIFORM_FORGOT_PASSWORD_MESSAGE,
    });
  }

  const forwardedFor = c.req.header('X-Forwarded-For') ?? c.req.header('X-Real-IP');
  const userAgent = c.req.header('User-Agent');

  const result = await authClient.requestPasswordReset(
    apiKey,
    {
      email: parsed.data.email,
      ...(parsed.data.tenant_slug ? { tenant_slug: parsed.data.tenant_slug } : {}),
    },
    { forwardedFor, userAgent },
  );

  if (result.kind === 'rate_limited') {
    c.header('Retry-After', String(result.retryAfterSecs));
    return c.json(
      {
        success: false,
        code: 'RATE_LIMITED',
        message: result.message,
        retry_after_secs: result.retryAfterSecs,
      },
      429,
    );
  }

  if (result.kind === 'ok' && result.tokens.length > 0) {
    await dispatchPasswordResetEmail(result.tokens);
  } else if (result.kind === 'error') {
    console.warn(
      `[password-reset] identity-api returned status ${result.status} during reset request.`,
    );
  }

  // Strict anti-enumeration: always return the exact same 200 OK payload
  return c.json({
    success: true,
    message: UNIFORM_FORGOT_PASSWORD_MESSAGE,
  });
});

// POST /auth/reset-password — Public, rate-limited single-use password reset completion
authRoutes.post('/reset-password', async (c) => {
  const origin = c.req.header('Origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Origen no permitido para restablecer la contraseña.',
      },
      403,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = resetPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Datos inválidos para restablecer contraseña.',
      },
      400,
    );
  }

  const forwardedFor = c.req.header('X-Forwarded-For') ?? c.req.header('X-Real-IP');
  const userAgent = c.req.header('User-Agent');

  const result = await authClient.resetPassword(
    {
      token: parsed.data.token,
      new_password: parsed.data.new_password,
    },
    { forwardedFor, userAgent },
  );

  if (result.kind === 'rate_limited') {
    c.header('Retry-After', String(result.retryAfterSecs));
    return c.json(
      {
        success: false,
        code: 'RATE_LIMITED',
        message: result.message,
        retry_after_secs: result.retryAfterSecs,
      },
      429,
    );
  }

  if (result.kind === 'invalid_token') {
    return c.json(
      {
        success: false,
        code: 'INVALID_RESET_TOKEN',
        message: result.message,
      },
      401,
    );
  }

  if (result.kind === 'validation_error') {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: result.message,
      },
      422,
    );
  }

  if (result.kind === 'error') {
    return c.json(
      {
        success: false,
        code: 'AUTH_SERVICE_ERROR',
        message: result.message,
      },
      (result.status >= 400 && result.status <= 599 ? result.status : 502) as 502,
    );
  }

  return c.json({
    success: true,
    message: result.message,
  });
});
