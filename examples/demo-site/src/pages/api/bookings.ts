export const prerender = false;

import { IkedaApiError } from '@ikedadev/sdk';
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { resolveCustomerSession } from '../../lib/customer-session';
import { createServerBooking, getIkedaClient } from '../../lib/ikeda';

const bookingSchema = z.object({
  serviceId: z.string().uuid('Servicio inválido'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
  start: z.string().regex(/^\d{2}:\d{2}$/, 'Hora de inicio inválida'),
  end: z.string().regex(/^\d{2}:\d{2}$/, 'Hora de fin inválida'),
  fullName: z.string().trim().min(2, 'Ingresa tu nombre completo').max(120),
  email: z.string().trim().email('Correo electrónico inválido').max(180),
  phone: z.string().trim().min(6, 'Teléfono inválido').max(40),
  notes: z.string().trim().max(500).optional(),
  couponCode: z.string().trim().max(64).optional(),
  website: z.string().optional(),
});

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const raw = await request.json().catch(() => null);
  const parsed = bookingSchema.safeParse(raw);

  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Revisa los datos ingresados para tu reserva.',
        details: parsed.error.flatten().fieldErrors,
      }),
      { status: 422, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  // Honeypot anti-abuse check
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    return new Response(
      JSON.stringify({ success: false, code: 'BOT_DETECTED', message: 'Solicitud rechazada.' }),
      { status: 400, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  // Convert local America/Santiago date+time into ISO timestamps (UTC-3 / UTC-4 simplified offset)
  const startsAtIso = `${parsed.data.date}T${parsed.data.start}:00-03:00`;
  const endsAtIso = `${parsed.data.date}T${parsed.data.end}:00-03:00`;
  const idempotencyKey = `${parsed.data.serviceId}:${parsed.data.date}:${parsed.data.start}:${parsed.data.email.toLowerCase()}`;

  try {
    const client = getIkedaClient();
    const session = await resolveCustomerSession(cookies, url, client);

    const result = await createServerBooking({
      serviceId: parsed.data.serviceId,
      startsAtIso,
      endsAtIso,
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      phone: parsed.data.phone,
      notes: parsed.data.notes,
      couponCode: parsed.data.couponCode,
      verifiedCrmClientId: session?.customer.crm_client_id ?? null,
      idempotencyKey,
    });

    return new Response(JSON.stringify({ success: true, data: result }), {
      status: 201,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof IkedaApiError && err.status === 409) {
      return new Response(
        JSON.stringify({
          success: false,
          code: 'SLOT_CONFLICT',
          message: 'El horario seleccionado ya fue reservado.',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
      );
    }

    return new Response(
      JSON.stringify({
        success: false,
        code: 'BOOKING_FAILED',
        message: err instanceof Error ? err.message : 'No se pudo registrar la reserva.',
      }),
      { status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }
};
