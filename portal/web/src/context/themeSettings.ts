import type { TenantBranding, TenantSettings } from '../types/api';
import { sanitizeLogoUrl } from '../utils/url';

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
    inventory: false,
    customer_auth: false,
  },
};

export function mergeSettings(raw?: Partial<TenantSettings>): TenantSettings {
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
      inventory: rawFeatures?.inventory ?? KROPY_DEFAULT_SETTINGS.features.inventory,
      customer_auth: rawFeatures?.customer_auth ?? KROPY_DEFAULT_SETTINGS.features.customer_auth,
    },
  };
}
