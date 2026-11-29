import crypto from 'node:crypto';
import { authClient, type NativeAuthTokenResponse } from '../clients/authClient.js';
import { MAX_SESSIONS, MemorySessionStore } from './sessionStore/memorySessionStore.js';
import type { BffSession, SessionStore, SessionUser } from './sessionStore/types.js';

export type { BffSession, SessionStore, SessionUser };
export { MAX_SESSIONS, MemorySessionStore };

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
  const realmAccess = claims.realm_access as { roles?: unknown } | undefined;
  const rawRoles = Array.isArray(claims.roles)
    ? claims.roles
    : Array.isArray(realmAccess?.roles)
      ? realmAccess.roles
      : typeof claims.scope === 'string'
        ? claims.scope.split(/\s+/).filter(Boolean)
        : [];

  return rawRoles.filter(
    (r): r is string =>
      typeof r === 'string' &&
      r.length > 0 &&
      !r.startsWith('default-roles-') &&
      r !== 'offline_access' &&
      r !== 'uma_authorization',
  );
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

  return {
    id: userHint?.id || (typeof accessClaims.sub === 'string' ? accessClaims.sub : ''),
    email,
    name,
    tenant_id,
    roles,
    must_change_password: Boolean(userHint?.must_change_password),
  };
}

export async function createSession(
  tokens: NativeAuthTokenResponse,
  options?: { maxSessions?: number },
): Promise<BffSession> {
  const id = generateRandomUrlSafe(32);
  const now = Date.now();
  const refreshTtlMs =
    typeof tokens.refresh_expires_in === 'number' && tokens.refresh_expires_in > 0
      ? tokens.refresh_expires_in * 1000
      : SESSION_MAX_TTL_MS;

  const session: BffSession = {
    id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: now + tokens.expires_in * 1000,
    sessionExpiresAt: now + Math.min(SESSION_MAX_TTL_MS, refreshTtlMs),
    user: extractSessionUser(tokens.access_token, tokens.user),
  };

  await activeStore.set(session, options);
  return session;
}

export async function refreshSessionTokens(session: BffSession): Promise<BffSession | null> {
  if (!session.refreshToken) {
    await activeStore.delete(session.id);
    return null;
  }

  const tokens = await authClient.refresh(session.refreshToken);
  if (!tokens) {
    await activeStore.delete(session.id);
    return null;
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

  const updated: BffSession = {
    id: session.id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: now + tokens.expires_in * 1000,
    sessionExpiresAt: Math.min(session.sessionExpiresAt, now + refreshTtlMs),
    user: extractSessionUser(tokens.access_token, tokens.user),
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

  // Refresh proactively if access token expires in less than 30 seconds (deduplicated per session)
  if (now >= session.expiresAt - 30_000) {
    const existingRefresh = inflightRefreshes.get(sessionId);
    if (existingRefresh) {
      return existingRefresh;
    }
    const refreshPromise = refreshSessionTokens(session).finally(() => {
      if (inflightRefreshes.get(sessionId) === refreshPromise) {
        inflightRefreshes.delete(sessionId);
      }
    });
    inflightRefreshes.set(sessionId, refreshPromise);
    return refreshPromise;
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
