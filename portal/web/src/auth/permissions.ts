import { useMemo } from 'react';
import type { NavSection } from '../components/Sidebar';
import type { AuthUser, BffHealth, MediaContext, TenantFeatures } from '../types/api';

export interface EffectiveFeatures extends TenantFeatures {
  gallery: boolean;
  media: boolean;
  billing: boolean;
  notifications: boolean;
  offers: boolean;
  inventory: boolean;
  customer_auth: boolean;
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
  const contentMounted = isModuleMounted(up?.content);
  const legacyContent = typeof features.content === 'boolean' ? features.content : undefined;
  const blogFlag = features.blog ?? legacyContent ?? true;
  const siteSectionsFlag = features.site_sections ?? legacyContent ?? true;
  return {
    crm: features.crm !== false && isModuleMounted(up?.crm),
    catalog: features.catalog !== false && isModuleMounted(up?.catalog),
    events: features.events !== false && isModuleMounted(up?.events),
    bookings: features.bookings !== false && isModuleMounted(up?.bookings),
    blog: blogFlag !== false && contentMounted,
    site_sections: siteSectionsFlag !== false && contentMounted,
    gallery: features.gallery === true && contentMounted,
    media: features.media !== false && isModuleMounted(up?.media),
    telemetry: features.telemetry !== false && isModuleMounted(up?.telemetry),
    billing: features.billing === true && isModuleMounted(up?.billing),
    notifications: features.notifications === true && isModuleMounted(up?.notifications),
    offers: features.offers === true && isModuleMounted(up?.offers),
    inventory: features.inventory === true && isModuleMounted(up?.inventory),
    customer_auth: features.customer_auth === true && isModuleMounted(up?.identity),
  };
}

export type Permission =
  | 'platform:tenants:manage'
  | 'admin:tenant'
  | 'settings:read'
  | 'settings:write'
  | 'identity:read'
  | 'identity:write'
  | 'customer_auth:read'
  | 'customer_auth:write'
  | 'crm:read'
  | 'crm:write'
  | 'catalog:read'
  | 'catalog:write'
  | 'catalog:webhooks:read'
  | 'catalog:webhooks:write'
  | 'events:read'
  | 'events:write'
  | 'bookings:read'
  | 'bookings:write'
  | 'billing:read'
  | 'billing:write'
  | 'billing:refund'
  | 'billing:gateways:write'
  | 'notifications:read'
  | 'notifications:send'
  | 'notifications:config:write'
  | 'offers:read'
  | 'offers:redeem'
  | 'offers:write'
  | 'offers:webhooks:read'
  | 'offers:webhooks:write'
  | 'inventory:read'
  | 'inventory:write'
  | 'inventory:manage'
  | 'telemetry:read'
  | 'telemetry:write'
  | 'content:read'
  | 'content:write'
  | 'content:publish'
  | 'content:blog:read'
  | 'content:blog:write'
  | 'content:blog:publish'
  | 'content:sections:read'
  | 'content:sections:write'
  | 'content:sections:publish'
  | 'content:gallery:read'
  | 'content:gallery:write'
  | 'content:gallery:publish'
  | 'content:webhooks:read'
  | 'content:webhooks:write'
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

export function formatPrimaryRoleLabel(roles: string[] | undefined | null): string {
  const set = buildRoleSet(roles);
  if (set.has('platform:admin') || set.has('*')) return 'Super Admin';
  if (set.has('tenant:admin')) return 'Administrador';
  return 'Colaborador';
}

export interface ViewAsTargetSummary {
  id: string;
  roles: string[];
  is_active: boolean;
}

/**
 * UI authorization helper aligned 1:1 with BFF `canViewAsTarget`:
 * - Only `platform:admin` or `tenant:admin` may preview another user.
 * - Cannot preview self or inactive users.
 * - Nobody can preview `platform:admin` or `*`.
 * - `tenant:admin` (non-platform) can only preview `tenant:member` / collaborators, never another `tenant:admin`.
 */
export function canViewAsUser(
  currentUser: Pick<AuthUser, 'id' | 'roles'> | null | undefined,
  targetUser: ViewAsTargetSummary | null | undefined,
): boolean {
  if (!currentUser || !targetUser) return false;
  if (!targetUser.is_active) return false;
  if (targetUser.id === currentUser.id) return false;

  const callerIsPlatform = isPlatformAdminRoles(currentUser.roles);
  const callerIsAdmin = isAdminRoles(currentUser.roles);
  if (!callerIsAdmin) return false;

  const targetRoles = buildRoleSet(targetUser.roles);
  if (targetRoles.has('platform:admin') || targetRoles.has('*')) {
    return false;
  }

  if (!callerIsPlatform && targetRoles.has('tenant:admin')) {
    return false;
  }

  return true;
}

export function isSuspendedBillingOnly(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  return user.tenant_status?.toUpperCase() === 'SUSPENDED' && !isPlatformAdminRoles(user.roles);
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

    case 'customer_auth:write':
      return admin || hasAny(set, ['customer_auth:write']);

    case 'customer_auth:read':
      return admin || hasAny(set, ['customer_auth:write', 'customer_auth:read']);

    case 'crm:read':
      return admin || hasAny(set, ['crm:write', 'crm:read']);

    case 'catalog:read':
      return admin || hasAny(set, ['catalog:write', 'catalog:read']);

    case 'events:read':
      return admin || hasAny(set, ['events:write', 'events:read']);

    case 'bookings:read':
      return admin || hasAny(set, ['bookings:write', 'bookings:read']);

    case 'crm:write':
      return admin || hasAny(set, ['crm:write']);

    case 'catalog:write':
      return admin || hasAny(set, ['catalog:write']);

    case 'catalog:webhooks:write':
      return admin || hasAny(set, ['catalog:webhooks:write']);

    case 'catalog:webhooks:read':
      return admin || hasAny(set, ['catalog:webhooks:write', 'catalog:webhooks:read']);

    case 'events:write':
      return admin || hasAny(set, ['events:write']);

    case 'bookings:write':
      return admin || hasAny(set, ['bookings:write']);

    case 'billing:gateways:write':
      return admin || hasAny(set, ['billing:gateways:write']);

    case 'billing:refund':
      return admin || hasAny(set, ['billing:refund', 'billing:write']);

    case 'billing:write':
      return admin || hasAny(set, ['billing:write']);

    case 'billing:read':
      return (
        admin ||
        hasAny(set, ['billing:write', 'billing:read', 'billing:refund', 'billing:gateways:write'])
      );

    case 'notifications:config:write':
      return admin || hasAny(set, ['notifications:config:write', 'notifications:write']);

    case 'notifications:send':
      return (
        admin ||
        hasAny(set, ['notifications:config:write', 'notifications:write', 'notifications:send'])
      );

    case 'notifications:read':
      return (
        admin ||
        hasAny(set, [
          'notifications:config:write',
          'notifications:write',
          'notifications:send',
          'notifications:read',
        ])
      );

    case 'offers:write':
      return admin || hasAny(set, ['offers:write']);

    case 'offers:redeem':
      return admin || hasAny(set, ['offers:write', 'offers:redeem']);

    case 'offers:read':
      return admin || hasAny(set, ['offers:write', 'offers:redeem', 'offers:read']);

    case 'offers:webhooks:write':
      return admin || hasAny(set, ['offers:webhooks:write']);

    case 'offers:webhooks:read':
      return admin || hasAny(set, ['offers:webhooks:write', 'offers:webhooks:read']);

    case 'inventory:manage':
      return admin || hasAny(set, ['inventory:manage']);

    case 'inventory:write':
      return admin || hasAny(set, ['inventory:manage', 'inventory:write']);

    case 'inventory:read':
      return admin || hasAny(set, ['inventory:manage', 'inventory:write', 'inventory:read']);

    case 'telemetry:read':
      return admin || hasAny(set, ['telemetry:read']);

    case 'telemetry:write':
      return admin || hasAny(set, ['telemetry:write']);

    case 'content:publish':
      return admin || hasAny(set, ['content:publish']);

    case 'content:blog:publish':
      return admin || hasAny(set, ['content:publish', 'content:blog:publish']);

    case 'content:blog:write':
      return (
        admin ||
        hasAny(set, ['content:publish', 'content:blog:publish', 'content:write', 'content:blog:write'])
      );

    case 'content:blog:read':
      return (
        admin ||
        hasAny(set, [
          'content:publish',
          'content:blog:publish',
          'content:write',
          'content:blog:write',
          'content:read',
          'content:blog:read',
        ])
      );

    case 'content:sections:publish':
      return admin || hasAny(set, ['content:publish', 'content:sections:publish']);

    case 'content:sections:write':
      return (
        admin ||
        hasAny(set, [
          'content:publish',
          'content:sections:publish',
          'content:write',
          'content:sections:write',
        ])
      );

    case 'content:sections:read':
      return (
        admin ||
        hasAny(set, [
          'content:publish',
          'content:sections:publish',
          'content:write',
          'content:sections:write',
          'content:read',
          'content:sections:read',
        ])
      );

    case 'content:gallery:publish':
      return admin || hasAny(set, ['content:publish', 'content:gallery:publish']);

    case 'content:gallery:write':
      return (
        admin ||
        hasAny(set, [
          'content:publish',
          'content:gallery:publish',
          'content:write',
          'content:gallery:write',
        ])
      );

    case 'content:gallery:read':
      return (
        admin ||
        hasAny(set, [
          'content:publish',
          'content:gallery:publish',
          'content:write',
          'content:gallery:write',
          'content:read',
          'content:gallery:read',
        ])
      );

    case 'content:webhooks:write':
      return admin || hasAny(set, ['content:publish', 'content:webhooks:write']);

    case 'content:webhooks:read':
      return admin || hasAny(set, ['content:publish', 'content:webhooks:write', 'content:webhooks:read']);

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
  if (isSuspendedBillingOnly(user)) {
    return section === 'my-plan';
  }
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
    case 'billing':
      return effective.billing && can(user, 'billing:read');
    case 'offers':
      return effective.offers && can(user, 'offers:read');
    case 'inventory':
      return effective.inventory && can(user, 'inventory:read');
    case 'notifications':
      return effective.notifications && can(user, 'notifications:read');
    case 'content':
      return effective.blog && can(user, 'content:blog:read');
    case 'site-sections':
      return effective.site_sections && can(user, 'content:sections:read');
    case 'gallery':
      return effective.gallery && can(user, 'content:gallery:read');
    case 'media':
      return effective.media && can(user, 'media:read');
    case 'telemetry':
      return effective.telemetry && can(user, 'telemetry:read');
    case 'identity':
      return can(user, 'identity:read');
    case 'customer-auth':
      return effective.customer_auth && can(user, 'customer_auth:read');
    case 'publishing': {
      const contentActive = effective.blog || effective.site_sections || effective.gallery;
      return (
        (contentActive && can(user, 'content:webhooks:read')) ||
        (effective.catalog && can(user, 'catalog:webhooks:read')) ||
        (effective.offers && can(user, 'offers:webhooks:read'))
      );
    }
    case 'settings':
      return can(user, 'settings:read');
    case 'my-plan':
      return can(user, 'admin:tenant') && isModuleMounted(health?.upstreams?.billing);
    case 'platform-tenants':
      return can(user, 'platform:tenants:manage');
    case 'platform-billing':
      return can(user, 'platform:tenants:manage') && isModuleMounted(health?.upstreams?.billing);
    case 'platform-notifications':
      return (
        can(user, 'platform:tenants:manage') && isModuleMounted(health?.upstreams?.notifications)
      );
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
