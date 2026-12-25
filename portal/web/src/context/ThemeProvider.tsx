import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { bffClient } from '../api/bffClient';
import { sanitizeLogoUrl } from '../utils/url';
import type {
  TenantBranding,
  TenantSettings,
  TenantSettingsUpdate,
  ThemeMode,
} from '../types/api';

export const KROPY_DEFAULT_BRANDING: TenantBranding = {
  displayName: 'Kropy',
  logoUrl: '',
  primaryColor: '#059669',
  accentColor: '#0f172a',
  themeMode: 'light',
};

export const KROPY_DEFAULT_SETTINGS: TenantSettings = {
  branding: { ...KROPY_DEFAULT_BRANDING },
  locale: {
    currency: 'CLP',
    timezone: 'America/Santiago',
    language: 'es',
  },
  features: {
    crm: true,
    catalog: true,
    events: true,
    bookings: true,
    telemetry: true,
    blog: true,
    site_sections: true,
    gallery: false,
    media: true,
    billing: false,
    notifications: false,
    offers: false,
    customer_auth: false,
  },
};

export interface TenantMeta {
  tenantId: string;
  slug: string;
  name: string;
}

export interface ThemeContextValue {
  settings: TenantSettings;
  tenantMeta: TenantMeta | null;
  canEditSettings: boolean;
  canEditFeatures: boolean;
  resolvedTheme: 'light' | 'dark';
  isLoading: boolean;
  toggleTheme: (event?: ReactMouseEvent<HTMLElement>) => void;
  updateSettings: (patch: TenantSettingsUpdate) => Promise<TenantSettings>;
  resetToKropy: () => void;
  clearTenantState: () => void;
  applyPreview: (partialBranding: Partial<TenantBranding> | null) => void;
  reloadSettings: (opts?: { allowUnauthenticated?: boolean }) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const LOCAL_THEME_KEY = 'kropy_theme_override';
const LOCAL_BRANDING_CACHE_KEY = 'kropy_tenant_branding_cache';
const HEX_REGEX = /^#[0-9a-fA-F]{6}$/;

interface CachedCssPalette {
  primary?: string;
  primaryHover?: string;
  primarySoft?: string;
  primaryContrast?: string;
  primaryText?: string;
  accent?: string;
}

interface CachedTenantBranding {
  branding: TenantBranding;
  publicSlug: string | null;
  cssVars: {
    light: CachedCssPalette;
    dark: CachedCssPalette;
  };
}

function isValidHex(value: string | undefined): value is string {
  return typeof value === 'string' && HEX_REGEX.test(value);
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function darkenHex(hex: string, factor = 0.85): string {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n * factor)));
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${toHex(clamp(r))}${toHex(clamp(g))}${toHex(clamp(b))}`;
}

function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastColor(hex: string): '#ffffff' | '#020617' {
  return getRelativeLuminance(hex) > 0.42 ? '#020617' : '#ffffff';
}

function mixHex(hex: string, targetHex: string, ratio: number): string {
  const a = hexToRgb(hex);
  const b = hexToRgb(targetHex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  const r = clamp(a.r + (b.r - a.r) * ratio);
  const g = clamp(a.g + (b.g - a.g) * ratio);
  const bl = clamp(a.b + (b.b - a.b) * ratio);
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

function getContrastRatio(hexA: string, hexB: string): number {
  const l1 = getRelativeLuminance(hexA);
  const l2 = getRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Returns a WCAG AA (>= 4.5:1) readable text color derived from the brand primary
 * against the sidebar/surface background in both light and dark modes.
 */
function getReadablePrimaryText(hex: string, resolvedTheme: 'light' | 'dark'): string {
  const surface = resolvedTheme === 'dark' ? '#171717' : '#ffffff';
  const fallback = resolvedTheme === 'dark' ? '#f5f5f5' : '#020617';
  if (getContrastRatio(hex, surface) >= 4.5) {
    return hex;
  }
  for (let step = 1; step <= 10; step += 1) {
    const candidate = mixHex(hex, fallback, step * 0.1);
    if (getContrastRatio(candidate, surface) >= 4.5) {
      return candidate;
    }
  }
  return fallback;
}

function resolveSlugFromLocation(): string | null {
  if (typeof window === 'undefined') return null;

  const params = new URLSearchParams(window.location.search);
  const queryTenant = params.get('tenant')?.trim().toLowerCase();
  if (queryTenant) return queryTenant;

  const host = window.location.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return null;
  }

  const parts = host.split('.');
  if (parts.length >= 3) {
    const candidate = parts[0];
    if (candidate && !['www', 'app', 'portal', 'platform', 'platform-qa'].includes(candidate)) {
      return candidate;
    }
  }

  return null;
}

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function mergeSettings(raw?: Partial<TenantSettings>): TenantSettings {
  const mergedBranding = {
    ...KROPY_DEFAULT_SETTINGS.branding,
    ...(raw?.branding ?? {}),
  };
  mergedBranding.logoUrl = sanitizeLogoUrl(mergedBranding.logoUrl) ?? '';

  const rawFeatures = raw?.features;
  const legacyContent =
    typeof rawFeatures?.content === 'boolean' ? rawFeatures.content : undefined;

  return {
    branding: mergedBranding,
    locale: {
      ...KROPY_DEFAULT_SETTINGS.locale,
      ...(raw?.locale ?? {}),
    },
    features: {
      crm: rawFeatures?.crm ?? KROPY_DEFAULT_SETTINGS.features.crm,
      catalog: rawFeatures?.catalog ?? KROPY_DEFAULT_SETTINGS.features.catalog,
      events: rawFeatures?.events ?? KROPY_DEFAULT_SETTINGS.features.events,
      bookings: rawFeatures?.bookings ?? KROPY_DEFAULT_SETTINGS.features.bookings,
      telemetry: rawFeatures?.telemetry ?? KROPY_DEFAULT_SETTINGS.features.telemetry,
      blog: rawFeatures?.blog ?? legacyContent ?? KROPY_DEFAULT_SETTINGS.features.blog,
      site_sections:
        rawFeatures?.site_sections ??
        legacyContent ??
        KROPY_DEFAULT_SETTINGS.features.site_sections,
      gallery: rawFeatures?.gallery ?? KROPY_DEFAULT_SETTINGS.features.gallery,
      media: rawFeatures?.media ?? KROPY_DEFAULT_SETTINGS.features.media,
      billing: rawFeatures?.billing ?? KROPY_DEFAULT_SETTINGS.features.billing,
      notifications: rawFeatures?.notifications ?? KROPY_DEFAULT_SETTINGS.features.notifications,
      offers: rawFeatures?.offers ?? KROPY_DEFAULT_SETTINGS.features.offers,
    },
  };
}

function computeCssPalette(
  branding: TenantBranding,
  resolvedTheme: 'light' | 'dark',
): CachedCssPalette {
  const palette: CachedCssPalette = {};

  const primary = isValidHex(branding.primaryColor)
    ? branding.primaryColor
    : KROPY_DEFAULT_BRANDING.primaryColor;
  const accent = isValidHex(branding.accentColor)
    ? branding.accentColor
    : KROPY_DEFAULT_BRANDING.accentColor;

  const isDefaultPrimary = primary.toLowerCase() === KROPY_DEFAULT_BRANDING.primaryColor;
  const isDefaultAccent = accent.toLowerCase() === KROPY_DEFAULT_BRANDING.accentColor;

  if (!isDefaultPrimary) {
    const { r, g, b } = hexToRgb(primary);
    palette.primary = primary;
    palette.primaryHover = darkenHex(primary, 0.85);
    palette.primarySoft =
      resolvedTheme === 'dark'
        ? `rgba(${r}, ${g}, ${b}, 0.16)`
        : `rgba(${r}, ${g}, ${b}, 0.10)`;
    palette.primaryContrast = getContrastColor(primary);
    palette.primaryText = getReadablePrimaryText(primary, resolvedTheme);
  }

  if (!isDefaultAccent) {
    palette.accent = accent;
  }

  return palette;
}

function readCachedBranding(): Partial<TenantBranding> | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(LOCAL_BRANDING_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<CachedTenantBranding> | null;
    if (!parsed || !parsed.branding || typeof parsed.branding !== 'object') return undefined;

    const currentSlug = resolveSlugFromLocation();
    if (parsed.publicSlug) {
      if (parsed.publicSlug !== currentSlug) return undefined;
    } else if (currentSlug) {
      const queryTenant = new URLSearchParams(window.location.search).get('tenant')?.trim();
      if (queryTenant) return undefined;
    }

    const b = parsed.branding;
    return {
      displayName: typeof b.displayName === 'string' ? b.displayName : undefined,
      logoUrl: typeof b.logoUrl === 'string' ? b.logoUrl : undefined,
      primaryColor: isValidHex(b.primaryColor) ? b.primaryColor : undefined,
      accentColor: isValidHex(b.accentColor) ? b.accentColor : undefined,
      themeMode:
        b.themeMode === 'light' || b.themeMode === 'dark' || b.themeMode === 'system'
          ? b.themeMode
          : undefined,
    };
  } catch {
    return undefined;
  }
}

function writeCachedBranding(branding: TenantBranding, publicSlug: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: CachedTenantBranding = {
      branding: {
        displayName: branding.displayName,
        logoUrl: branding.logoUrl,
        primaryColor: isValidHex(branding.primaryColor)
          ? branding.primaryColor
          : KROPY_DEFAULT_BRANDING.primaryColor,
        accentColor: isValidHex(branding.accentColor)
          ? branding.accentColor
          : KROPY_DEFAULT_BRANDING.accentColor,
        themeMode: branding.themeMode ?? 'light',
      },
      publicSlug,
      cssVars: {
        light: computeCssPalette(branding, 'light'),
        dark: computeCssPalette(branding, 'dark'),
      },
    };
    window.localStorage.setItem(LOCAL_BRANDING_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function clearCachedBranding(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LOCAL_BRANDING_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

function applyCssVariables(branding: TenantBranding, resolvedTheme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  if (resolvedTheme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }

  const palette = computeCssPalette(branding, resolvedTheme);

  if (!palette.primary) {
    root.style.removeProperty('--color-primary');
    root.style.removeProperty('--color-primary-hover');
    root.style.removeProperty('--color-primary-soft');
    root.style.removeProperty('--color-primary-contrast');
    root.style.removeProperty('--color-primary-text');
  } else {
    root.style.setProperty('--color-primary', palette.primary);
    root.style.setProperty('--color-primary-hover', palette.primaryHover ?? palette.primary);
    root.style.setProperty('--color-primary-soft', palette.primarySoft ?? '');
    root.style.setProperty('--color-primary-contrast', palette.primaryContrast ?? '#ffffff');
    root.style.setProperty('--color-primary-text', palette.primaryText ?? palette.primary);
  }

  if (!palette.accent) {
    root.style.removeProperty('--color-accent');
  } else {
    root.style.setProperty('--color-accent', palette.accent);
  }

  const titleName = branding.displayName?.trim() || 'Kropy';
  document.title = `${titleName} — SaaS Portal`;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<TenantSettings>(() => {
    const cached = readCachedBranding();
    return cached
      ? mergeSettings({ branding: { ...KROPY_DEFAULT_BRANDING, ...cached } })
      : mergeSettings();
  });
  const [previewBranding, setPreviewBranding] = useState<Partial<TenantBranding> | null>(null);
  const [tenantMeta, setTenantMeta] = useState<TenantMeta | null>(null);
  const [canEditSettings, setCanEditSettings] = useState<boolean>(false);
  const [canEditFeatures, setCanEditFeatures] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [localThemeOverride, setLocalThemeOverride] = useState<'light' | 'dark' | null>(() => {
    try {
      const saved = window.localStorage.getItem(LOCAL_THEME_KEY);
      return saved === 'light' || saved === 'dark' ? saved : null;
    } catch {
      return null;
    }
  });
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDark());

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const reloadSettings = useCallback(async (opts?: { allowUnauthenticated?: boolean }) => {
    setIsLoading(true);
    try {
      const res = await bffClient.getSettings({
        silent: true,
        skipUnauthorizedHandler: opts?.allowUnauthenticated,
      });
      const merged = mergeSettings(res.settings);
      setSettings(merged);
      writeCachedBranding(merged.branding, null);
      setTenantMeta({
        tenantId: res.tenantId,
        slug: res.slug,
        name: res.name,
      });
      setCanEditSettings(Boolean(res.canEdit));
      setCanEditFeatures(Boolean(res.canEditFeatures));
    } catch {
      // Not authenticated or settings unavailable: try public branding by ?tenant= / subdomain
      setTenantMeta(null);
      setCanEditSettings(false);
      setCanEditFeatures(false);
      const slug = resolveSlugFromLocation();
      if (slug) {
        try {
          const pub = await bffClient.getPublicBranding(slug);
          const mergedPublic = mergeSettings({
            branding: { ...KROPY_DEFAULT_BRANDING, ...pub.branding },
          });
          setSettings(mergedPublic);
          writeCachedBranding(mergedPublic.branding, slug);
        } catch {
          clearCachedBranding();
          setSettings(mergeSettings());
        }
      } else {
        clearCachedBranding();
        setSettings(mergeSettings());
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  const effectiveBranding = useMemo<TenantBranding>(
    () => ({
      ...settings.branding,
      ...(previewBranding ?? {}),
    }),
    [settings.branding, previewBranding],
  );

  const resolvedTheme = useMemo<'light' | 'dark'>(() => {
    if (previewBranding?.themeMode) {
      const mode: ThemeMode = previewBranding.themeMode;
      if (mode === 'system') return systemDark ? 'dark' : 'light';
      return mode;
    }
    if (localThemeOverride) return localThemeOverride;
    const mode: ThemeMode = settings.branding.themeMode ?? 'light';
    if (mode === 'system') return systemDark ? 'dark' : 'light';
    return mode;
  }, [previewBranding?.themeMode, localThemeOverride, settings.branding.themeMode, systemDark]);

  useEffect(() => {
    applyCssVariables(effectiveBranding, resolvedTheme);
  }, [effectiveBranding, resolvedTheme]);

  const toggleTheme = useCallback(
    (event?: ReactMouseEvent<HTMLElement>) => {
      const next: 'light' | 'dark' = resolvedTheme === 'dark' ? 'light' : 'dark';
      const persist = () => {
        try {
          window.localStorage.setItem(LOCAL_THEME_KEY, next);
        } catch {
          // ignore storage errors
        }
      };

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      const doc = document as Document & {
        startViewTransition?: (callback: () => void) => { ready: Promise<void> };
      };

      if (typeof document === 'undefined' || !doc.startViewTransition || prefersReducedMotion) {
        setLocalThemeOverride(next);
        persist();
        return;
      }

      // Resolve ripple center from click coordinates or button center (for keyboard activation)
      let x = window.innerWidth - 48;
      let y = 32;
      if (event) {
        if (event.clientX === 0 && event.clientY === 0 && event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          x = rect.left + rect.width / 2;
          y = rect.top + rect.height / 2;
        } else {
          x = event.clientX;
          y = event.clientY;
        }
      }

      const endRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
      );

      const transition = doc.startViewTransition(() => {
        flushSync(() => {
          setLocalThemeOverride(next);
        });
        applyCssVariables(effectiveBranding, next);
      });

      persist();

      void transition.ready.then(() => {
        document.documentElement.animate(
          {
            clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`],
          },
          {
            duration: 480,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        );
      });
    },
    [resolvedTheme, effectiveBranding],
  );

  const applyPreview = useCallback((partialBranding: Partial<TenantBranding> | null) => {
    setPreviewBranding(partialBranding);
  }, []);

  const resetToKropy = useCallback(() => {
    setPreviewBranding({ ...KROPY_DEFAULT_BRANDING });
    setLocalThemeOverride(null);
    try {
      window.localStorage.removeItem(LOCAL_THEME_KEY);
    } catch {
      // ignore
    }
  }, []);

  /**
   * Completely wipes all tenant-scoped branding, settings, metadata, and theme overrides.
   * Called on logout and HTTP 401 so the next user in the same browser starts with clean defaults.
   */
  const clearTenantState = useCallback(() => {
    const defaults = mergeSettings();
    setSettings(defaults);
    setPreviewBranding(null);
    setTenantMeta(null);
    setCanEditSettings(false);
    setCanEditFeatures(false);
    setLocalThemeOverride(null);
    try {
      window.localStorage.removeItem(LOCAL_THEME_KEY);
    } catch {
      // ignore
    }
    clearCachedBranding();
    applyCssVariables(defaults.branding, 'light');
  }, []);

  const updateSettings = useCallback(
    async (patch: TenantSettingsUpdate): Promise<TenantSettings> => {
      const res = await bffClient.updateSettings(patch);
      const merged = mergeSettings(res.settings);
      setSettings(merged);
      writeCachedBranding(merged.branding, null);
      setPreviewBranding(null);
      if (patch.branding?.themeMode) {
        setLocalThemeOverride(null);
        try {
          window.localStorage.removeItem(LOCAL_THEME_KEY);
        } catch {
          // ignore
        }
      }
      setTenantMeta({
        tenantId: res.tenantId,
        slug: res.slug,
        name: res.name,
      });
      setCanEditSettings(Boolean(res.canEdit));
      setCanEditFeatures(Boolean(res.canEditFeatures));
      return merged;
    },
    [],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      settings: {
        ...settings,
        branding: effectiveBranding,
      },
      tenantMeta,
      canEditSettings,
      canEditFeatures,
      resolvedTheme,
      isLoading,
      toggleTheme,
      updateSettings,
      resetToKropy,
      clearTenantState,
      applyPreview,
      reloadSettings,
    }),
    [
      settings,
      effectiveBranding,
      tenantMeta,
      canEditSettings,
      canEditFeatures,
      resolvedTheme,
      isLoading,
      toggleTheme,
      updateSettings,
      resetToKropy,
      clearTenantState,
      applyPreview,
      reloadSettings,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
