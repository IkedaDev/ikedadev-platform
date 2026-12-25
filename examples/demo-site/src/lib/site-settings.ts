import type { SiteSettings } from '@ikedadev/sdk';
import { sanitizeImageUrl } from './url';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const THEME_PRESETS = {
  botanical: {
    bg: '#f7f5f0',
    surface: '#ffffff',
    surfaceAlt: '#efece4',
    primary: '#2d6a4f',
    primaryDark: '#1b4332',
    primarySoft: '#e6f2ec',
  },
  sand: {
    bg: '#faf6ef',
    surface: '#ffffff',
    surfaceAlt: '#f1e7d8',
    primary: '#8c5a3c',
    primaryDark: '#5c3822',
    primarySoft: '#f6ebe2',
  },
  slate: {
    bg: '#f4f6f8',
    surface: '#ffffff',
    surfaceAlt: '#e8edf2',
    primary: '#1e4e68',
    primaryDark: '#123244',
    primarySoft: '#e5f0f6',
  },
  midnight: {
    bg: '#f3f4f6',
    surface: '#ffffff',
    surfaceAlt: '#e5e7eb',
    primary: '#3730a3',
    primaryDark: '#1e1b4b',
    primarySoft: '#eef2ff',
  },
} as const;

export type AllowedThemePreset = keyof typeof THEME_PRESETS;

export interface ResolvedSiteSettings {
  brandName: string;
  tagline: string;
  seoTitle: string;
  seoDescription: string;
  logoUrl: string | null;
  ogImageUrl: string | null;
  themePreset: AllowedThemePreset;
  primaryColor: string;
  accentColor: string;
  cssVariables: string;
}

function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeText(raw: unknown, fallback: string, maxLen = 160): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function resolveThemePreset(raw: unknown): AllowedThemePreset {
  if (typeof raw === 'string' && raw in THEME_PRESETS) {
    return raw as AllowedThemePreset;
  }
  return 'botanical';
}

export function resolveSiteSettings(
  settings: SiteSettings | null,
  allowHttpUrls = false,
): ResolvedSiteSettings {
  const values = (settings?.values ?? {}) as Record<string, unknown>;
  const themePreset = resolveThemePreset(values.theme_preset);
  const preset = THEME_PRESETS[themePreset];

  const primaryColor = sanitizeHexColor(values.primary_color, preset.primary);
  const accentColor = sanitizeHexColor(values.accent_color, preset.primaryDark);
  const brandName = sanitizeText(values.site_name, 'Kōan Studio', 80);
  const tagline = sanitizeText(
    values.tagline,
    'Bienestar, Terapias & Tienda Botánica',
    120,
  );
  const seoTitle = sanitizeText(
    values.seo_title,
    `${brandName} — ${tagline}`,
    120,
  );
  const seoDescription = sanitizeText(
    values.seo_description,
    'Terapias corporales, aromaterapia clínica y cosmética botánica artesanal en Santiago.',
    220,
  );
  const logoUrl = sanitizeImageUrl(
    typeof values.logo_url === 'string' ? values.logo_url : null,
    allowHttpUrls,
  );
  const ogImageUrl = sanitizeImageUrl(
    typeof values.og_image_url === 'string' ? values.og_image_url : null,
    allowHttpUrls,
  );

  const cssVariables = [
    `--bg: ${preset.bg}`,
    `--surface: ${preset.surface}`,
    `--surface-alt: ${preset.surfaceAlt}`,
    `--primary: ${primaryColor}`,
    `--primary-dark: ${accentColor}`,
    `--primary-soft: ${preset.primarySoft}`,
  ].join('; ');

  return {
    brandName,
    tagline,
    seoTitle,
    seoDescription,
    logoUrl,
    ogImageUrl,
    themePreset,
    primaryColor,
    accentColor,
    cssVariables,
  };
}
