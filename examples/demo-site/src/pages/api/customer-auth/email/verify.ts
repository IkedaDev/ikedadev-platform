export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { mapCustomerAuthError } from '../../../../lib/customer-session';
import { getIkedaClient, getTenantSlug } from '../../../../lib/ikeda';

const schema = z.object({
  email: z.string().trim().email('Correo inválido').max(180),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Ingresa el código numérico de 6 dígitos'),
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
      { success: false, code: 'DEMO_NO_BACKEND', message: 'Backend no configurado.' },
      503,
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Ingresa tu correo y el código numérico de 6 dígitos.',
      },
      422,
    );
  }

  try {
    await client.customerAuth.verifyEmail(getTenantSlug(), {
      email: parsed.data.email.toLowerCase(),
      code: parsed.data.code,
    });

    return json({
      success: true,
      message: '¡Correo verificado correctamente! Ahora puedes iniciar sesión.',
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
