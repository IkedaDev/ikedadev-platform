import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NotificationsApiSubscriptionHook,
  buildPlatformSubscriptionEmailContent,
  buildSubscriptionNotificationIdempotencyKey,
  dispatchSubscriptionNotification,
  resetSubscriptionNotificationHook,
  setSubscriptionNotificationHook,
  type SubscriptionNotificationEvent,
} from '../subscriptionNotifications.js';

const sampleExpiringEvent: SubscriptionNotificationEvent = {
  event_type: 'platform.subscription.expiring_soon',
  scope: 'platform_tenant',
  tenant_id: '11111111-1111-4111-8111-111111111111',
  subscription_id: '22222222-2222-4222-8222-222222222222',
  status: 'ACTIVE',
  current_period_end: '2026-12-14T00:00:00Z',
  grace_period_ends_at: null,
  amount: 29990,
  currency: 'CLP',
  minor_unit_decimals: 0,
  plan_code: 'PRO_MONTHLY',
  plan_name: 'Plan Pro Mensual',
  occurred_at: '2026-12-07T15:00:00Z',
};

test('builds deterministic idempotency key per event, subscription, day, and recipient', () => {
  const k1 = buildSubscriptionNotificationIdempotencyKey(sampleExpiringEvent, 'Admin@Negocio.CL ');
  const k2 = buildSubscriptionNotificationIdempotencyKey(sampleExpiringEvent, 'admin@negocio.cl');
  assert.equal(k1, k2);
  assert.equal(
    k1,
    'sub-notif:platform.subscription.expiring_soon:22222222-2222-4222-8222-222222222222:2026-12-07:admin@negocio.cl',
  );
});

test('renders HTML-escaped Spanish reminder for upcoming subscription expiration', () => {
  const rendered = buildPlatformSubscriptionEmailContent(
    sampleExpiringEvent,
    'Clínica <Demo> & Spa',
  );
  assert.ok(rendered);
  assert.match(rendered.subject, /Plan Pro Mensual/);
  assert.ok(rendered.html.includes('Clínica &lt;Demo&gt; &amp; Spa'));
  assert.ok(!rendered.html.includes('<Demo>'));
  assert.match(rendered.text, /Plan Pro Mensual/);
});

test('NotificationsApiSubscriptionHook sends email to active tenant:admin recipients', async () => {
  const sentCalls: Array<{ cmd: Record<string, unknown>; idempotencyKey?: string }> = [];

  const hook = new NotificationsApiSubscriptionHook({
    isConfigured: () => true,
    getPlatformAdminApiKey: () => 'ik_live_test_admin',
    getTenant: async () =>
      ({
        id: sampleExpiringEvent.tenant_id,
        slug: 'clinica-demo',
        name: 'Clínica Demo',
        status: 'ACTIVE',
        config: {},
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }) as never,
    listTenantUsers: async () => [
      {
        id: 'u1',
        tenant_id: sampleExpiringEvent.tenant_id,
        email: 'admin@clinica.cl',
        full_name: 'Admin',
        roles: ['tenant:admin'],
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
      {
        id: 'u2',
        tenant_id: sampleExpiringEvent.tenant_id,
        email: 'staff@clinica.cl',
        full_name: 'Staff',
        roles: ['tenant:member'],
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
    ],
    sendPlatformEmail: async (cmd, opts) => {
      sentCalls.push({ cmd, idempotencyKey: opts?.idempotencyKey });
    },
  });

  await hook.notify(sampleExpiringEvent);

  assert.equal(sentCalls.length, 1);
  assert.deepEqual(sentCalls[0].cmd.to, ['admin@clinica.cl']);
  assert.equal(sentCalls[0].cmd.target_tenant_id, sampleExpiringEvent.tenant_id);
  assert.equal(
    sentCalls[0].idempotencyKey,
    'sub-notif:platform.subscription.expiring_soon:22222222-2222-4222-8222-222222222222:2026-12-07:admin@clinica.cl',
  );
});

test('dispatchSubscriptionNotification never throws when notifications-api fails', async () => {
  const failingHook = new NotificationsApiSubscriptionHook({
    isConfigured: () => true,
    getPlatformAdminApiKey: () => 'ik_live_test_admin',
    getTenant: async () => null,
    listTenantUsers: async () => [
      {
        id: 'u1',
        tenant_id: sampleExpiringEvent.tenant_id,
        email: 'admin@clinica.cl',
        full_name: 'Admin',
        roles: ['tenant:admin'],
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        deleted_at: null,
      },
    ],
    sendPlatformEmail: async () => {
      throw new Error('ECONNREFUSED notifications-api');
    },
  });

  setSubscriptionNotificationHook(failingHook);
  try {
    await assert.doesNotReject(() => dispatchSubscriptionNotification(sampleExpiringEvent));
  } finally {
    resetSubscriptionNotificationHook();
  }
});
