import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeSettings } from '../../context/themeSettings';
import type { AuthUser, BffHealth } from '../../types/api';
import { can, canAccessSection, canViewAsUser, resolveEffectiveFeatures } from '../permissions';

describe('canViewAsUser — UI authorization matrix for Read-Only View-As', () => {
  const platformAdmin = { id: 'u-plat-1', roles: ['platform:admin', 'tenant:admin'] };
  const otherPlatformAdmin = { id: 'u-plat-2', roles: ['platform:admin'], is_active: true };
  const wildcardUser = { id: 'u-wild', roles: ['*'], is_active: true };
  const tenantAdmin = { id: 'u-admin-1', roles: ['tenant:admin'] };
  const otherTenantAdmin = { id: 'u-admin-2', roles: ['tenant:admin'], is_active: true };
  const activeMember = { id: 'u-member-1', roles: ['tenant:member', 'crm:write'], is_active: true };
  const inactiveMember = { id: 'u-member-2', roles: ['tenant:member'], is_active: false };
  const staffActor = { id: 'u-member-1', roles: ['tenant:member', 'crm:write'] };

  it('allows platform:admin to preview active tenant:admin and active tenant:member', () => {
    assert.equal(canViewAsUser(platformAdmin, otherTenantAdmin), true);
    assert.equal(canViewAsUser(platformAdmin, activeMember), true);
  });

  it('blocks platform:admin from previewing self, another platform:admin, wildcard *, or inactive users', () => {
    assert.equal(
      canViewAsUser(platformAdmin, { id: platformAdmin.id, roles: ['tenant:member'], is_active: true }),
      false,
    );
    assert.equal(canViewAsUser(platformAdmin, otherPlatformAdmin), false);
    assert.equal(canViewAsUser(platformAdmin, wildcardUser), false);
    assert.equal(canViewAsUser(platformAdmin, inactiveMember), false);
  });

  it('allows tenant:admin to preview only active tenant:member users', () => {
    assert.equal(canViewAsUser(tenantAdmin, activeMember), true);
  });

  it('blocks tenant:admin from previewing another tenant:admin, platform:admin, self, or inactive users', () => {
    assert.equal(canViewAsUser(tenantAdmin, otherTenantAdmin), false);
    assert.equal(canViewAsUser(tenantAdmin, otherPlatformAdmin), false);
    assert.equal(canViewAsUser(tenantAdmin, wildcardUser), false);
    assert.equal(
      canViewAsUser(tenantAdmin, { id: tenantAdmin.id, roles: ['tenant:member'], is_active: true }),
      false,
    );
    assert.equal(canViewAsUser(tenantAdmin, inactiveMember), false);
  });

  it('blocks tenant:member (staff) from previewing anyone', () => {
    assert.equal(canViewAsUser(staffActor, otherTenantAdmin), false);
    assert.equal(canViewAsUser(staffActor, { id: 'u-member-3', roles: ['tenant:member'], is_active: true }), false);
    assert.equal(canViewAsUser(null, activeMember), false);
    assert.equal(canViewAsUser(tenantAdmin, null), false);
  });
});

describe('customer_auth visibility — ThemeProvider mergeSettings & canAccessSection', () => {
  const healthyLite: BffHealth = {
    status: 'healthy',
    service: 'portal-bff',
    timestamp: '2026-12-25T00:00:00Z',
    upstreams: {
      events: { ok: true, status: 200 },
      crm: { ok: true, status: 200 },
      identity: { ok: true, status: 200 },
      catalog: { ok: true, status: 200 },
      bookings: { ok: true, status: 200 },
      telemetry: { ok: false, status: 404 },
      content: { ok: true, status: 200 },
      media: { ok: true, status: 200 },
      billing: { ok: true, status: 200 },
      notifications: { ok: true, status: 200 },
      offers: { ok: true, status: 200 },
    },
  };

  const platformAdminOnDemo: AuthUser = {
    id: 'u-plat-1',
    email: 'admin@demo.ikedadev.com',
    name: 'Platform Admin',
    tenant_id: 'a1b2c3d4-0001-4000-8000-000000000001',
    home_tenant_id: '00000000-0000-4000-8000-000000000001',
    impersonating_tenant: {
      id: 'a1b2c3d4-0001-4000-8000-000000000001',
      slug: 'demo-showcase',
      name: 'Kōan Studio',
    },
    roles: ['platform:admin'],
    features: ['crm', 'catalog', 'customer_auth'],
  };

  const tenantAdminUser: AuthUser = {
    id: 'u-admin-1',
    email: 'admin@koanstudio.cl',
    name: 'Admin Kōan',
    tenant_id: 'a1b2c3d4-0001-4000-8000-000000000001',
    roles: ['tenant:admin'],
    features: ['crm', 'customer_auth'],
  };

  const staffWithRead: AuthUser = {
    id: 'u-staff-1',
    email: 'staff@koanstudio.cl',
    name: 'Staff Reader',
    tenant_id: 'a1b2c3d4-0001-4000-8000-000000000001',
    roles: ['tenant:member', 'customer_auth:read'],
    features: ['customer_auth'],
  };

  const staffWithoutScope: AuthUser = {
    id: 'u-staff-2',
    email: 'other@koanstudio.cl',
    name: 'Staff Basic',
    tenant_id: 'a1b2c3d4-0001-4000-8000-000000000001',
    roles: ['tenant:member', 'crm:read'],
    features: ['customer_auth'],
  };

  it('preserves customer_auth: true through mergeSettings and keeps strict opt-in false when omitted', () => {
    const enabled = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
        customer_auth: true,
      },
    });
    assert.equal(enabled.features.customer_auth, true);

    const omitted = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
      },
    });
    assert.equal(omitted.features.customer_auth, false);
  });

  it('allows customer-auth section for platform:admin (impersonating), tenant:admin, and staff with customer_auth:read when enabled', () => {
    const settings = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
        customer_auth: true,
      },
    });

    const effective = resolveEffectiveFeatures(settings.features, healthyLite);
    assert.equal(effective.customer_auth, true);

    assert.equal(can(platformAdminOnDemo, 'customer_auth:read'), true);
    assert.equal(can(platformAdminOnDemo, 'customer_auth:write'), true);
    assert.equal(canAccessSection(platformAdminOnDemo, 'customer-auth', settings.features, healthyLite), true);
    assert.equal(canAccessSection(tenantAdminUser, 'customer-auth', settings.features, healthyLite), true);
    assert.equal(canAccessSection(staffWithRead, 'customer-auth', settings.features, healthyLite), true);
    assert.equal(canAccessSection(staffWithoutScope, 'customer-auth', settings.features, healthyLite), false);
  });

  it('hides customer-auth section when customer_auth is disabled or omitted (strict opt-in)', () => {
    const disabledSettings = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
      },
    });

    assert.equal(canAccessSection(platformAdminOnDemo, 'customer-auth', disabledSettings.features, healthyLite), false);
    assert.equal(canAccessSection(tenantAdminUser, 'customer-auth', disabledSettings.features, healthyLite), false);
    assert.equal(canAccessSection(staffWithRead, 'customer-auth', disabledSettings.features, healthyLite), false);
  });
});
