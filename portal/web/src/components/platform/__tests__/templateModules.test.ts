import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlatformTenant } from '../../../types/api';
import {
  resolveEnabledTenantFeatures,
  resolveTemplateModuleBreakdown,
} from '../platformHelpers';

function makeTenant(features: Record<string, boolean>): PlatformTenant {
  return {
    id: 'tenant-1',
    name: 'Demo',
    slug: 'demo',
    status: 'ACTIVE',
    config: {
      features,
    },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('PlatformDeploymentTab canonical template module resolution', () => {
  const allEnabledTenant = makeTenant({
    crm: true,
    catalog: true,
    events: true,
    bookings: true,
    blog: true,
    site_sections: true,
    gallery: true,
    media: true,
    telemetry: true,
    billing: true,
    notifications: true,
    offers: true,
    inventory: true,
    customer_auth: true,
  });

  it('marks Portfolio Darkroom canonical modules as active when all modules are enabled', () => {
    const enabled = resolveEnabledTenantFeatures(allEnabledTenant);
    const breakdown = resolveTemplateModuleBreakdown(
      ['catalog', 'blog', 'gallery', 'site_sections'],
      enabled,
    );

    assert.deepEqual(breakdown.active, ['catalog', 'blog', 'gallery', 'site_sections']);
    assert.deepEqual(breakdown.skipped, []);
  });

  it('marks Anami Web canonical modules as active when all modules are enabled', () => {
    const enabled = resolveEnabledTenantFeatures(allEnabledTenant);
    const breakdown = resolveTemplateModuleBreakdown(
      ['catalog', 'offers', 'blog', 'customer_auth', 'site_sections', 'bookings'],
      enabled,
    );

    assert.deepEqual(breakdown.active, [
      'catalog',
      'offers',
      'blog',
      'customer_auth',
      'site_sections',
      'bookings',
    ]);
    assert.deepEqual(breakdown.skipped, []);
  });

  it('marks disabled optional modules as skipped without cross-matching other features', () => {
    const tenant = makeTenant({
      catalog: true,
      events: true,
      bookings: false,
      site_sections: true,
      blog: false,
    });
    const enabled = resolveEnabledTenantFeatures(tenant);
    const breakdown = resolveTemplateModuleBreakdown(
      ['catalog', 'site_sections', 'blog', 'bookings'],
      enabled,
    );

    assert.deepEqual(breakdown.active, ['catalog', 'site_sections']);
    assert.deepEqual(breakdown.skipped, ['blog', 'bookings']);
  });
});
