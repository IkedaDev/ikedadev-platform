import type { BffSession, SessionStore } from './types.js';

export const MAX_SESSIONS = 10_000;
const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, BffSession>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      void this.prune();
    }, SESSION_CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  public async get(sessionId: string): Promise<BffSession | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  public async set(session: BffSession, options?: { maxSessions?: number }): Promise<void> {
    const maxSessions = options?.maxSessions ?? MAX_SESSIONS;
    if (this.sessions.size >= maxSessions && !this.sessions.has(session.id)) {
      await this.prune(Date.now());
    }
    while (this.sessions.size >= maxSessions && !this.sessions.has(session.id)) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
    this.sessions.set(session.id, session);
  }

  public async delete(sessionId: string): Promise<BffSession | null> {
    const existing = this.sessions.get(sessionId) ?? null;
    this.sessions.delete(sessionId);
    return existing;
  }

  public async count(): Promise<number> {
    return this.sessions.size;
  }

  public async prune(now = Date.now()): Promise<number> {
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      const expiredWithoutRefresh = !session.refreshToken && now >= session.expiresAt;
      if (now >= session.sessionExpiresAt || expiredWithoutRefresh) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public async clear(): Promise<void> {
    this.sessions.clear();
  }

  public async markTenantSessionsForRefresh(tenantId: string): Promise<number> {
    const normalizedTarget = tenantId.trim().toLowerCase();
    if (!normalizedTarget) return 0;

    let marked = 0;
    for (const [id, session] of this.sessions.entries()) {
      const activeTenantId = session.user.tenant_id?.toLowerCase();
      const impersonatedTenantId = session.impersonatingTenant?.id?.toLowerCase();
      if (activeTenantId === normalizedTarget || impersonatedTenantId === normalizedTarget) {
        this.sessions.set(id, { ...session, expiresAt: 0 });
        marked += 1;
      }
    }
    return marked;
  }

  public getSync(sessionId: string): BffSession | undefined {
    return this.sessions.get(sessionId);
  }

  public countSync(): number {
    return this.sessions.size;
  }

  public pruneSync(now = Date.now()): number {
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      const expiredWithoutRefresh = !session.refreshToken && now >= session.expiresAt;
      if (now >= session.sessionExpiresAt || expiredWithoutRefresh) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public deleteSync(sessionId: string): BffSession | null {
    const existing = this.sessions.get(sessionId) ?? null;
    this.sessions.delete(sessionId);
    return existing;
  }

  public clearSync(): void {
    this.sessions.clear();
  }
}
