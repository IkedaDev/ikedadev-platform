export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { mapCustomerAuthError } from '../../../../lib/customer-session';
import { getIkedaClient, getTenantSlug } from '../../../../lib/ikeda';

const schema = z.object({
  email: z.string().trim().email('Correo inválido').max(180),
  token: z.string().trim().min(4, 'Ingresa el código de recuperación').max(128),
  newPassword: z.string().min(8, 'La nueva contraseña debe tener al menos 8 caracteres').max(128),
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
        message: 'Revisa el correo, el código y tu nueva contraseña (mínimo 8 caracteres).',
      },
      422,
    );
  }

  try {
    await client.customerAuth.resetPassword(getTenantSlug(), {
      email: parsed.data.email.toLowerCase(),
      token: parsed.data.token,
      new_password: parsed.data.newPassword,
    });

    return json({
      success: true,
      message: 'Contraseña actualizada correctamente. Ya puedes iniciar sesión.',
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
