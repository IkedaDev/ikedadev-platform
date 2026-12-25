export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { resolveCustomerSession } from '../../../lib/customer-session';
import { evaluateServiceQuote, getIkedaClient } from '../../../lib/ikeda';

const quoteSchema = z.object({
  serviceId: z.string().uuid('Servicio inválido'),
  couponCode: z.string().trim().max(64).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  start: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const raw = await request.json().catch(() => null);
  const parsed = quoteSchema.safeParse(raw);
  if (!parsed.success) {
    return json(
      { success: false, code: 'VALIDATION_ERROR', message: 'Parámetros de cotización inválidos.' },
      422,
    );
  }

  const client = getIkedaClient();
  const session = await resolveCustomerSession(cookies, url, client);
  const scheduleAtIso =
    parsed.data.date && parsed.data.start
      ? `${parsed.data.date}T${parsed.data.start}:00-03:00`
      : undefined;

  try {
    const quote = await evaluateServiceQuote({
      serviceId: parsed.data.serviceId,
      couponCode: parsed.data.couponCode,
      clientId: session?.customer.crm_client_id ?? undefined,
      scheduleAtIso,
    });

    if (!quote) {
      return json(
        { success: false, code: 'SERVICE_NOT_FOUND', message: 'Servicio no encontrado.' },
        404,
      );
    }

    return json({ success: true, data: quote });
  } catch {
    return json(
      {
        success: false,
        code: 'QUOTE_UNAVAILABLE',
        message: 'No se pudo evaluar el cupón en este momento.',
      },
      502,
    );
  }
};
