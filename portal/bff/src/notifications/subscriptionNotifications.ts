import type { RequestContext } from '../clients/http.js';
import { config } from '../config.js';

export type SubscriptionNotificationEventType =
  | 'subscription.expiring_soon'
  | 'subscription.past_due'
  | 'subscription.expired'
  | 'subscription.canceled'
  | 'platform.subscription.expiring_soon'
  | 'platform.subscription.past_due'
  | 'platform.subscription.suspended'
  | 'platform.subscription.canceled'
  | 'platform.subscription.reactivated'
  | 'platform.subscription.payment_succeeded'
  | 'platform.subscription.recurring_activated'
  | 'platform.subscription.recurring_canceled';

export interface SubscriptionNotificationEvent {
  event_type: SubscriptionNotificationEventType | string;
  scope: 'tenant_customer' | 'platform_tenant';
  tenant_id: string;
  subscription_id: string;
  client_id?: string | null;
  status: string;
  current_period_end: string;
  grace_period_ends_at?: string | null;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  plan_code?: string;
  plan_name?: string;
  occurred_at: string;
}

/**
 * Decoupled notification port reserved for a future `email-api` (or any outbound
 * notification service). `billing-api` never calls `email-api` directly; all
 * orchestration flows through this non-blocking BFF hook.
 */
export interface SubscriptionNotificationHook {
  readonly name: string;
  notify(event: SubscriptionNotificationEvent, ctx?: RequestContext): Promise<void>;
}

/**
 * Default no-op implementation active whenever `EMAIL_API_URL` is not configured.
 */
export class NoopSubscriptionNotificationHook implements SubscriptionNotificationHook {
  public readonly name = 'noop';

  public async notify(_event: SubscriptionNotificationEvent, _ctx?: RequestContext): Promise<void> {
    // Intentionally a no-op until a concrete `email-api` adapter is plugged in.
  }
}

let activeHook: SubscriptionNotificationHook = new NoopSubscriptionNotificationHook();

export function getSubscriptionNotificationHook(): SubscriptionNotificationHook {
  return activeHook;
}

export function setSubscriptionNotificationHook(hook: SubscriptionNotificationHook): void {
  activeHook = hook;
}

export function resetSubscriptionNotificationHook(): void {
  activeHook = new NoopSubscriptionNotificationHook();
}

export function isEmailNotificationEnabled(): boolean {
  return Boolean(config.EMAIL_API_URL) && activeHook.name !== 'noop';
}

/**
 * Dispatches a subscription lifecycle notification without ever blocking or failing
 * the primary billing operation.
 */
export async function dispatchSubscriptionNotification(
  event: SubscriptionNotificationEvent,
  ctx?: RequestContext,
): Promise<void> {
  try {
    await activeHook.notify(event, ctx);
  } catch (err) {
    console.warn(
      `[SubscriptionNotificationHook:${activeHook.name}] Failed to dispatch ${event.event_type} for tenant ${event.tenant_id}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Fire-and-forget batch helper for dispatching multiple lifecycle events (e.g. `process-due`).
 */
export function dispatchSubscriptionNotificationsAsync(
  events: readonly SubscriptionNotificationEvent[],
  ctx?: RequestContext,
): void {
  if (events.length === 0) return;
  void Promise.allSettled(
    events.map((ev) => dispatchSubscriptionNotification(ev, ctx)),
  );
}
