/**
 * Validates external image URLs before rendering.
 * Allows `https://` always, and `http://` only when `allowHttp` is true (local dev).
 * Rejects `javascript:`, `data:`, protocol-relative `//...`, missing host, or > 2048 chars.
 */
export function sanitizeImageUrl(
  raw: string | null | undefined,
  allowHttp = false,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return null;
    if (parsed.protocol === 'https:') return trimmed;
    if (parsed.protocol === 'http:' && allowHttp) return trimmed;
    return null;
  } catch {
    return null;
  }
}

/**
 * Formats integer minor-unit CLP prices (e.g. `45000` -> `$45.000 CLP`).
 */
export function formatClp(amount: number, currency = 'CLP'): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  const formatted = new Intl.NumberFormat('es-CL', {
    maximumFractionDigits: 0,
  }).format(safe);
  return `$${formatted} ${currency}`;
}
