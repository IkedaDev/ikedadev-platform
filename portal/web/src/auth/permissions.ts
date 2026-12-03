import { useMemo } from 'react';
import type { NavSection } from '../components/Sidebar';
import type { AuthUser, BffHealth, MediaContext, TenantFeatures } from '../types/api';

export interface EffectiveFeatures extends TenantFeatures {
  media: boolean;
}

function isModuleMounted(upstream: { ok: boolean; status: number } | undefined): boolean {
  // When a monolith feature is not compiled, the module's /health returns HTTP 404.
  return upstream?.status !== 404;
}

/**
 * Combines tenant-configured feature flags with backend-compiled module availability
 * (`health.upstreams`). Modules returning 404 (not compiled in Lite/custom monolith builds)
 * are automatically hidden from navigation and blocked in routes.
 */
export function resolveEffectiveFeatures(
  features: TenantFeatures,
  health?: BffHealth | null,
): EffectiveFeatures {
  const up = health?.upstreams;
  return {
    crm: features.crm !== false && isModuleMounted(up?.crm),
    catalog: features.catalog !== false && isModuleMounted(up?.catalog),
    events: features.events !== false && isModuleMounted(up?.events),
    bookings: features.bookings !== false && isModuleMounted(up?.bookings),
    content: features.content !== false && isModuleMounted(up?.content),
    media: features.media !== false && isModuleMounted(up?.media),
    telemetry: features.telemetry !== false && isModuleMounted(up?.telemetry),
  };
}

export type Permission =
  | 'platform:tenants:manage'
  | 'admin:tenant'
  | 'settings:read'
  | 'settings:write'
  | 'identity:read'
  | 'identity:write'
  | 'crm:read'
  | 'crm:write'
  | 'catalog:read'
  | 'catalog:write'
  | 'events:read'
  | 'events:write'
  | 'bookings:read'
  | 'bookings:write'
  | 'telemetry:read'
  | 'telemetry:write'
  | 'content:read'
  | 'content:write'
  | 'content:publish'
  | 'media:read'
  | 'media:write'
  | 'media:delete'
  | 'media:branding:write';

function buildRoleSet(roles: string[] | undefined | null): Set<string> {
  return new Set((roles ?? []).map((r) => r.trim()).filter(Boolean));
}

function hasAny(set: Set<string>, allowed: readonly string[]): boolean {
  if (set.size === 0) return false;
  if (set.has('*')) return true;
  return allowed.some((r) => set.has(r));
}

export function isPlatformAdminRoles(roles: string[] | undefined | null): boolean {
  return hasAny(buildRoleSet(roles), ['platform:admin']);
}

export function isAdminRoles(roles: string[] | undefined | null): boolean {
  return hasAny(buildRoleSet(roles), ['tenant:admin', 'platform:admin']);
}

export function can(user: AuthUser | null | undefined, permission: Permission): boolean {
  if (!user) return false;
  const set = buildRoleSet(user.roles);
  const platformAdmin = hasAny(set, ['platform:admin']);
  const admin = hasAny(set, ['tenant:admin', 'platform:admin']);

  switch (permission) {
    case 'platform:tenants:manage':
      return platformAdmin;

    case 'admin:tenant':
    case 'settings:read':
    case 'settings:write':
    case 'identity:read':
    case 'identity:write':
    case 'media:branding:write':
      return admin;

    case 'crm:read':
    case 'catalog:read':
    case 'events:read':
    case 'bookings:read':
      return true;

    case 'crm:write':
      return admin || hasAny(set, ['crm:write']);

    case 'catalog:write':
      return admin || hasAny(set, ['catalog:write']);

    case 'events:write':
      return admin || hasAny(set, ['events:write']);

    case 'bookings:write':
      return admin || hasAny(set, ['bookings:write']);

    case 'telemetry:read':
      return admin || hasAny(set, ['telemetry:read']);

    case 'telemetry:write':
      return admin || hasAny(set, ['telemetry:write']);

    case 'content:publish':
      return admin || hasAny(set, ['content:publish']);

    case 'content:write':
      return admin || hasAny(set, ['content:publish', 'content:write']);

    case 'content:read':
      return admin || hasAny(set, ['content:publish', 'content:write', 'content:read']);

    case 'media:delete':
      return admin || hasAny(set, ['media:delete']);

    case 'media:write':
      return admin || hasAny(set, ['media:delete', 'media:write']);

    case 'media:read':
      return admin || hasAny(set, ['media:delete', 'media:write', 'media:read']);
  }
}

export function canWriteMediaContext(
  user: AuthUser | null | undefined,
  context: MediaContext,
): boolean {
  if (context === 'branding') {
    return can(user, 'media:branding:write');
  }
  return can(user, 'media:write');
}

export function canAccessSection(
  user: AuthUser | null | undefined,
  section: NavSection,
  features: TenantFeatures,
  health?: BffHealth | null,
): boolean {
  if (!user) return false;
  const effective = resolveEffectiveFeatures(features, health);

  switch (section) {
    case 'dashboard':
      return true;
    case 'clients':
      return effective.crm && can(user, 'crm:read');
    case 'catalog':
      return effective.catalog && can(user, 'catalog:read');
    case 'bookings':
      return effective.bookings && can(user, 'bookings:read');
    case 'content':
    case 'site-sections':
      return effective.content && can(user, 'content:read');
    case 'media':
      return effective.media && can(user, 'media:read');
    case 'telemetry':
      return effective.telemetry && can(user, 'telemetry:read');
    case 'identity':
      return can(user, 'identity:read');
    case 'settings':
      return can(user, 'settings:read');
    case 'platform-tenants':
      return can(user, 'platform:tenants:manage');
  }
}

export function usePermissions(user: AuthUser | null | undefined) {
  return useMemo(
    () => ({
      isPlatformAdmin: isPlatformAdminRoles(user?.roles),
      isAdmin: isAdminRoles(user?.roles),
      can: (permission: Permission) => can(user, permission),
      canWriteMediaContext: (context: MediaContext) => canWriteMediaContext(user, context),
      canAccessSection: (
        section: NavSection,
        features: TenantFeatures,
        health?: BffHealth | null,
      ) => canAccessSection(user, section, features, health),
    }),
    [user],
  );
}
