export interface ImpersonatedTenant {
  id: string;
  slug: string;
  name: string;
}

export interface ViewAsState {
  userId: string;
  email: string;
  fullName: string;
  roles: string[];
  startedAt: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  tenant_id: string | null;
  tenant_status?: string;
  suspension_reasons?: string[];
  home_tenant_id?: string | null;
  impersonating_tenant?: ImpersonatedTenant | null;
  roles: string[];
  features?: string[];
  must_change_password?: boolean;
}

export interface BffSession {
  id: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // Access token expiration (Unix timestamp in ms)
  sessionExpiresAt: number; // Absolute BFF session expiration (Unix timestamp in ms)
  homeTenantId?: string | null;
  impersonatingTenant?: ImpersonatedTenant | null;
  viewAs?: ViewAsState | null;
  user: SessionUser;
}

/**
 * Pluggable session storage contract for the BFF.
 * Default implementation is bounded in-memory (`MemorySessionStore`);
 * swap with a Redis/Upstash implementation when scaling BFF horizontally.
 */
export interface SessionStore {
  get(sessionId: string): Promise<BffSession | null>;
  set(session: BffSession, options?: { maxSessions?: number }): Promise<void>;
  delete(sessionId: string): Promise<BffSession | null>;
  count(): Promise<number>;
  prune(now?: number): Promise<number>;
  clear(): Promise<void>;
  /**
   * Marks all active sessions belonging to `tenantId` (either as their active
   * `user.tenant_id` or `impersonatingTenant.id`) for immediate token refresh
   * on their next authenticated request by resetting `expiresAt = 0`.
   * Returns the number of sessions marked.
   */
  markTenantSessionsForRefresh(tenantId: string): Promise<number>;
}
