export const prerender = false;

import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getPublicSchedule } from '../../lib/ikeda';
import {
  buildWeeklySlotGrid,
  normalizeScheduleResponse,
  validateScheduleRange,
} from '../../lib/schedule';

const querySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  duration: z.coerce.number().int().min(15).max(240).optional().default(60),
});

export const GET: APIRoute = async ({ url }) => {
  const parsed = querySchema.safeParse({
    from: url.searchParams.get('from') ?? '',
    to: url.searchParams.get('to') ?? '',
    duration: url.searchParams.get('duration') ?? '60',
  });

  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Parámetros from/to/duration inválidos (formato YYYY-MM-DD).',
      }),
      { status: 422, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  const range = validateScheduleRange(parsed.data.from, parsed.data.to);
  if (!range.ok) {
    return new Response(
      JSON.stringify({
        success: false,
        code: 'INVALID_RANGE',
        message: range.message,
      }),
      { status: 422, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const rawSchedule = await getPublicSchedule(range.from, range.to, parsed.data.duration);
    const normalized = normalizeScheduleResponse(rawSchedule, parsed.data.duration);
    const columns = buildWeeklySlotGrid(range.days, normalized);

    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...normalized,
          columns,
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=15, stale-while-revalidate=30',
        },
      },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        code: 'SCHEDULE_UNAVAILABLE',
        message: err instanceof Error ? err.message : 'No se pudo consultar la agenda.',
      }),
      { status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }
};
