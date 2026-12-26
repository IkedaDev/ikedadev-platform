export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { dispatchCustomerAuthEmail } from '../../../../lib/customer-email';
import { mapCustomerAuthError } from '../../../../lib/customer-session';
import { getIkedaClient, getResolvedSiteSettings, getTenantSlug } from '../../../../lib/ikeda';

const schema = z.object({
  email: z.string().trim().email('Ingresa un correo electrónico válido').max(180),
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request }) => {
  const client = getIkedaClient();
  if (!client) {
    return json(
      {
        success: false,
        code: 'DEMO_NO_BACKEND',
        message: 'Conecta IKEDA_API_KEY en .env para solicitar códigos OTP.',
      },
      503,
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Ingresa un correo electrónico válido.' },
      422,
    );
  }

  try {
    const [res, settings] = await Promise.all([
      client.customerAuth.requestOtp(getTenantSlug(), parsed.data.email.toLowerCase()),
      getResolvedSiteSettings().catch(() => null),
    ]);

    if (res.issued && res.delivery) {
      await dispatchCustomerAuthEmail(client, res.delivery, settings?.brandName);
    }

    // Anti-enumeration: always return the same neutral message without exposing code
    return json({
      success: true,
      message:
        'Si tu correo está registrado o habilitado, hemos enviado un código de acceso de un solo uso.',
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
