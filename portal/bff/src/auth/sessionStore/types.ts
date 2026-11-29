export interface SessionUser {
  id: string;
  email: string;
  name: string;
  tenant_id: string | null;
  roles: string[];
  must_change_password?: boolean;
}

export interface BffSession {
  id: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // Access token expiration (Unix timestamp in ms)
  sessionExpiresAt: number; // Absolute BFF session expiration (Unix timestamp in ms)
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
}
