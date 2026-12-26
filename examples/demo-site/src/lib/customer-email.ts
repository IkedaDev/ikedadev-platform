import type { IkedaClient, IssuedCustomerAuthDelivery } from '@ikedadev/sdk';

function isDevEnvironment(): boolean {
  const nodeEnv = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env?.NODE_ENV;
  return nodeEnv !== 'production';
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildDeliveryCopy(
  delivery: IssuedCustomerAuthDelivery,
  brandName: string,
): { subject: string; text: string; html: string } {
  const greeting = delivery.full_name?.trim() ? `Hola ${delivery.full_name.trim()},` : 'Hola,';
  const safeBrand = escapeHtml(brandName);
  const safeGreeting = escapeHtml(greeting);
  const safeCode = escapeHtml(delivery.code);

  switch (delivery.purpose) {
    case 'LOGIN_OTP':
      return {
        subject: `Tu código de acceso para ${brandName}`,
        text: `${greeting}\n\nTu código de acceso único es: ${delivery.code}\n\nSi no solicitaste este código, puedes ignorar este mensaje.`,
        html: `<p>${safeGreeting}</p><p>Tu código de acceso único para <strong>${safeBrand}</strong> es:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px;">${safeCode}</p><p>Si no solicitaste este código, puedes ignorar este mensaje.</p>`,
      };
    case 'VERIFY_EMAIL':
      return {
        subject: `Tu código de verificación para ${brandName}`,
        text: `${greeting}\n\nTu código de verificación de 6 dígitos para ${brandName} es: ${delivery.code}\n\nEste código tiene una vigencia de 15 minutos y es de un solo uso. Si no creaste esta cuenta, puedes ignorar este mensaje.`,
        html: `<p>${safeGreeting}</p><p>Ingresa el siguiente código de 6 dígitos para verificar tu correo electrónico en <strong>${safeBrand}</strong>:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace;padding:12px 16px;background:#f4f4f5;border-radius:8px;display:inline-block;margin:8px 0;">${safeCode}</p><p>Este código tiene una vigencia de <strong>15 minutos</strong> y es de un solo uso. Si no solicitaste esta verificación, puedes ignorar este mensaje.</p>`,
      };
    case 'RESET_PASSWORD':
      return {
        subject: `Restablece tu contraseña en ${brandName}`,
        text: `${greeting}\n\nUsa este código para restablecer tu contraseña: ${delivery.code}\n\nSi no lo solicitaste, ignora este correo.`,
        html: `<p>${safeGreeting}</p><p>Usa este código para restablecer tu contraseña en <strong>${safeBrand}</strong>:</p><p style="font-size:22px;font-weight:700;letter-spacing:3px;">${safeCode}</p><p>Si no lo solicitaste, ignora este correo.</p>`,
      };
  }
}

/**
 * Dispatches OTP, email verification, or password reset codes exclusively via
 * `@ikedadev/sdk` (`client.notifications.sendEmail`).
 *
 * Security guarantee:
 * - Never returns the code to the HTTP response or browser.
 * - If `notifications-api` is disabled or unconfigured in local dev, logs the code
 *   strictly to server stdout when `NODE_ENV !== 'production'`.
 */
export async function dispatchCustomerAuthEmail(
  client: IkedaClient,
  delivery: IssuedCustomerAuthDelivery | undefined,
  brandName = 'Kōan Studio',
): Promise<{ deliveredViaEmail: boolean }> {
  if (!delivery) {
    return { deliveredViaEmail: false };
  }

  const copy = buildDeliveryCopy(delivery, brandName);
  const idempotencyKey = `cust-auth:${delivery.purpose}:${delivery.customer_account_id}:${delivery.expires_at}`;

  try {
    await client.notifications.sendEmail(
      {
        to: [delivery.email],
        subject: copy.subject,
        text: copy.text,
        html: copy.html,
        metadata: {
          purpose: delivery.purpose,
          customer_account_id: delivery.customer_account_id,
        },
      },
      { idempotencyKey },
    );
    return { deliveredViaEmail: true };
  } catch (err) {
    if (isDevEnvironment()) {
      console.info(
        `[demo-site][dev-only] ${delivery.purpose} para ${delivery.email} -> código: ${delivery.code} (expira: ${delivery.expires_at})`,
      );
    } else {
      console.warn(
        `[demo-site] No se pudo despachar correo ${delivery.purpose} vía notifications-api:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    return { deliveredViaEmail: false };
  }
}
