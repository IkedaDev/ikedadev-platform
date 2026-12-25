import { config } from '../config.js';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string | undefined | null): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Validates that an image/media URL uses `https://` (or `http://` only when explicitly enabled
 * via `ALLOW_INSECURE_HTTP_URLS=true` or when the BFF itself runs over local HTTP dev).
 * Rejects control characters, protocol-relative URLs (`//...`), and empty hostnames.
 */
export function isSafeImageUrl(raw: string, maxLen = 2048): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (trimmed.startsWith('//')) return false;

  const allowHttp =
    config.ALLOW_INSECURE_HTTP_URLS || !config.BFF_PUBLIC_URL.startsWith('https://');
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && allowHttp) return true;
    return false;
  } catch {
    return false;
  }
}
