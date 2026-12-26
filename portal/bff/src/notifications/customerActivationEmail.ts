import crypto from 'node:crypto';
import type { RequestContext } from '../clients/http.js';
import { notificationsClient } from '../clients/notificationsClient.js';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sanitizeHttpsLogoUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildCustomerActivationUrl(
  validatedOrigin: string,
  rawToken: string,
  email: string,
): string {
  const base = validatedOrigin.replace(/\/+$/, '');
  return `${base}/activar-cuenta?token=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(email)}`;
}

export interface CustomerActivationEmailInput {
  tenantName: string;
  logoUrl?: string | null;
  customerName?: string | null;
  activationUrl: string;
  expiresAt: string;
}

export interface RenderedCustomerActivationEmail {
  subject: string;
  html: string;
  text: string;
}

export function buildCustomerActivationEmailContent(
  input: CustomerActivationEmailInput,
): RenderedCustomerActivationEmail {
  const safeTenantName = input.tenantName.trim() || 'tu cuenta';
  const greetingName = input.customerName?.trim() || 'Hola';
  const safeLogoUrl = sanitizeHttpsLogoUrl(input.logoUrl);

  const logoBlock = safeLogoUrl
    ? `<div style="margin-bottom: 18px;"><img src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(safeTenantName)}" style="max-height: 44px; max-width: 200px; object-fit: contain;" /></div>`
    : '';

  const subject = `Activa tu cuenta en ${safeTenantName}`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937; line-height: 1.55;">
      ${logoBlock}
      <h2 style="margin: 0 0 12px; color: #111827;">Activa tu acceso en ${escapeHtml(safeTenantName)}</h2>
      <p>Hola ${escapeHtml(greetingName)},</p>
      <p>Creamos tu cuenta de cliente en <strong>${escapeHtml(safeTenantName)}</strong>. Para definir tu contraseña y acceder, haz clic en el siguiente botón:</p>
      <p style="margin: 24px 0;">
        <a href="${escapeHtml(input.activationUrl)}" style="display: inline-block; background-color: #059669; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
          Activar mi cuenta
        </a>
      </p>
      <p style="font-size: 13px; color: #4b5563;">Este enlace es de un solo uso y expirará en 24 horas. Si no esperabas esta invitación, puedes ignorar este correo de forma segura.</p>
      <p style="font-size: 12px; color: #6b7280; word-break: break-all;">Si el botón no funciona, copia y pega este enlace en tu navegador:<br/>${escapeHtml(input.activationUrl)}</p>
    </div>
  `.trim();

  const text = [
    `Hola ${greetingName},`,
    '',
    `Creamos tu cuenta de cliente en ${safeTenantName}.`,
    '',
    'Abre este enlace para definir tu contraseña y activar tu cuenta (válido por 24 horas, un solo uso):',
    input.activationUrl,
    '',
    'Si no esperabas esta invitación, puedes ignorar este correo de forma segura.',
  ].join('\n');

  return { subject, html, text };
}

export interface DispatchCustomerActivationEmailResult {
  sent: boolean;
  warning: string | null;
}

export async function dispatchCustomerActivationEmail(
  params: CustomerActivationEmailInput & { to: string; accountId: string },
  ctx: RequestContext,
): Promise<DispatchCustomerActivationEmailResult> {
  if (!notificationsClient.isConfigured()) {
    return {
      sent: false,
      warning:
        'El servicio de correo no está configurado en este entorno. Puedes copiar el enlace de activación y compartirlo por WhatsApp.',
    };
  }

  const rendered = buildCustomerActivationEmailContent(params);
  const idempotencyKey = `customer-activation:${params.accountId}:${crypto.randomUUID()}`;

  try {
    await notificationsClient.sendEmail(
      {
        to: [params.to],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotency_key: idempotencyKey,
        metadata: {
          event_type: 'customer_auth.account.activation_invited',
          customer_account_id: params.accountId,
        },
      },
      {
        ctx,
        idempotencyKey,
      },
    );
    return { sent: true, warning: null };
  } catch {
    return {
      sent: false,
      warning:
        'No pudimos enviar el correo de activación (verifica si el proveedor de correo del negocio está configurado). Puedes copiar el enlace de respaldo para compartirlo por WhatsApp.',
    };
  }
}
