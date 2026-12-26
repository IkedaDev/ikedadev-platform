export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { dispatchCustomerAuthEmail } from '../../../lib/customer-email';
import {
  ensureCrmClientLinked,
  mapCustomerAuthError,
  setCustomerAuthCookies,
} from '../../../lib/customer-session';
import { getIkedaClient, getResolvedSiteSettings, getTenantSlug } from '../../../lib/ikeda';

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Ingresa tu nombre completo').max(120),
  email: z.string().trim().email('Ingresa un correo válido').max(180),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').max(128),
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const client = getIkedaClient();
  if (!client) {
    return json(
      {
        success: false,
        code: 'DEMO_NO_BACKEND',
        message: 'Conecta IKEDA_API_KEY en .env para crear cuentas contra la plataforma.',
      },
      503,
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = registerSchema.safeParse(raw);
  if (!parsed.success) {
    return json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Revisa los datos del formulario de registro.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const slug = getTenantSlug();
  const normalizedEmail = parsed.data.email.toLowerCase();

  try {
    const [tokens, publicConfig, settings] = await Promise.all([
      client.customerAuth.register(slug, {
        email: normalizedEmail,
        password: parsed.data.password,
        full_name: parsed.data.fullName,
      }),
      client.customerAuth.getPublicConfig(slug).catch(() => null),
      getResolvedSiteSettings().catch(() => null),
    ]);

    const requiresVerification =
      Boolean(publicConfig?.require_email_verification) && !tokens.customer.email_verified_at;

    if (requiresVerification) {
      try {
        const codeRes = await client.customerAuth.requestEmailVerification(slug, normalizedEmail);
        await dispatchCustomerAuthEmail(client, codeRes.delivery, settings?.brandName);
      } catch {
        // Non-blocking: user can still re-request verification
      }
      return json(
        {
          success: true,
          data: {
            requiresEmailVerification: true,
            email: normalizedEmail,
            message:
              'Cuenta creada. Ingresa el código de 6 dígitos que enviamos a tu correo (vigente por 15 minutos).',
          },
        },
        201,
      );
    }

    setCustomerAuthCookies(cookies, url, tokens);

    const session = await ensureCrmClientLinked(
      client,
      {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        customer: tokens.customer,
      },
      cookies,
      url,
    );

    return json(
      {
        success: true,
        data: {
          requiresEmailVerification: false,
          customer: {
            id: session.customer.id,
            email: session.customer.email,
            full_name: session.customer.full_name,
            crm_linked: Boolean(session.customer.crm_client_id),
          },
        },
      },
      201,
    );
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
