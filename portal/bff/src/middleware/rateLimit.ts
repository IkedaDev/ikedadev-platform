import type { Context, MiddlewareHandler } from 'hono';

export interface IpRateLimiterOptions {
  /** Window duration in milliseconds (default: 60_000 = 1 minute). */
  windowMs: number;
  /** Maximum requests allowed per IP within `windowMs`. */
  maxRequests: number;
  /** Hard upper bound on distinct IP keys kept in memory (prevents unbounded RAM growth). */
  maxEntries?: number;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_ENTRIES = 5_000;
const MAX_IP_LENGTH = 128;

function sanitizeIpHeader(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IP_LENGTH) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Extracts the client IP considering reverse proxies:
 * 1. `CF-Connecting-IP` (Cloudflare)
 * 2. First IP in `X-Forwarded-For`
 * 3. `X-Real-IP`
 * 4. Safe fallback (`unknown`)
 */
export function extractClientIp(c: Context): string {
  const cfIp = sanitizeIpHeader(c.req.header('cf-connecting-ip'));
  if (cfIp) return cfIp;

  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const first = sanitizeIpHeader(xff.split(',')[0]);
    if (first) return first;
  }

  const realIp = sanitizeIpHeader(c.req.header('x-real-ip'));
  if (realIp) return realIp;

  return 'unknown';
}

export interface IpRateLimiter {
  middleware: MiddlewareHandler;
  reset: () => void;
  size: () => number;
}

/**
 * Bounded in-memory fixed-window IP rate limiter.
 * Evicts expired buckets first and then oldest entries when `maxEntries` is reached,
 * preventing unbounded memory growth under spoofed-IP or random-slug bursts.
 */
export function createIpRateLimiter(options: IpRateLimiterOptions): IpRateLimiter {
  const windowMs = Math.max(1_000, options.windowMs);
  const maxRequests = Math.max(1, options.maxRequests);
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const nowFn = options.now ?? (() => Date.now());

  const buckets = new Map<string, RateLimitBucket>();

  const pruneIfFull = (now: number) => {
    if (buckets.size < maxEntries) return;
    for (const [key, bucket] of buckets.entries()) {
      if (now >= bucket.resetAt) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxEntries) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  const middleware: MiddlewareHandler = async (c, next) => {
    const now = nowFn();
    const ip = extractClientIp(c);
    const existing = buckets.get(ip);

    if (!existing || now >= existing.resetAt) {
      if (existing) {
        buckets.delete(ip);
      }
      pruneIfFull(now);
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      await next();
      return;
    }

    if (existing.count >= maxRequests) {
      const retryAfterSecs = Math.max(1, Math.ceil((existing.resetAt - now) / 1_000));
      c.header('Retry-After', String(retryAfterSecs));
      return c.json(
        {
          success: false,
          code: 'RATE_LIMITED',
          message: 'Demasiadas solicitudes. Intenta nuevamente en unos segundos.',
          details: { retry_after_secs: retryAfterSecs },
        },
        429,
      );
    }

    existing.count += 1;
    await next();
  };

  return {
    middleware,
    reset: () => buckets.clear(),
    size: () => buckets.size,
  };
}
