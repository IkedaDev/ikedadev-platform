import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { can as canUser, type Permission } from '../../../auth/permissions';
import { resolveCustomerAuthUiCapabilities } from '../customerAuthVisibility';

const makeCan = (roles: string[]) => (permission: Permission) =>
  canUser(
    {
      id: 'user-1',
      email: 'staff@anami.cl',
      full_name: 'Staff',
      tenant_id: 'tenant-1',
      roles,
    },
    permission,
  );

describe('resolveCustomerAuthUiCapabilities', () => {
  it('hides all B2C UI actions and blocks all queries when effectiveFeatures.customer_auth is false (even for tenant:admin)', () => {
    const caps = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: false,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:admin']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: true,
    });

    assert.deepEqual(caps, {
      canQueryCustomerAuth: false,
      canCreateCustomerAccount: false,
      canSelectCrmClient: false,
      canUsePasswordActivation: false,
      canSendActivationEmail: false,
      canGenerateActivationLink: false,
      canShowCrmCustomerAuthSection: false,
    });
  });

  it('enables full capabilities for tenant:admin when customer_auth, notifications, crm, password_enabled and origins are active', () => {
    const caps = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:admin']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: true,
    });

    assert.deepEqual(caps, {
      canQueryCustomerAuth: true,
      canCreateCustomerAccount: true,
      canSelectCrmClient: true,
      canUsePasswordActivation: true,
      canSendActivationEmail: true,
      canGenerateActivationLink: true,
      canShowCrmCustomerAuthSection: true,
    });
  });

  it('requires notifications:send permission (not just features.notifications) to enable sending activation emails', () => {
    const withoutSendPerm = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:member', 'customer_auth:write', 'notifications:read']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: true,
    });

    assert.equal(withoutSendPerm.canCreateCustomerAccount, true);
    assert.equal(withoutSendPerm.canGenerateActivationLink, true);
    assert.equal(withoutSendPerm.canSendActivationEmail, false);

    const withSendPerm = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:member', 'customer_auth:write', 'notifications:send']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: true,
    });

    assert.equal(withSendPerm.canSendActivationEmail, true);
  });

  it('disables email and link activation when password_enabled is false or allowedOrigins is empty', () => {
    const passwordlessMode = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:admin']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: false,
    });

    assert.equal(passwordlessMode.canCreateCustomerAccount, true);
    assert.equal(passwordlessMode.canUsePasswordActivation, false);
    assert.equal(passwordlessMode.canGenerateActivationLink, false);
    assert.equal(passwordlessMode.canSendActivationEmail, false);

    const noOrigins = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:admin']),
      allowedOrigins: [],
      passwordEnabled: true,
    });

    assert.equal(noOrigins.canCreateCustomerAccount, true);
    assert.equal(noOrigins.canUsePasswordActivation, true);
    assert.equal(noOrigins.canGenerateActivationLink, false);
    assert.equal(noOrigins.canSendActivationEmail, false);
  });

  it('allows read-only query in CRM drawer for customer_auth:read without write actions', () => {
    const reader = resolveCustomerAuthUiCapabilities({
      effectiveFeatures: {
        customer_auth: true,
        notifications: true,
        crm: true,
      },
      can: makeCan(['tenant:member', 'customer_auth:read']),
      allowedOrigins: ['https://anamimasoterapia.cl'],
      passwordEnabled: true,
    });

    assert.equal(reader.canQueryCustomerAuth, true);
    assert.equal(reader.canShowCrmCustomerAuthSection, true);
    assert.equal(reader.canCreateCustomerAccount, false);
    assert.equal(reader.canGenerateActivationLink, false);
    assert.equal(reader.canSendActivationEmail, false);
  });
});
