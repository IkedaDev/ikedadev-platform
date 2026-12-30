import crypto from 'node:crypto';
import { authClient, type NativeAuthTokenResponse } from '../clients/authClient.js';
import { canViewAsTarget, isPlatformAdmin } from './permissions.js';
import { MAX_SESSIONS, MemorySessionStore } from './sessionStore/memorySessionStore.js';
import type {
  BffSession,
  ImpersonatedTenant,
  SessionStore,
  SessionUser,
  ViewAsState,
} from './sessionStore/types.js';

export type { BffSession, ImpersonatedTenant, SessionStore, SessionUser, ViewAsState };
export { MAX_SESSIONS, MemorySessionStore };

export class CustomerActorForbiddenError extends Error {
  readonly code = 'CUSTOMER_ACTOR_FORBIDDEN';

  constructor(
    message = 'Las cuentas de clientes (B2C) no tienen acceso al portal administrativo.',
  ) {
    super(message);
    this.name = 'CustomerActorForbiddenError';
  }
}

export class SessionRefreshTransientError extends Error {
  readonly code = 'AUTH_UPSTREAM_UNAVAILABLE';
  readonly status: number;
  readonly upstreamStatus?: number;

  constructor(
    upstreamStatus?: number,
    message = 'Servicio de autenticación temporalmente no disponible. Intenta nuevamente.',
  ) {
    super(message);
    this.name = 'SessionRefreshTransientError';
    this.upstreamStatus = upstreamStatus;
    this.status = upstreamStatus === 429 ? 429 : 503;
  }
}

export function extractActorTypeFromClaims(
  claims: Record<string, unknown>,
): string | undefined {
  if (typeof claims.actor_type !== 'string') return undefined;
  const normalized = claims.actor_type.trim().toLowerCase();
  return normalized.length > 0 ? normalized : undefined;
}

export function isCustomerActorToken(accessToken: string): boolean {
  const claims = decodeJwtPayload(accessToken);
  return extractActorTypeFromClaims(claims) === 'customer';
}

const SESSION_MAX_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours (aligned with cookie maxAge)

const defaultMemoryStore = new MemorySessionStore();
let activeStore: SessionStore = defaultMemoryStore;

// Deduplicate concurrent refresh requests for the same session to avoid token-rotation races.
const inflightRefreshes = new Map<string, Promise<BffSession | null>>();

export function setSessionStore(store: SessionStore): void {
  activeStore = store;
}

export function getSessionCount(): number {
  return defaultMemoryStore.countSync();
}

export function clearAllSessionsForTest(): void {
  defaultMemoryStore.clearSync();
  inflightRefreshes.clear();
}

export function pruneExpiredSessions(now = Date.now()): number {
  return defaultMemoryStore.pruneSync(now);
}

export function generateRandomUrlSafe(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * Decodes JWT payload claims for BFF UI display only.
 * Cryptographic RS256 signature verification is strictly enforced by each Rust microservice via JWKS.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length < 2) return {};
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function extractRolesFromClaims(claims: Record<string, unknown>): string[] {
  const rawRoles = Array.isArray(claims.roles)
    ? claims.roles
    : typeof claims.scope === 'string'
      ? claims.scope.split(/\s+/).filter(Boolean)
      : [];

  return rawRoles.filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
}

export function extractFeaturesFromClaims(claims: Record<string, unknown>): string[] | undefined {
  if (!Array.isArray(claims.features)) return undefined;
  return claims.features
    .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    .map((f) => f.trim());
}

export function extractTenantStatusFromClaims(
  claims: Record<string, unknown>,
): string | undefined {
  if (typeof claims.tenant_status !== 'string') return undefined;
  const normalized = claims.tenant_status.trim().toUpperCase();
  return normalized.length > 0 ? normalized : undefined;
}

export function extractSuspensionReasonsFromClaims(
  claims: Record<string, unknown>,
): string[] | undefined {
  if (!Array.isArray(claims.suspension_reasons)) return undefined;
  return claims.suspension_reasons
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map((r) => r.trim().toUpperCase());
}

export function extractSessionUser(
  accessToken: string,
  userHint?: NativeAuthTokenResponse['user'],
): SessionUser {
  const accessClaims = decodeJwtPayload(accessToken);
  const roles =
    userHint?.roles && userHint.roles.length > 0
      ? userHint.roles
      : extractRolesFromClaims(accessClaims);

  const email =
    userHint?.email ||
    (typeof accessClaims.email === 'string' && accessClaims.email) ||
    '';

  const name =
    userHint?.full_name ||
    (typeof accessClaims.name === 'string' && accessClaims.name) ||
    email ||
    'Usuario';

  const tenant_id =
    userHint?.tenant_id ||
    (typeof accessClaims.tenant_id === 'string' && accessClaims.tenant_id) ||
    null;

  const features =
    Array.isArray(userHint?.features)
      ? userHint.features
      : extractFeaturesFromClaims(accessClaims);

  const tenant_status =
    (typeof userHint?.tenant_status === 'string' && userHint.tenant_status.trim().toUpperCase()) ||
    extractTenantStatusFromClaims(accessClaims) ||
    'ACTIVE';

  const suspension_reasons =
    Array.isArray(userHint?.suspension_reasons)
      ? userHint.suspension_reasons
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          .map((r) => r.trim().toUpperCase())
      : (extractSuspensionReasonsFromClaims(accessClaims) ?? []);

  return {
    id: userHint?.id || (typeof accessClaims.sub === 'string' ? accessClaims.sub : ''),
    email,
    name,
    tenant_id,
    tenant_status,
    suspension_reasons,
    roles,
    ...(features !== undefined ? { features } : {}),
    must_change_password: Boolean(userHint?.must_change_password),
  };
}

export async function createSession(
  tokens: NativeAuthTokenResponse,
  options?: { maxSessions?: number },
): Promise<BffSession> {
  if (isCustomerActorToken(tokens.access_token)) {
    throw new CustomerActorForbiddenError();
  }
  const id = generateRandomUrlSafe(32);
  const now = Date.now();
  const refreshTtlMs =
    typeof tokens.refresh_expires_in === 'number' && tokens.refresh_expires_in > 0
      ? tokens.refresh_expires_in * 1000
      : SESSION_MAX_TTL_MS;

  const extractedUser = extractSessionUser(tokens.access_token, tokens.user);
  const homeTenantId = extractedUser.tenant_id;

  const session: BffSession = {
    id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: now + tokens.expires_in * 1000,
    sessionExpiresAt: now + Math.min(SESSION_MAX_TTL_MS, refreshTtlMs),
    homeTenantId,
    impersonatingTenant: null,
    viewAs: null,
    user: {
      ...extractedUser,
      home_tenant_id: homeTenantId,
      impersonating_tenant: null,
    },
  };

  await activeStore.set(session, options);
  return session;
}

function runDeduplicatedSessionRefresh(session: BffSession): Promise<BffSession | null> {
  const existing = inflightRefreshes.get(session.id);
  if (existing) {
    return existing;
  }
  const promise = refreshSessionTokens(session).finally(() => {
    if (inflightRefreshes.get(session.id) === promise) {
      inflightRefreshes.delete(session.id);
    }
  });
  inflightRefreshes.set(session.id, promise);
  return promise;
}

async function forceRefreshSessionCore(
  sessionId: string | undefined,
  options: { swallowErrors: boolean },
): Promise<BffSession | null> {
  if (!sessionId) return null;
  const session = await activeStore.get(sessionId);
  if (!session) return null;
  if (Date.now() >= session.sessionExpiresAt) {
    await activeStore.delete(sessionId);
    return null;
  }
  if (!session.refreshToken) {
    await activeStore.delete(sessionId);
    return null;
  }

  const inflight = runDeduplicatedSessionRefresh(session);
  if (!options.swallowErrors) {
    return inflight;
  }
  try {
    return await inflight;
  } catch {
    return null;
  }
}

export async function forceRefreshSession(
  sessionId: string | undefined,
): Promise<BffSession | null> {
  return forceRefreshSessionCore(sessionId, { swallowErrors: false });
}

export async function refreshSessionTokens(session: BffSession): Promise<BffSession | null> {
  if (!session.refreshToken) {
    await activeStore.delete(session.id);
    return null;
  }

  const refreshResult = await authClient.refresh(session.refreshToken);
  if (!refreshResult.ok) {
    if (refreshResult.reason === 'invalid_token') {
      await activeStore.delete(session.id);
      return null;
    }
    // Transient upstream failure (429, 5xx, network/timeout): preserve the session intact
    // so the user is not forcibly logged out due to a temporary identity-api hiccup.
    throw new SessionRefreshTransientError(refreshResult.status);
  }

  const tokens = refreshResult.tokens;

  if (isCustomerActorToken(tokens.access_token)) {
    await activeStore.delete(session.id);
    throw new CustomerActorForbiddenError();
  }

  // Prevent resurrecting a session that was explicitly logged out while refresh was in flight
  const stillExists = await activeStore.get(session.id);
  if (!stillExists) {
    return null;
  }

  const now = Date.now();
  const refreshTtlMs =
    typeof tokens.refresh_expires_in === 'number' && tokens.refresh_expires_in > 0
      ? tokens.refresh_expires_in * 1000
      : SESSION_MAX_TTL_MS;

  const baseUser = extractSessionUser(tokens.access_token, tokens.user);
  const homeTenantId = stillExists.homeTenantId ?? baseUser.tenant_id;

  let activeAccessToken = tokens.access_token;
  let activeExpiresAt = now + tokens.expires_in * 1000;
  let activeImpersonating: ImpersonatedTenant | null = null;
  let activeTenantId = baseUser.tenant_id;
  let activeFeatures = baseUser.features;
  let activeTenantStatus = baseUser.tenant_status;
  let activeSuspensionReasons = baseUser.suspension_reasons;

  // Preserve active platform:admin tenant switch across proactive access token refresh
  if (
    stillExists.impersonatingTenant &&
    stillExists.impersonatingTenant.id !== homeTenantId &&
    isPlatformAdmin(baseUser.roles)
  ) {
    const switched = await authClient.switchTenant(
      `Bearer ${tokens.access_token}`,
      stillExists.impersonatingTenant.id,
    );
    if (switched.kind === 'ok') {
      const switchedClaims = decodeJwtPayload(switched.data.access_token);
      activeAccessToken = switched.data.access_token;
      activeExpiresAt = now + switched.data.expires_in * 1000;
      activeTenantId = switched.data.tenant_id;
      activeFeatures = extractFeaturesFromClaims(switchedClaims);
      activeTenantStatus = extractTenantStatusFromClaims(switchedClaims) ?? 'ACTIVE';
      activeSuspensionReasons = extractSuspensionReasonsFromClaims(switchedClaims) ?? [];
      activeImpersonating = {
        id: switched.data.tenant_id,
        slug: switched.data.tenant_slug,
        name: switched.data.tenant_name,
      };
    } else {
      // Never silently drop back to homeTenantId while impersonating; subsequent UI
      // mutations would execute against the wrong tenant. Invalidate session cleanly.
      await activeStore.delete(session.id);
      return null;
    }
  }

  // Preserve active viewAs across proactive token refresh only when tenant matches
  // and the real admin still passes the full canViewAsTarget matrix.
  const preservedViewAs =
    stillExists.viewAs &&
    activeTenantId !== null &&
    activeTenantId === stillExists.user.tenant_id &&
    canViewAsTarget(baseUser.roles, baseUser.id, {
      id: stillExists.viewAs.userId,
      roles: stillExists.viewAs.roles,
      is_active: true,
    }).ok
      ? stillExists.viewAs
      : null;

  const updated: BffSession = {
    id: session.id,
    accessToken: activeAccessToken,
    refreshToken: tokens.refresh_token,
    expiresAt: activeExpiresAt,
    sessionExpiresAt: Math.min(session.sessionExpiresAt, now + refreshTtlMs),
    homeTenantId,
    impersonatingTenant: activeImpersonating,
    viewAs: preservedViewAs,
    user: {
      ...baseUser,
      tenant_id: activeTenantId,
      ...(activeFeatures !== undefined ? { features: activeFeatures } : {}),
      ...(activeTenantStatus !== undefined ? { tenant_status: activeTenantStatus } : {}),
      ...(activeSuspensionReasons !== undefined
        ? { suspension_reasons: activeSuspensionReasons }
        : {}),
      home_tenant_id: homeTenantId,
      impersonating_tenant: activeImpersonating,
    },
  };
  await activeStore.set(updated);
  return updated;
}

export async function getValidSession(sessionId: string | undefined): Promise<BffSession | null> {
  if (!sessionId) return null;
  const session = await activeStore.get(sessionId);
  if (!session) return null;

  const now = Date.now();
  if (now >= session.sessionExpiresAt) {
    await activeStore.delete(sessionId);
    return null;
  }

  if (isCustomerActorToken(session.accessToken)) {
    await activeStore.delete(sessionId);
    throw new CustomerActorForbiddenError();
  }

  // Refresh proactively if access token expires in less than 30 seconds (deduplicated per session)
  if (now >= session.expiresAt - 30_000) {
    try {
      return await runDeduplicatedSessionRefresh(session);
    } catch (err) {
      if (err instanceof SessionRefreshTransientError && now < session.expiresAt) {
        // Access token is still valid within the 30s proactive window; serve with existing session
        // and retry refresh on a subsequent request without logging the user out.
        return session;
      }
      throw err;
    }
  }

  return session;
}

export async function deleteSession(sessionId: string | undefined): Promise<BffSession | null> {
  if (!sessionId) return null;
  inflightRefreshes.delete(sessionId);
  return activeStore.delete(sessionId);
}

export async function updateSessionUserFlag(
  sessionId: string | undefined,
  mustChangePassword: boolean,
): Promise<void> {
  if (!sessionId) return;
  const session = await activeStore.get(sessionId);
  if (!session) return;
  session.user = {
    ...session.user,
    must_change_password: mustChangePassword,
  };
  await activeStore.set(session);
}

export async function switchSessionTenant(
  session: BffSession,
  targetTenantId: string | null,
): Promise<
  { ok: true; session: BffSession } | { ok: false; status: number; message: string }
> {
  if (!isPlatformAdmin(session.user.roles)) {
    return {
      ok: false,
      status: 403,
      message: 'Solo un administrador de plataforma puede operar en otros negocios.',
    };
  }

  const homeTenantId = session.homeTenantId ?? session.user.tenant_id;
  if (!homeTenantId) {
    return {
      ok: false,
      status: 400,
      message: 'La sesión actual no tiene un tenant base válido.',
    };
  }

  const effectiveTargetId = targetTenantId ?? homeTenantId;
  const isReturningHome = effectiveTargetId === homeTenantId;

  const switched = await authClient.switchTenant(
    `Bearer ${session.accessToken}`,
    effectiveTargetId,
  );
  if (switched.kind !== 'ok') {
    return {
      ok: false,
      status: switched.status,
      message: switched.message,
    };
  }

  const now = Date.now();
  const nextImpersonating: ImpersonatedTenant | null = isReturningHome
    ? null
    : {
        id: switched.data.tenant_id,
        slug: switched.data.tenant_slug,
        name: switched.data.tenant_name,
      };

  const switchedClaims = decodeJwtPayload(switched.data.access_token);
  const switchedFeatures = extractFeaturesFromClaims(switchedClaims);
  const switchedStatus = extractTenantStatusFromClaims(switchedClaims) ?? 'ACTIVE';
  const switchedSuspensionReasons = extractSuspensionReasonsFromClaims(switchedClaims) ?? [];

  const updated: BffSession = {
    ...session,
    accessToken: switched.data.access_token,
    expiresAt: now + switched.data.expires_in * 1000,
    homeTenantId,
    impersonatingTenant: nextImpersonating,
    // Never carry over a viewAs user across tenant boundaries
    viewAs: null,
    user: {
      ...session.user,
      tenant_id: switched.data.tenant_id,
      ...(switchedFeatures !== undefined ? { features: switchedFeatures } : {}),
      tenant_status: switchedStatus,
      suspension_reasons: switchedSuspensionReasons,
      home_tenant_id: homeTenantId,
      impersonating_tenant: nextImpersonating,
    },
  };

  await activeStore.set(updated);
  return { ok: true, session: updated };
}

export async function setSessionViewAs(
  sessionId: string | undefined,
  viewAs: ViewAsState,
): Promise<BffSession | null> {
  if (!sessionId) return null;
  const session = await activeStore.get(sessionId);
  if (!session) return null;
  const updated: BffSession = {
    ...session,
    viewAs,
  };
  await activeStore.set(updated);
  return updated;
}

export async function clearSessionViewAs(
  sessionId: string | undefined,
): Promise<{ session: BffSession | null; previousViewAs: ViewAsState | null }> {
  if (!sessionId) return { session: null, previousViewAs: null };
  const session = await activeStore.get(sessionId);
  if (!session) return { session: null, previousViewAs: null };
  const previousViewAs = session.viewAs ?? null;
  const updated: BffSession = {
    ...session,
    viewAs: null,
  };
  await activeStore.set(updated);
  return { session: updated, previousViewAs };
}

/**
 * Forces an immediate token refresh for an active BFF session (e.g. after `platform:admin`
 * toggles commercial `features` on the currently active tenant so the JWT `features` claim
 * reflects the change immediately without waiting for TTL expiry).
 */
export async function forceRefreshSessionById(
  sessionId: string | undefined,
): Promise<BffSession | null> {
  return forceRefreshSessionCore(sessionId, { swallowErrors: true });
}

/**
 * Marks all active BFF sessions belonging to `tenantId` for immediate token refresh
 * on their next authenticated request (e.g. after `features` or `status` changes
 * on that tenant). Returns the number of sessions marked.
 */
export async function markTenantSessionsForRefresh(tenantId: string): Promise<number> {
  return activeStore.markTenantSessionsForRefresh(tenantId);
}
