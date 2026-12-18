import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canViewAsUser } from '../permissions';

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
