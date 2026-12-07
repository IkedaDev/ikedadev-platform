import type { RequestContext } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import {
  getNotificationsBaseUrl,
  notificationsClient,
  type NotificationsRequestOpts,
} from '../clients/notificationsClient.js';
import { config } from '../config.js';
import type { Tenant, TenantUser } from '../types/platform.js';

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
 * Decoupled notification port wired to `notifications-api` (or any outbound
 * notification service). `billing-api` never calls `notifications-api` directly;
 * all orchestration flows through this non-blocking BFF hook.
 */
export interface SubscriptionNotificationHook {
  readonly name: string;
  notify(event: SubscriptionNotificationEvent, ctx?: RequestContext): Promise<void>;
}

/**
 * Default no-op implementation active whenever `NOTIFICATIONS_API_URL` is not configured.
 */
export class NoopSubscriptionNotificationHook implements SubscriptionNotificationHook {
  public readonly name = 'noop';

  public async notify(_event: SubscriptionNotificationEvent, _ctx?: RequestContext): Promise<void> {
    // Intentionally a no-op when notifications-api is not configured.
  }
}

export interface NotificationsHookDeps {
  getTenant?: (tenantId: string, ctx?: RequestContext, apiKey?: string) => Promise<Tenant | null>;
  listTenantUsers?: (
    tenantId: string,
    ctx?: RequestContext,
    apiKey?: string,
  ) => Promise<TenantUser[]>;
  sendPlatformEmail?: (
    cmd: Record<string, unknown>,
    opts?: NotificationsRequestOpts,
  ) => Promise<unknown>;
  getPlatformAdminApiKey?: () => string | undefined;
  isConfigured?: () => boolean;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMoney(amount: number, currency: string, minorUnitDecimals: number): string {
  const divisor = 10 ** Math.max(0, minorUnitDecimals);
  const major = amount / divisor;
  try {
    return new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: minorUnitDecimals,
      maximumFractionDigits: minorUnitDecimals,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(minorUnitDecimals)}`;
  }
}

function formatDateEs(iso: string | null | undefined): string {
  if (!iso) return 'próximamente';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('es-CL', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(parsed);
}

/**
 * Builds deterministic idempotency key per event + subscription + calendar day + recipient
 * so cron retries or duplicate clicks never spam the same tenant admin twice in one day.
 */
export function buildSubscriptionNotificationIdempotencyKey(
  event: SubscriptionNotificationEvent,
  recipientEmail: string,
): string {
  const day = (event.occurred_at || new Date().toISOString()).slice(0, 10);
  const normalizedRecipient = recipientEmail.trim().toLowerCase();
  return `sub-notif:${event.event_type}:${event.subscription_id}:${day}:${normalizedRecipient}`;
}

export interface RenderedSubscriptionEmail {
  subject: string;
  html: string;
  text: string;
}

export function buildPlatformSubscriptionEmailContent(
  event: SubscriptionNotificationEvent,
  tenantName: string,
): RenderedSubscriptionEmail | null {
  const safeTenant = escapeHtml(tenantName);
  const planLabel = event.plan_name || event.plan_code || 'Plan SaaS';
  const safePlan = escapeHtml(planLabel);
  const periodEndStr = formatDateEs(event.current_period_end);
  const graceEndStr = formatDateEs(event.grace_period_ends_at);
  const amountStr = formatMoney(event.amount, event.currency, event.minor_unit_decimals);
  const portalUrl = `${config.WEB_APP_URL.replace(/\/+$/, '')}`;

  const wrapHtml = (title: string, bodyHtml: string) =>
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;background:#ffffff">` +
    `<h2 style="margin:0 0 12px;font-size:20px;color:#0f172a">${title}</h2>` +
    bodyHtml +
    `<p style="margin:20px 0 0;font-size:13px;color:#64748b">Puedes gestionar tu suscripción en cualquier momento desde la sección <strong>Mi Plan</strong> en <a href="${escapeHtml(portalUrl)}" style="color:#059669">${escapeHtml(portalUrl)}</a>.</p>` +
    `</div>`;

  switch (event.event_type) {
    case 'platform.subscription.expiring_soon':
      return {
        subject: `Recordatorio: tu plan "${planLabel}" de ${tenantName} vence el ${periodEndStr}`,
        html: wrapHtml(
          'Tu suscripción está próxima a vencer',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">Te recordamos que tu plan <strong>${safePlan}</strong> (${escapeHtml(amountStr)}) vence el <strong>${escapeHtml(periodEndStr)}</strong>.</p>` +
            `<p style="margin:0;line-height:1.5">Renueva a tiempo desde tu portal para mantener tus servicios activos sin interrupciones.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, te recordamos que tu plan "${planLabel}" (${amountStr}) vence el ${periodEndStr}. Renueva a tiempo desde Mi Plan en ${portalUrl}.`,
      };

    case 'platform.subscription.past_due':
      return {
        subject: `Acción requerida: suscripción en mora para ${tenantName}`,
        html: wrapHtml(
          'Tu suscripción se encuentra en mora',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">El período de tu plan <strong>${safePlan}</strong> (${escapeHtml(amountStr)}) ha vencido. Tienes un período de gracia hasta el <strong>${escapeHtml(graceEndStr)}</strong> antes de la suspensión automática del servicio.</p>` +
            `<p style="margin:0;line-height:1.5">Ingresa a <strong>Mi Plan</strong> para regularizar el pago y evitar interrupciones.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, tu plan "${planLabel}" (${amountStr}) se encuentra en mora. El período de gracia finaliza el ${graceEndStr}. Regulariza el pago en ${portalUrl}.`,
      };

    case 'platform.subscription.suspended':
      return {
        subject: `Servicio suspendido: regulariza el plan de ${tenantName}`,
        html: wrapHtml(
          'Tu suscripción ha sido suspendida',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">La suscripción del plan <strong>${safePlan}</strong> (${escapeHtml(amountStr)}) ha sido suspendida por falta de pago tras finalizar el período de gracia.</p>` +
            `<p style="margin:0;line-height:1.5">Tus datos permanecen resguardados. Regulariza el pago desde <strong>Mi Plan</strong> o contacta a soporte para reactivar el servicio de inmediato.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, tu plan "${planLabel}" (${amountStr}) ha sido suspendido por falta de pago. Tus datos siguen resguardados; regulariza tu plan en ${portalUrl} para reactivar el servicio.`,
      };

    case 'platform.subscription.reactivated':
    case 'platform.subscription.payment_succeeded':
      return {
        subject: `Suscripción activa: pago confirmado para ${tenantName}`,
        html: wrapHtml(
          '¡Tu suscripción está activa!',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">Confirmamos la activación/renovación de tu plan <strong>${safePlan}</strong> (${escapeHtml(amountStr)}), vigente hasta el <strong>${escapeHtml(periodEndStr)}</strong>.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, confirmamos la activación de tu plan "${planLabel}" (${amountStr}), vigente hasta el ${periodEndStr}.`,
      };

    case 'platform.subscription.canceled':
    case 'platform.subscription.recurring_canceled':
      return {
        subject: `Actualización de suscripción para ${tenantName}`,
        html: wrapHtml(
          'Cambio en tu suscripción',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">Se registró la cancelación de renovación/suscripción de tu plan <strong>${safePlan}</strong>. La vigencia actual cubre hasta el <strong>${escapeHtml(periodEndStr)}</strong>.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, se registró la cancelación de tu plan "${planLabel}". Vigencia actual hasta el ${periodEndStr}.`,
      };

    case 'platform.subscription.recurring_activated':
      return {
        subject: `Débito automático activado para ${tenantName}`,
        html: wrapHtml(
          'Débito automático activado',
          `<p style="margin:0 0 12px;line-height:1.5">Hola equipo de <strong>${safeTenant}</strong>,</p>` +
            `<p style="margin:0 0 12px;line-height:1.5">El débito automático de tu plan <strong>${safePlan}</strong> (${escapeHtml(amountStr)}) quedó activo. Próxima renovación estimada: <strong>${escapeHtml(periodEndStr)}</strong>.</p>`,
        ),
        text: `Hola equipo de ${tenantName}, el débito automático de tu plan "${planLabel}" (${amountStr}) quedó activo. Próxima renovación: ${periodEndStr}.`,
      };

    default:
      return null;
  }
}

/**
 * Concrete non-blocking hook connected to `services/notifications-api`.
 * Resolves tenant admin recipients via `identity-api` and dispatches emails
 * through `POST /v1/platform/email/send` with deterministic idempotency keys.
 */
export class NotificationsApiSubscriptionHook implements SubscriptionNotificationHook {
  public readonly name = 'notifications-api';
  private readonly deps: NotificationsHookDeps;

  constructor(deps: NotificationsHookDeps = {}) {
    this.deps = deps;
  }

  public async notify(
    event: SubscriptionNotificationEvent,
    ctx?: RequestContext,
  ): Promise<void> {
    const configured = this.deps.isConfigured?.() ?? notificationsClient.isConfigured();
    if (!configured) {
      return;
    }

    // Only platform_tenant events are dispatched via platform email in v1
    if (event.scope !== 'platform_tenant') {
      return;
    }

    const apiKey = ctx?.authorization
      ? undefined
      : (this.deps.getPlatformAdminApiKey?.() ?? config.PLATFORM_ADMIN_API_KEY);

    if (!ctx?.authorization && !apiKey) {
      console.warn(
        `[SubscriptionNotificationHook:${this.name}] Skipping ${event.event_type} for tenant ${event.tenant_id}: no user JWT or PLATFORM_ADMIN_API_KEY available`,
      );
      return;
    }

    const fetchTenant =
      this.deps.getTenant ??
      (async (tenantId: string, reqCtx?: RequestContext, key?: string) => {
        try {
          return await identityClient.getTenant(tenantId, {
            ctx: reqCtx,
            apiKeyOverride: key,
          });
        } catch {
          return null;
        }
      });

    const fetchUsers =
      this.deps.listTenantUsers ??
      (async (tenantId: string, reqCtx?: RequestContext, key?: string) => {
        try {
          return await identityClient.listTenantUsers(tenantId, reqCtx, key);
        } catch {
          return [];
        }
      });

    const [tenant, users] = await Promise.all([
      fetchTenant(event.tenant_id, ctx, apiKey),
      fetchUsers(event.tenant_id, ctx, apiKey),
    ]);

    const adminEmails = new Set<string>();
    for (const u of users) {
      if (!u.is_active || !u.email) continue;
      const roles = u.roles ?? [];
      if (roles.includes('tenant:admin') || roles.includes('platform:admin')) {
        adminEmails.add(u.email.trim().toLowerCase());
      }
    }

    // Fallback to first active user if no explicit tenant:admin email was found
    if (adminEmails.size === 0) {
      const firstActive = users.find((u) => u.is_active && u.email);
      if (firstActive?.email) {
        adminEmails.add(firstActive.email.trim().toLowerCase());
      }
    }

    if (adminEmails.size === 0) {
      console.warn(
        `[SubscriptionNotificationHook:${this.name}] No active recipient email found for tenant ${event.tenant_id} (${event.event_type})`,
      );
      return;
    }

    const tenantName = tenant?.name?.trim() || 'tu negocio';
    const rendered = buildPlatformSubscriptionEmailContent(event, tenantName);
    if (!rendered) {
      return;
    }

    const sendFn =
      this.deps.sendPlatformEmail ??
      ((cmd: Record<string, unknown>, opts?: NotificationsRequestOpts) =>
        notificationsClient.sendPlatformEmail(cmd, opts));

    for (const email of adminEmails) {
      const idempotencyKey = buildSubscriptionNotificationIdempotencyKey(event, email);
      await sendFn(
        {
          to: [email],
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          target_tenant_id: event.tenant_id,
          idempotency_key: idempotencyKey,
          metadata: {
            event_type: event.event_type,
            subscription_id: event.subscription_id,
            status: event.status,
            current_period_end: event.current_period_end,
            plan_code: event.plan_code ?? null,
          },
        },
        {
          ctx,
          apiKeyOverride: apiKey,
          idempotencyKey,
        },
      );
    }
  }
}

function buildDefaultHook(): SubscriptionNotificationHook {
  if (getNotificationsBaseUrl()) {
    return new NotificationsApiSubscriptionHook();
  }
  return new NoopSubscriptionNotificationHook();
}

let activeHook: SubscriptionNotificationHook = buildDefaultHook();

export function getSubscriptionNotificationHook(): SubscriptionNotificationHook {
  return activeHook;
}

export function setSubscriptionNotificationHook(hook: SubscriptionNotificationHook): void {
  activeHook = hook;
}

export function resetSubscriptionNotificationHook(): void {
  activeHook = buildDefaultHook();
}

export function isEmailNotificationEnabled(): boolean {
  return Boolean(getNotificationsBaseUrl()) && activeHook.name !== 'noop';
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
