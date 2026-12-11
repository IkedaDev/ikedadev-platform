import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  decodeJwtPayload,
  extractFeaturesFromClaims,
  extractRolesFromClaims,
  extractTenantStatusFromClaims,
  getValidSession,
} from '../auth/sessionStore.js';
import { isPlatformAdmin } from '../auth/permissions.js';
import type { RequestContext } from '../clients/http.js';
import { config } from '../config.js';

export interface AuthVariables {
  authorization?: string;
  actorId?: string;
  tenantId?: string;
  tenantStatus?: string;
  roles?: string[];
  features?: string[];
  requestId?: string;
  authMethod?: 'session' | 'bearer';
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

/**
 * Production BFF authentication middleware for `/api/*`.
 * - Accepts a valid HttpOnly session cookie (auto-refreshing expired native RS256 access tokens)
 *   OR an explicit `Authorization: Bearer <jwt>` header.
 * - Extracts `actorId`, `tenantId`, `roles`, and `authMethod` onto the Hono request context.
 * - Rejects unauthenticated browser requests with HTTP 401.
 */
export async function requireAuth(c: Context, next: Next) {
  const headerAuth = c.req.header('Authorization');
  if (headerAuth?.startsWith('Bearer ')) {
    c.set('authorization', headerAuth);
    c.set('authMethod', 'bearer');
    const claims = decodeJwtPayload(headerAuth.slice('Bearer '.length).trim());
    if (typeof claims.sub === 'string' && claims.sub) {
      c.set('actorId', claims.sub);
    }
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
  const session = await getValidSession(sessionId);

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

  c.set('authorization', `Bearer ${session.accessToken}`);
  c.set('authMethod', 'session');
  if (session.user.id) {
    c.set('actorId', session.user.id);
  }
  if (session.user.tenant_id) {
    c.set('tenantId', session.user.tenant_id);
  }
  c.set('roles', session.user.roles);
  const accessClaims = decodeJwtPayload(session.accessToken);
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
    !isPlatformAdmin(session.user.roles) &&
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
