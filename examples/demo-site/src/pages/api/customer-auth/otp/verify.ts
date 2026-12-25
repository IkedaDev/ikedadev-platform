export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import {
  ensureCrmClientLinked,
  mapCustomerAuthError,
  setCustomerAuthCookies,
} from '../../../../lib/customer-session';
import { getIkedaClient, getTenantSlug } from '../../../../lib/ikeda';

const schema = z.object({
  email: z.string().trim().email('Correo inválido').max(180),
  code: z.string().trim().min(4, 'Ingresa el código recibido').max(32),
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
      { success: false, code: 'DEMO_NO_BACKEND', message: 'Backend no configurado.' },
      503,
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Ingresa tu correo y el código OTP.' },
      422,
    );
  }

  try {
    const tokens = await client.customerAuth.verifyOtp(getTenantSlug(), {
      email: parsed.data.email.toLowerCase(),
      code: parsed.data.code,
    });
    setCustomerAuthCookies(cookies, url, tokens);

    // OTP proves email ownership -> trustedVerifiedEmail: true
    const session = await ensureCrmClientLinked(
      client,
      {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        customer: tokens.customer,
      },
      cookies,
      url,
      { trustedVerifiedEmail: true },
    );

    return json({
      success: true,
      data: {
        customer: {
          id: session.customer.id,
          email: session.customer.email,
          full_name: session.customer.full_name,
        },
      },
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
