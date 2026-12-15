import crypto from 'node:crypto';
import type { IssuedPasswordResetToken } from '../clients/authClient.js';
import {
  getNotificationsBaseUrl,
  notificationsClient,
  type NotificationsRequestOpts,
} from '../clients/notificationsClient.js';
import { config } from '../config.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function resolvePortalPublicUrl(): string {
  return (config.PORTAL_PUBLIC_URL ?? config.WEB_APP_URL).replace(/\/+$/, '');
}

export function buildPasswordResetUrl(rawToken: string, baseUrl = resolvePortalPublicUrl()): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  return `${normalizedBase}/reset-password?token=${encodeURIComponent(rawToken)}`;
}

export interface RenderedPasswordResetEmail {
  subject: string;
  html: string;
  text: string;
}

export function buildPasswordResetEmailContent(
  tokens: IssuedPasswordResetToken[],
  baseUrl = resolvePortalPublicUrl(),
): RenderedPasswordResetEmail | null {
  if (tokens.length === 0) return null;

  const first = tokens[0];
  const fullName = first.full_name?.trim() || 'Hola';
  const ttlMinutes = Math.max(1, Math.round((first.expires_in_secs || 2700) / 60));

  if (tokens.length === 1) {
    const resetUrl = buildPasswordResetUrl(first.reset_token, baseUrl);
    const tenantName = first.tenant_name?.trim() || 'tu cuenta';
    const subject = `Restablece tu contraseña — ${tenantName}`;
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937; line-height: 1.55;">
        <h2 style="margin: 0 0 12px; color: #111827;">Recuperación de contraseña</h2>
        <p>Hola ${escapeHtml(fullName)},</p>
        <p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>${escapeHtml(tenantName)}</strong>.</p>
        <p style="margin: 24px 0;">
          <a href="${escapeHtml(resetUrl)}" style="display: inline-block; background-color: #059669; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Restablecer contraseña
          </a>
        </p>
        <p style="font-size: 13px; color: #4b5563;">Este enlace es de un solo uso y expirará en ${ttlMinutes} minutos. Si no solicitaste este cambio, puedes ignorar este correo de forma segura.</p>
        <p style="font-size: 12px; color: #6b7280; word-break: break-all;">Si el botón no funciona, copia y pega este enlace en tu navegador:<br/>${escapeHtml(resetUrl)}</p>
      </div>
    `.trim();

    const text = [
      `Hola ${fullName},`,
      '',
      `Recibimos una solicitud para restablecer la contraseña de tu cuenta en ${tenantName}.`,
      '',
      `Abre este enlace para crear una nueva contraseña (válido por ${ttlMinutes} minutos, un solo uso):`,
      resetUrl,
      '',
      'Si no solicitaste este cambio, puedes ignorar este correo de forma segura.',
    ].join('\n');

    return { subject, html, text };
  }

  // Consolidated multi-tenant email: one dedicated reset link per active organization
  const subject = 'Restablece tu contraseña — Selecciona tu organización';
  const htmlItems = tokens
    .map((item) => {
      const resetUrl = buildPasswordResetUrl(item.reset_token, baseUrl);
      const tenantName = item.tenant_name?.trim() || item.tenant_slug;
      return `
        <li style="margin-bottom: 16px; list-style: none; padding: 14px; border: 1px solid #e5e7eb; border-radius: 8px;">
          <div style="font-weight: 600; color: #111827; margin-bottom: 8px;">${escapeHtml(tenantName)}</div>
          <a href="${escapeHtml(resetUrl)}" style="display: inline-block; background-color: #059669; color: #ffffff; text-decoration: none; font-weight: 600; padding: 9px 16px; border-radius: 6px; font-size: 14px;">
            Restablecer en ${escapeHtml(tenantName)}
          </a>
        </li>
      `.trim();
    })
    .join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937; line-height: 1.55;">
      <h2 style="margin: 0 0 12px; color: #111827;">Recuperación de contraseña</h2>
      <p>Hola ${escapeHtml(fullName)},</p>
      <p>Tu correo está asociado a más de una organización activa. Elige el negocio cuya contraseña deseas restablecer:</p>
      <ul style="padding: 0; margin: 20px 0;">
        ${htmlItems}
      </ul>
      <p style="font-size: 13px; color: #4b5563;">Cada enlace es de un solo uso y expirará en ${ttlMinutes} minutos. Si no solicitaste este cambio, puedes ignorar este correo de forma segura.</p>
    </div>
  `.trim();

  const textItems = tokens.map((item) => {
    const resetUrl = buildPasswordResetUrl(item.reset_token, baseUrl);
    const tenantName = item.tenant_name?.trim() || item.tenant_slug;
    return `- ${tenantName}: ${resetUrl}`;
  });

  const text = [
    `Hola ${fullName},`,
    '',
    'Tu correo está asociado a más de una organización activa. Elige el negocio cuya contraseña deseas restablecer:',
    '',
    ...textItems,
    '',
    `Cada enlace es de un solo uso y expirará en ${ttlMinutes} minutos. Si no solicitaste este cambio, puedes ignorar este correo.`,
  ].join('\n');

  return { subject, html, text };
}

export interface PasswordResetEmailDeps {
  sendPlatformEmail?: (
    cmd: Record<string, unknown>,
    opts?: NotificationsRequestOpts,
  ) => Promise<unknown>;
  isConfigured?: () => boolean;
  getPlatformAdminApiKey?: () => string | undefined;
  getPortalPublicUrl?: () => string;
}

export async function dispatchPasswordResetEmail(
  tokens: IssuedPasswordResetToken[],
  deps: PasswordResetEmailDeps = {},
): Promise<boolean> {
  if (tokens.length === 0) return false;

  const isConfigured = deps.isConfigured ? deps.isConfigured() : Boolean(getNotificationsBaseUrl());
  const apiKey = deps.getPlatformAdminApiKey
    ? deps.getPlatformAdminApiKey()
    : config.PLATFORM_ADMIN_API_KEY;

  if (!isConfigured || !apiKey) {
    console.warn(
      '[password-reset] Notifications API or PLATFORM_ADMIN_API_KEY not configured; skipping email dispatch.',
    );
    return false;
  }

  const baseUrl = deps.getPortalPublicUrl ? deps.getPortalPublicUrl() : resolvePortalPublicUrl();
  const rendered = buildPasswordResetEmailContent(tokens, baseUrl);
  if (!rendered) return false;

  const sendFn =
    deps.sendPlatformEmail ??
    ((cmd: Record<string, unknown>, opts?: NotificationsRequestOpts) =>
      notificationsClient.sendPlatformEmail(cmd, opts));

  // Unique idempotency key per issuance so users can request another link minutes later
  const idempotencyKey = `password-reset:${crypto.randomUUID()}`;
  const targetEmail = tokens[0].email;
  const targetTenantId = tokens.length === 1 ? tokens[0].tenant_id : undefined;

  try {
    await sendFn(
      {
        to: [targetEmail],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        ...(targetTenantId ? { target_tenant_id: targetTenantId } : {}),
        idempotency_key: idempotencyKey,
        metadata: {
          event_type: 'auth.password_reset_requested',
          tenant_count: tokens.length,
        },
      },
      {
        apiKeyOverride: apiKey,
        idempotencyKey,
      },
    );
    return true;
  } catch (err) {
    console.warn(
      '[password-reset] Failed to dispatch reset email via notifications-api:',
      err instanceof Error ? err.message : 'unknown error',
    );
    return false;
  }
}
