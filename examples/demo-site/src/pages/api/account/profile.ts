export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import {
  clearCustomerAuthCookies,
  mapCustomerAuthError,
  resolveCustomerSession,
} from '../../../lib/customer-session';
import { getIkedaClient } from '../../../lib/ikeda';

const updateSchema = z.object({
  fullName: z.string().trim().min(2, 'Ingresa un nombre válido').max(120),
});

const deleteSchema = z.object({
  confirm: z.literal('ELIMINAR'),
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const PATCH: APIRoute = async ({ request, cookies, url }) => {
  const client = getIkedaClient();
  const session = await resolveCustomerSession(cookies, url, client);
  if (!client || !session) {
    return json({ success: false, code: 'UNAUTHORIZED', message: 'Debes iniciar sesión.' }, 401);
  }

  const raw = await request.json().catch(() => null);
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) {
    return json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Ingresa un nombre válido (2 a 120 caracteres).' },
      422,
    );
  }

  try {
    const updated = await client.customerAuth.updateMe(session.accessToken, {
      full_name: parsed.data.fullName,
    });
    return json({
      success: true,
      data: {
        id: updated.id,
        email: updated.email,
        full_name: updated.full_name,
      },
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};

export const DELETE: APIRoute = async ({ request, cookies, url }) => {
  const client = getIkedaClient();
  const session = await resolveCustomerSession(cookies, url, client);
  if (!client || !session) {
    return json({ success: false, code: 'UNAUTHORIZED', message: 'Debes iniciar sesión.' }, 401);
  }

  const raw = await request.json().catch(() => null);
  const parsed = deleteSchema.safeParse(raw);
  if (!parsed.success) {
    return json(
      {
        success: false,
        code: 'CONFIRMATION_REQUIRED',
        message: 'Debes confirmar escribiendo ELIMINAR para borrar tu cuenta.',
      },
      422,
    );
  }

  try {
    await client.customerAuth.deleteMe(session.accessToken);
    clearCustomerAuthCookies(cookies, url);
    return json({ success: true, message: 'Tu cuenta ha sido eliminada.' });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return json({ success: false, code: mapped.code, message: mapped.message }, mapped.status);
  }
};
