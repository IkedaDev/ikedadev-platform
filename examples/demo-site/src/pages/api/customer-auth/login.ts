export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import {
  ensureCrmClientLinked,
  mapCustomerAuthError,
  setCustomerAuthCookies,
} from '../../../lib/customer-session';
import { getIkedaClient, getTenantSlug } from '../../../lib/ikeda';

const loginSchema = z.object({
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
        message: 'Conecta IKEDA_API_KEY en .env para iniciar sesión contra la plataforma.',
      },
      503,
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    return json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Revisa tu correo y contraseña.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  try {
    const tokens = await client.customerAuth.login(getTenantSlug(), {
      email: parsed.data.email.toLowerCase(),
      password: parsed.data.password,
    });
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

    return json({
      success: true,
      data: {
        customer: {
          id: session.customer.id,
          email: session.customer.email,
          full_name: session.customer.full_name,
          crm_linked: Boolean(session.customer.crm_client_id),
        },
      },
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
