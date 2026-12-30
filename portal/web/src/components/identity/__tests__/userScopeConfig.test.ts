import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeSettings } from '../../../context/themeSettings';
import {
  USER_SCOPE_GROUPS,
  USER_SCOPE_LABELS,
  buildCollaboratorRoles,
  extractGranularScopes,
  extractUncatalogedScopes,
  getDefaultScopesForFeatures,
  getReadOnlyScopesForFeatures,
  toggleUserScope,
} from '../userScopeConfig';

describe('[R2-BUG-01] userScopeConfig — full catalog, dependencies, presets & preservation', () => {
  it('catalogs offers, billing, notifications, catalog:webhooks and offers:webhooks scopes with labels', () => {
    const groupIds = new Set(USER_SCOPE_GROUPS.map((g) => g.id));
    for (const id of [
      'offers',
      'billing',
      'notifications',
      'catalog_webhooks',
      'offers_webhooks',
    ]) {
      assert.ok(groupIds.has(id), `Expected USER_SCOPE_GROUPS to include group "${id}"`);
    }

    const expectedScopes = [
      'offers:read',
      'offers:redeem',
      'offers:write',
      'billing:read',
      'billing:write',
      'billing:refund',
      'billing:gateways:write',
      'notifications:read',
      'notifications:send',
      'notifications:config:write',
      'catalog:webhooks:read',
      'catalog:webhooks:write',
      'offers:webhooks:read',
      'offers:webhooks:write',
    ];
    for (const scope of expectedScopes) {
      assert.ok(USER_SCOPE_LABELS.has(scope), `Expected USER_SCOPE_LABELS to include "${scope}"`);
    }
  });

  it('enforces read/write/action dependencies in toggleUserScope for new groups', () => {
    // offers: write -> redeem + read; unchecking read clears all; unchecking redeem clears write
    const offersWrite = toggleUserScope([], 'offers:write');
    assert.ok(offersWrite.includes('offers:write'));
    assert.ok(offersWrite.includes('offers:redeem'));
    assert.ok(offersWrite.includes('offers:read'));

    const offersNoRedeem = toggleUserScope(offersWrite, 'offers:redeem');
    assert.equal(offersNoRedeem.includes('offers:write'), false);
    assert.equal(offersNoRedeem.includes('offers:redeem'), false);
    assert.ok(offersNoRedeem.includes('offers:read'));

    const offersNoRead = toggleUserScope(offersWrite, 'offers:read');
    assert.deepEqual(offersNoRead, []);

    const offersRedeem = toggleUserScope([], 'offers:redeem');
    assert.ok(offersRedeem.includes('offers:redeem'));
    assert.ok(offersRedeem.includes('offers:read'));

    // billing: write/refund/gateways:write -> read; unchecking read clears all dependents
    for (const dep of ['billing:write', 'billing:refund', 'billing:gateways:write']) {
      const added = toggleUserScope([], dep);
      assert.ok(added.includes(dep));
      assert.ok(added.includes('billing:read'));
    }
    const billingCleared = toggleUserScope(
      ['billing:read', 'billing:write', 'billing:refund', 'billing:gateways:write'],
      'billing:read',
    );
    assert.deepEqual(billingCleared, []);

    // notifications: config:write -> send + read; send -> read; unchecking read clears all
    const notifConfig = toggleUserScope([], 'notifications:config:write');
    assert.ok(notifConfig.includes('notifications:config:write'));
    assert.ok(notifConfig.includes('notifications:send'));
    assert.ok(notifConfig.includes('notifications:read'));

    const notifNoSend = toggleUserScope(notifConfig, 'notifications:send');
    assert.equal(notifNoSend.includes('notifications:config:write'), false);
    assert.equal(notifNoSend.includes('notifications:send'), false);
    assert.ok(notifNoSend.includes('notifications:read'));

    const notifNoRead = toggleUserScope(notifConfig, 'notifications:read');
    assert.deepEqual(notifNoRead, []);

    // catalog:webhooks & offers:webhooks
    const catWh = toggleUserScope([], 'catalog:webhooks:write');
    assert.ok(catWh.includes('catalog:webhooks:write'));
    assert.ok(catWh.includes('catalog:webhooks:read'));
    assert.deepEqual(toggleUserScope(catWh, 'catalog:webhooks:read'), []);

    const offWh = toggleUserScope([], 'offers:webhooks:write');
    assert.ok(offWh.includes('offers:webhooks:write'));
    assert.ok(offWh.includes('offers:webhooks:read'));
    assert.deepEqual(toggleUserScope(offWh, 'offers:webhooks:read'), []);
  });

  it('filters presets by active tenant features (billing/offers/notifications opt-in)', () => {
    const baseOnly = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
        billing: false,
        offers: false,
        notifications: false,
      },
    }).features;

    const baseDefault = getDefaultScopesForFeatures(baseOnly);
    assert.equal(baseDefault.includes('billing:read'), false);
    assert.equal(baseDefault.includes('offers:read'), false);
    assert.equal(baseDefault.includes('notifications:read'), false);

    const allEnabled = mergeSettings({
      features: {
        crm: true,
        catalog: true,
        events: true,
        bookings: true,
        telemetry: true,
        billing: true,
        offers: true,
        notifications: true,
      },
    }).features;

    const fullDefault = getDefaultScopesForFeatures(allEnabled);
    assert.ok(fullDefault.includes('billing:read'));
    assert.ok(fullDefault.includes('billing:write'));
    assert.ok(fullDefault.includes('offers:read'));
    assert.ok(fullDefault.includes('offers:redeem'));
    assert.ok(fullDefault.includes('notifications:read'));
    assert.ok(fullDefault.includes('notifications:send'));

    const fullReadOnly = getReadOnlyScopesForFeatures(allEnabled);
    assert.ok(fullReadOnly.includes('billing:read'));
    assert.ok(fullReadOnly.includes('offers:read'));
    assert.ok(fullReadOnly.includes('notifications:read'));
    assert.equal(fullReadOnly.includes('billing:write'), false);
    assert.equal(fullReadOnly.includes('offers:redeem'), false);
    assert.equal(fullReadOnly.includes('notifications:send'), false);
  });

  it('preserves uncataloged scopes from target.roles when saving collaborator permissions', () => {
    const existingRoles = [
      'tenant:member',
      'crm:read',
      'offers:read',
      'custom:future:scope',
      'notifications:write',
    ];

    assert.deepEqual(extractGranularScopes(existingRoles), ['crm:read', 'offers:read']);
    assert.deepEqual(extractUncatalogedScopes(existingRoles), [
      'custom:future:scope',
      'notifications:write',
    ]);

    const saved = buildCollaboratorRoles(['crm:read', 'billing:read'], existingRoles);
    assert.deepEqual(saved, [
      'tenant:member',
      'crm:read',
      'billing:read',
      'custom:future:scope',
      'notifications:write',
    ]);
  });
});

describe('[R2-BUG-02] userScopeConfig — bookings:read auto-selects events:read', () => {
  it('auto-selects events:read when enabling bookings:read and removes bookings:read when disabling events:read', () => {
    const withBookingsRead = toggleUserScope([], 'bookings:read');
    assert.ok(withBookingsRead.includes('bookings:read'));
    assert.ok(withBookingsRead.includes('events:read'));

    // Disabling bookings:read alone keeps events:read intact
    const withoutBookingsRead = toggleUserScope(withBookingsRead, 'bookings:read');
    assert.equal(withoutBookingsRead.includes('bookings:read'), false);
    assert.ok(withoutBookingsRead.includes('events:read'));

    // Disabling events:read removes bookings:read, bookings:write and events:write
    const cleared = toggleUserScope(
      ['bookings:read', 'bookings:write', 'events:read', 'events:write', 'crm:read'],
      'events:read',
    );
    assert.equal(cleared.includes('events:read'), false);
    assert.equal(cleared.includes('events:write'), false);
    assert.equal(cleared.includes('bookings:read'), false);
    assert.equal(cleared.includes('bookings:write'), false);
    assert.ok(cleared.includes('crm:read'));
  });
});
