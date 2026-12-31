import type { PublicBrandingResponse, TenantBranding, ThemeMode } from '../types/api';

export const PUBLIC_TENANT_SLUG_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export const KROPY_FALLBACK_BRANDING: TenantBranding = {
  displayName: 'Kropy',
  logoUrl: '',
  primaryColor: '#059669',
  accentColor: '#0f172a',
  themeMode: 'light',
};

export function normalizeTenantSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidPublicTenantSlug(raw: string): boolean {
  return PUBLIC_TENANT_SLUG_REGEX.test(normalizeTenantSlug(raw));
}

export function isValidHexColor(value: string | undefined): value is string {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value.trim());
}

/**
 * Expands a valid 3-digit hex (`#abc`) into 6-digit hex (`#aabbcc`) for RGB math.
 */
export function normalizeHexTo6(hex: string): string {
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

/**
 * Strictly validates a public branding logo URL: accepts ONLY `https://` URLs with a valid host.
 * Rejects `http://`, `javascript:`, `data:`, `vbscript:`, relative paths, and control/whitespace chars.
 */
export function sanitizeStrictHttpsLogoUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.hostname.length > 0) {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

/**
 * Sanitizes public tenant branding payloads into strictly safe values with Kropy fallbacks.
 */
export function sanitizePublicBranding(raw?: Partial<TenantBranding> | null): TenantBranding {
  const displayName =
    typeof raw?.displayName === 'string' && raw.displayName.trim()
      ? raw.displayName.trim().slice(0, 80)
      : KROPY_FALLBACK_BRANDING.displayName;

  const primaryColor = isValidHexColor(raw?.primaryColor)
    ? raw.primaryColor.trim()
    : KROPY_FALLBACK_BRANDING.primaryColor;

  const accentColor = isValidHexColor(raw?.accentColor)
    ? raw.accentColor.trim()
    : KROPY_FALLBACK_BRANDING.accentColor;

  return {
    displayName,
    logoUrl: sanitizeStrictHttpsLogoUrl(raw?.logoUrl),
    primaryColor,
    accentColor,
    themeMode: isThemeMode(raw?.themeMode) ? raw.themeMode : KROPY_FALLBACK_BRANDING.themeMode,
  };
}

export function extractTenantSlugFromSearch(search: string): string {
  try {
    const params = new URLSearchParams(search);
    return normalizeTenantSlug(params.get('tenant') ?? '');
  } catch {
    return '';
  }
}

export interface DebouncedBrandingLookupOptions {
  delayMs?: number;
  fetchBranding: (slug: string, signal: AbortSignal) => Promise<PublicBrandingResponse>;
  onBranding: (branding: TenantBranding, slug: string) => void;
  onReset: () => void;
}

export interface DebouncedBrandingLookup {
  trigger: (rawSlug: string, opts?: { immediate?: boolean }) => void;
  cancel: () => void;
}

/**
 * Debounced (default 400ms) public branding lookup controller with `AbortController`
 * cancellation and silent fallback to Kropy on empty input, invalid slug, 404, or network error.
 */
export function createDebouncedBrandingLookup(
  options: DebouncedBrandingLookupOptions,
): DebouncedBrandingLookup {
  const delayMs = options.delayMs ?? 400;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (controller !== null) {
      controller.abort();
      controller = null;
    }
  };

  const execute = async (slug: string) => {
    const currentController = new AbortController();
    controller = currentController;

    try {
      const res = await options.fetchBranding(slug, currentController.signal);
      if (currentController.signal.aborted) return;
      options.onBranding(sanitizePublicBranding(res?.branding), slug);
    } catch (err) {
      if (
        currentController.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      // Anti-enumeration: silently restore Kropy defaults on 404 or network errors
      options.onReset();
    } finally {
      if (controller === currentController) {
        controller = null;
      }
    }
  };

  const trigger = (rawSlug: string, opts?: { immediate?: boolean }) => {
    cancel();

    const slug = normalizeTenantSlug(rawSlug);
    if (!slug || !PUBLIC_TENANT_SLUG_REGEX.test(slug)) {
      options.onReset();
      return;
    }

    if (opts?.immediate) {
      void execute(slug);
      return;
    }

    timer = setTimeout(() => {
      timer = null;
      void execute(slug);
    }, delayMs);
  };

  return { trigger, cancel };
}
