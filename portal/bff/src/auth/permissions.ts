import type { Context, MiddlewareHandler } from 'hono';
import type { MediaContext } from '../types/platform.js';

function normalizeRoles(roles: string[] | undefined): Set<string> {
  return new Set((roles ?? []).map((r) => r.trim()).filter(Boolean));
}

export function hasAnyRole(roles: string[] | undefined, allowed: readonly string[]): boolean {
  const set = normalizeRoles(roles);
  if (set.size === 0) return false;
  if (set.has('*')) return true;
  return allowed.some((role) => set.has(role));
}

export function isPlatformAdmin(roles: string[] | undefined): boolean {
  return hasAnyRole(roles, ['platform:admin']);
}

export function isTenantAdmin(roles: string[] | undefined): boolean {
  return hasAnyRole(roles, ['tenant:admin', 'platform:admin']);
}

export interface ViewAsTargetCandidate {
  id: string;
  roles: string[];
  is_active: boolean;
}

export type ViewAsValidationResult =
  | { ok: true }
  | { ok: false; status: 403 | 422; code: string; message: string };

/**
 * Enforces the P0 authorization matrix for read-only "View As" preview:
 * - Only `platform:admin` or `tenant:admin` may initiate `viewAs`.
 * - Nobody can preview themselves (`422`).
 * - Target user must be active (`422`).
 * - Nobody can preview a `platform:admin` or wildcard `*` user (`403`).
 * - A `tenant:admin` (non-platform) can only preview `tenant:member` / staff users, never another `tenant:admin` (`403`).
 */
export function canViewAsTarget(
  realRoles: string[] | undefined,
  realUserId: string,
  target: ViewAsTargetCandidate,
): ViewAsValidationResult {
  const callerIsPlatform = isPlatformAdmin(realRoles);
  const callerIsAdmin = isTenantAdmin(realRoles);
  if (!callerIsAdmin) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Solo un administrador puede activar el modo de vista previa.',
    };
  }

  if (target.id === realUserId) {
    return {
      ok: false,
      status: 422,
      code: 'VIEW_AS_SELF_FORBIDDEN',
      message: 'No puedes previsualizar tu propia cuenta.',
    };
  }

  if (!target.is_active) {
    return {
      ok: false,
      status: 422,
      code: 'VIEW_AS_INACTIVE_USER',
      message: 'No puedes previsualizar un usuario inactivo.',
    };
  }

  const targetRoles = normalizeRoles(target.roles);
  if (targetRoles.has('platform:admin') || targetRoles.has('*')) {
    return {
      ok: false,
      status: 403,
      code: 'VIEW_AS_FORBIDDEN_TARGET',
      message: 'No está permitido previsualizar a un administrador de plataforma.',
    };
  }

  if (!callerIsPlatform && targetRoles.has('tenant:admin')) {
    return {
      ok: false,
      status: 403,
      code: 'VIEW_AS_FORBIDDEN_TARGET',
      message: 'Un administrador de negocio solo puede previsualizar a colaboradores.',
    };
  }

  return { ok: true };
}

export function canReadIdentityUsers(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles);
}

export function canWriteCustomerAuth(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['customer_auth:write']);
}

export function canReadCustomerAuth(roles: string[] | undefined): boolean {
  return canWriteCustomerAuth(roles) || hasAnyRole(roles, ['customer_auth:read']);
}

export function canWriteEvents(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['events:write']);
}

export function canReadEvents(roles: string[] | undefined): boolean {
  return canWriteEvents(roles) || hasAnyRole(roles, ['events:read']);
}

export function canWriteCrm(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['crm:write']);
}

export function canReadCrm(roles: string[] | undefined): boolean {
  return canWriteCrm(roles) || hasAnyRole(roles, ['crm:read']);
}

export function canWriteCatalog(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['catalog:write']);
}

export function canReadCatalog(roles: string[] | undefined): boolean {
  return canWriteCatalog(roles) || hasAnyRole(roles, ['catalog:read']);
}

export function canManageCatalogWebhooks(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['catalog:webhooks:write']);
}

export function canReadCatalogWebhooks(roles: string[] | undefined): boolean {
  return canManageCatalogWebhooks(roles) || hasAnyRole(roles, ['catalog:webhooks:read']);
}

export function canWriteBookings(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['bookings:write']);
}

export function canReadBookings(roles: string[] | undefined): boolean {
  return canWriteBookings(roles) || hasAnyRole(roles, ['bookings:read']);
}

export function canManageBillingGateways(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['billing:gateways:write']);
}

export function canRefundBilling(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['billing:refund', 'billing:write']);
}

export function canWriteBilling(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['billing:write']);
}

export function canReadBilling(roles: string[] | undefined): boolean {
  return (
    isTenantAdmin(roles) ||
    hasAnyRole(roles, ['billing:write', 'billing:read', 'billing:refund', 'billing:gateways:write'])
  );
}

export function canManageNotificationsConfig(roles: string[] | undefined): boolean {
  return (
    isTenantAdmin(roles) || hasAnyRole(roles, ['notifications:config:write', 'notifications:write'])
  );
}

export function canSendNotifications(roles: string[] | undefined): boolean {
  return canManageNotificationsConfig(roles) || hasAnyRole(roles, ['notifications:send']);
}

export function canReadNotifications(roles: string[] | undefined): boolean {
  return canSendNotifications(roles) || hasAnyRole(roles, ['notifications:read']);
}

export function canWriteOffers(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['offers:write']);
}

export function canRedeemOffers(roles: string[] | undefined): boolean {
  return canWriteOffers(roles) || hasAnyRole(roles, ['offers:redeem']);
}

export function canReadOffers(roles: string[] | undefined): boolean {
  return canRedeemOffers(roles) || hasAnyRole(roles, ['offers:read']);
}

export function canManageOffersWebhooks(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['offers:webhooks:write']);
}

export function canReadOffersWebhooks(roles: string[] | undefined): boolean {
  return canManageOffersWebhooks(roles) || hasAnyRole(roles, ['offers:webhooks:read']);
}

export function canManageInventory(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['inventory:manage']);
}

export function canWriteInventory(roles: string[] | undefined): boolean {
  return canManageInventory(roles) || hasAnyRole(roles, ['inventory:write']);
}

export function canReadInventory(roles: string[] | undefined): boolean {
  return canWriteInventory(roles) || hasAnyRole(roles, ['inventory:read']);
}

export function canReadTelemetry(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['telemetry:read']);
}

export function canWriteTelemetry(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['telemetry:write']);
}

// Legacy broad content helpers (backwards compatibility)
export function canPublishContent(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['content:publish']);
}

export function canWriteContent(roles: string[] | undefined): boolean {
  return canPublishContent(roles) || hasAnyRole(roles, ['content:write']);
}

export function canReadContent(roles: string[] | undefined): boolean {
  return canWriteContent(roles) || hasAnyRole(roles, ['content:read']);
}

// Granular Blog helpers (content:blog:* + legacy content:*)
export function canPublishBlog(roles: string[] | undefined): boolean {
  return canPublishContent(roles) || hasAnyRole(roles, ['content:blog:publish']);
}

export function canWriteBlog(roles: string[] | undefined): boolean {
  return canPublishBlog(roles) || hasAnyRole(roles, ['content:blog:write', 'content:write']);
}

export function canReadBlog(roles: string[] | undefined): boolean {
  return canWriteBlog(roles) || hasAnyRole(roles, ['content:blog:read', 'content:read']);
}

// Granular Site Sections helpers (content:sections:* + legacy content:*)
export function canPublishSections(roles: string[] | undefined): boolean {
  return canPublishContent(roles) || hasAnyRole(roles, ['content:sections:publish']);
}

export function canWriteSections(roles: string[] | undefined): boolean {
  return (
    canPublishSections(roles) || hasAnyRole(roles, ['content:sections:write', 'content:write'])
  );
}

export function canReadSections(roles: string[] | undefined): boolean {
  return canWriteSections(roles) || hasAnyRole(roles, ['content:sections:read', 'content:read']);
}

// Granular Gallery helpers (content:gallery:* + legacy content:*)
export function canPublishGallery(roles: string[] | undefined): boolean {
  return canPublishContent(roles) || hasAnyRole(roles, ['content:gallery:publish']);
}

export function canWriteGallery(roles: string[] | undefined): boolean {
  return (
    canPublishGallery(roles) || hasAnyRole(roles, ['content:gallery:write', 'content:write'])
  );
}

export function canReadGallery(roles: string[] | undefined): boolean {
  return canWriteGallery(roles) || hasAnyRole(roles, ['content:gallery:read', 'content:read']);
}

// Granular Deploy Hooks (Webhooks SSG) helpers
export function canManageContentWebhooks(roles: string[] | undefined): boolean {
  return canPublishContent(roles) || hasAnyRole(roles, ['content:webhooks:write']);
}

export function canReadContentWebhooks(roles: string[] | undefined): boolean {
  return canManageContentWebhooks(roles) || hasAnyRole(roles, ['content:webhooks:read']);
}

export function canDeleteMedia(roles: string[] | undefined): boolean {
  return isTenantAdmin(roles) || hasAnyRole(roles, ['media:delete']);
}

export function canWriteMedia(roles: string[] | undefined): boolean {
  return canDeleteMedia(roles) || hasAnyRole(roles, ['media:write']);
}

export function canReadMedia(roles: string[] | undefined): boolean {
  return canWriteMedia(roles) || hasAnyRole(roles, ['media:read']);
}

export function canWriteMediaContext(
  roles: string[] | undefined,
  context: MediaContext,
): boolean {
  if (context === 'branding') {
    return isTenantAdmin(roles);
  }
  return canWriteMedia(roles);
}

// Commercial features that are strictly opt-in (default false even if `features` claim is omitted)
const STRICT_OPT_IN_FEATURES = new Set<string>(['customer_auth', 'inventory']);

// Commercial module entitlement checks (from JWT `features` claim)
export function hasFeature(features: string[] | undefined, feature: string): boolean {
  // When `features` is undefined (legacy tokens issued before `features` claim existed),
  // allow non-opt-in modules through so downstream Rust APIs remain the final authority,
  // while strictly opt-in modules like `customer_auth` remain disabled by default.
  if (features === undefined) {
    return !STRICT_OPT_IN_FEATURES.has(feature);
  }
  return features.includes(feature);
}

export function hasAnyFeature(features: string[] | undefined, required: readonly string[]): boolean {
  if (features === undefined) {
    return required.some((f) => !STRICT_OPT_IN_FEATURES.has(f));
  }
  return required.some((f) => features.includes(f));
}

export function moduleDisabledResponse(c: Context, feature: string) {
  return c.json(
    {
      success: false,
      code: 'MODULE_DISABLED',
      message: `El módulo "${feature}" no está activo para este negocio.`,
    },
    403,
  );
}

export function requireFeature(feature: string): MiddlewareHandler {
  return async (c, next) => {
    const features = c.get('features') as string[] | undefined;
    if (!hasFeature(features, feature)) {
      return moduleDisabledResponse(c, feature);
    }
    return next();
  };
}

export function requireAnyFeature(required: readonly string[]): MiddlewareHandler {
  return async (c, next) => {
    const features = c.get('features') as string[] | undefined;
    if (!hasAnyFeature(features, required)) {
      return moduleDisabledResponse(c, required.join(' / '));
    }
    return next();
  };
}

export function forbiddenResponse(c: Context, message: string) {
  return c.json(
    {
      success: false,
      code: 'FORBIDDEN',
      message,
    },
    403,
  );
}
