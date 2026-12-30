import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  CustomerActorForbiddenError,
  SessionRefreshTransientError,
  decodeJwtPayload,
  deleteSession,
  extractActorTypeFromClaims,
  extractFeaturesFromClaims,
  extractRolesFromClaims,
  extractTenantStatusFromClaims,
  getValidSession,
  type ViewAsState,
} from '../auth/sessionStore.js';
import { isPlatformAdmin } from '../auth/permissions.js';
import type { RequestContext } from '../clients/http.js';
import { config } from '../config.js';

export interface AuthVariables {
  authorization?: string;
  actorId?: string;
  realActorId?: string;
  tenantId?: string;
  tenantStatus?: string;
  roles?: string[];
  realRoles?: string[];
  viewAs?: ViewAsState | null;
  features?: string[];
  requestId?: string;
  authMethod?: 'session' | 'bearer';
}

/**
 * Minimal explicit allowlist of read-only `POST` endpoints under `/api/*` permitted
 * while a server-side `viewAs` preview session is active (Criteria search endpoints).
 * Every other POST, PUT, PATCH, and DELETE under `/api/*` is rejected with 403 `READ_ONLY_VIEW_AS`.
 */
export const READ_ONLY_POST_ALLOWLIST = new Set<string>([
  '/api/clients/search',
  '/api/items/search',
  '/api/notifications/deliveries/search',
  '/api/notifications/templates/preview',
  '/api/offers/search',
  '/api/offers/evaluate',
  '/api/inventory/stock/search',
  '/api/inventory/movements/search',
  '/api/inventory/stock/batch',
]);

export function readOnlyViewAsResponse(c: Context, targetFullName: string) {
  return c.json(
    {
      success: false,
      code: 'READ_ONLY_VIEW_AS',
      message: `Modo solo lectura activo (Viendo como ${targetFullName}). Sal de la vista previa para realizar cambios.`,
    },
    403,
  );
}

/**
 * Centralized middleware for `/api/*` mounted right after `requireAuth`.
 * Blocks every mutating HTTP verb (POST/PUT/PATCH/DELETE) while `viewAs` is active,
 * except the minimal `READ_ONLY_POST_ALLOWLIST` of pure search POST endpoints.
 */
export async function enforceReadOnlyViewAs(c: Context, next: Next) {
  const viewAs = c.get('viewAs') as ViewAsState | null | undefined;
  if (!viewAs) {
    return next();
  }

  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const normalizedPath = c.req.path.replace(/\/+$/, '') || '/';
  if (method === 'POST' && READ_ONLY_POST_ALLOWLIST.has(normalizedPath)) {
    return next();
  }

  return readOnlyViewAsResponse(c, viewAs.fullName);
}

/**
 * Determines whether a request under `/api/*` is allowed while the tenant is `SUSPENDED`
 * (billing-only recovery mode for `tenant:admin`).
 */
export function isAllowedForSuspendedTenant(method: string, path: string): boolean {
  const normalizedPath = path.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/api/my-plan' || normalizedPath.startsWith('/api/my-plan/')) {
    return true;
  }
  if (method.toUpperCase() === 'GET' && normalizedPath === '/api/settings') {
    return true;
  }
  return false;
}

function suspendedBillingOnlyResponse(c: Context) {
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

export function customerActorForbiddenResponse(c: Context) {
  return c.json(
    {
      success: false,
      code: 'CUSTOMER_ACTOR_FORBIDDEN',
      message: 'Las cuentas de clientes (B2C) no tienen acceso al portal administrativo.',
    },
    403,
  );
}

export function sessionRefreshTransientResponse(
  c: Context,
  err: SessionRefreshTransientError,
) {
  return c.json(
    {
      success: false,
      code: err.code,
      message: err.message,
    },
    (err.status === 429 ? 429 : 503) as 429 | 503,
  );
}

/**
 * Production BFF authentication middleware for `/api/*`.
 * - Accepts a valid HttpOnly session cookie (auto-refreshing expired native RS256 access tokens)
 *   OR an explicit `Authorization: Bearer <jwt>` header.
 * - Rejects B2C customer tokens (`actor_type === 'customer'`) with HTTP 403.
 * - Extracts `actorId`, `tenantId`, `roles`, and `authMethod` onto the Hono request context.
 * - Rejects unauthenticated browser requests with HTTP 401.
 */
export async function requireAuth(c: Context, next: Next) {
  const headerAuth = c.req.header('Authorization');
  if (headerAuth?.startsWith('Bearer ')) {
    const rawToken = headerAuth.slice('Bearer '.length).trim();
    const segments = rawToken.split('.');
    const base64UrlRegex = /^[A-Za-z0-9_-]+$/;
    if (
      segments.length !== 3 ||
      !segments.every((seg) => seg.length > 0 && base64UrlRegex.test(seg))
    ) {
      return c.json(
        {
          success: false,
          code: 'UNAUTHENTICATED',
          message: 'Token Bearer con formato inválido.',
        },
        401,
      );
    }
    const claims = decodeJwtPayload(rawToken);
    if (typeof claims.sub !== 'string' || claims.sub.trim().length === 0) {
      return c.json(
        {
          success: false,
          code: 'UNAUTHENTICATED',
          message: 'Token Bearer inválido o sin identificador de sujeto.',
        },
        401,
      );
    }
    if (extractActorTypeFromClaims(claims) === 'customer') {
      return customerActorForbiddenResponse(c);
    }
    c.set('authorization', headerAuth);
    c.set('authMethod', 'bearer');
    c.set('actorId', claims.sub);
    if (typeof claims.tenant_id === 'string' && claims.tenant_id) {
      c.set('tenantId', claims.tenant_id);
    }
    const roles = extractRolesFromClaims(claims);
    c.set('roles', roles);
    const features = extractFeaturesFromClaims(claims);
    if (features !== undefined) {
      c.set('features', features);
    }
    const tenantStatus = extractTenantStatusFromClaims(claims) ?? 'ACTIVE';
    c.set('tenantStatus', tenantStatus);
    if (
      tenantStatus === 'SUSPENDED' &&
      !isPlatformAdmin(roles) &&
      !isAllowedForSuspendedTenant(c.req.method, c.req.path)
    ) {
      return suspendedBillingOnlyResponse(c);
    }
    return next();
  }

  const sessionId = getCookie(c, config.SESSION_COOKIE_NAME);
  let session;
  try {
    session = await getValidSession(sessionId);
  } catch (err) {
    if (err instanceof CustomerActorForbiddenError) {
      return customerActorForbiddenResponse(c);
    }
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
        message: 'Sesión expirada o no autenticada. Inicia sesión nuevamente.',
      },
      401,
    );
  }

  const accessClaims = decodeJwtPayload(session.accessToken);
  if (extractActorTypeFromClaims(accessClaims) === 'customer') {
    await deleteSession(sessionId);
    return customerActorForbiddenResponse(c);
  }

  c.set('authorization', `Bearer ${session.accessToken}`);
  c.set('authMethod', 'session');
  if (session.user.id) {
    c.set('actorId', session.user.id);
    c.set('realActorId', session.user.id);
  }
  if (session.user.tenant_id) {
    c.set('tenantId', session.user.tenant_id);
  }
  const activeViewAs = session.viewAs ?? null;
  const effectiveRoles = activeViewAs ? activeViewAs.roles : session.user.roles;
  c.set('realRoles', session.user.roles);
  c.set('viewAs', activeViewAs);
  c.set('roles', effectiveRoles);
  const sessionFeatures = session.user.features ?? extractFeaturesFromClaims(accessClaims);
  if (sessionFeatures !== undefined) {
    c.set('features', sessionFeatures);
  }
  const tenantStatus =
    session.user.tenant_status?.toUpperCase() ??
    extractTenantStatusFromClaims(accessClaims) ??
    'ACTIVE';
  c.set('tenantStatus', tenantStatus);

  if (
    tenantStatus === 'SUSPENDED' &&
    !isPlatformAdmin(effectiveRoles) &&
    !isAllowedForSuspendedTenant(c.req.method, c.req.path)
  ) {
    return suspendedBillingOnlyResponse(c);
  }
  return next();
}

export function getAuthRequestContext(c: Context): RequestContext {
  const fromMiddleware = c.get('authorization') as string | undefined;
  const authorization = fromMiddleware ?? c.req.header('Authorization');
  const requestId = (c.get('requestId') as string | undefined) ?? c.req.header('X-Request-Id');
  const actorId = c.get('actorId') as string | undefined;
  const tenantId = c.get('tenantId') as string | undefined;
  const tenantStatus = c.get('tenantStatus') as string | undefined;
  const roles = c.get('roles') as string[] | undefined;
  const features = c.get('features') as string[] | undefined;
  const authMethod = c.get('authMethod') as 'session' | 'bearer' | undefined;

  const ctx: RequestContext = {};
  if (authorization) ctx.authorization = authorization;
  if (requestId) ctx.requestId = requestId;
  if (actorId) ctx.actorId = actorId;
  if (tenantId) ctx.tenantId = tenantId;
  if (tenantStatus) ctx.tenantStatus = tenantStatus;
  if (roles) ctx.roles = roles;
  if (features !== undefined) ctx.features = features;
  if (authMethod) ctx.authMethod = authMethod;
  return ctx;
}
