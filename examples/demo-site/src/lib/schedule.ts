import type { PublicCalendarSchedule, WorkingHoursInterval, WorkingHoursMap } from '@ikedadev/sdk';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 14;

export interface ZeroPiiBusyBlock {
  date: string;
  start: string;
  end: string;
}

export interface PublicSchedulePayload {
  timezone: string;
  workingHours: WorkingHoursMap;
  slotIntervalMinutes: number;
  busyBlocks: ZeroPiiBusyBlock[];
}

export interface DaySlot {
  start: string;
  end: string;
  status: 'available' | 'busy';
}

export interface DayScheduleColumn {
  date: string;
  weekdayKey: keyof WorkingHoursMap;
  slots: DaySlot[];
}

/**
 * Validates `from` and `to` (`YYYY-MM-DD`) ensuring `from <= to` and span <= 14 days.
 */
export function validateScheduleRange(
  from: string,
  to: string,
): { ok: true; from: string; to: string; days: string[] } | { ok: false; message: string } {
  if (!ISO_DATE_RE.test(from) || !ISO_DATE_RE.test(to)) {
    return { ok: false, message: 'Formato de fecha inválido; se espera YYYY-MM-DD.' };
  }
  const startDate = new Date(`${from}T00:00:00Z`);
  const endDate = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return { ok: false, message: 'Fecha inválida.' };
  }
  if (startDate > endDate) {
    return { ok: false, message: "'from' debe ser anterior o igual a 'to'." };
  }
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1;
  if (diffDays > MAX_RANGE_DAYS) {
    return { ok: false, message: `El rango máximo permitido es de ${MAX_RANGE_DAYS} días.` };
  }

  const days: string[] = [];
  for (let i = 0; i < diffDays; i += 1) {
    const d = new Date(startDate.getTime() + i * 86_400_000);
    days.push(d.toISOString().slice(0, 10));
  }
  return { ok: true, from, to, days };
}

function toLocalDateAndHm(isoUtc: string, timezone: string): { date: string; hm: string } {
  const dateObj = new Date(isoUtc);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dateObj);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hm: `${hour}:${get('minute')}`,
  };
}

/**
 * Strips any unexpected fields and maps an `events-api` `PublicCalendarSchedule`
 * into a strictly zero-PII JSON payload (`timezone`, `workingHours`, `slotIntervalMinutes`, `busyBlocks`).
 */
export function normalizeScheduleResponse(
  raw: PublicCalendarSchedule,
  slotIntervalMinutes = 60,
): PublicSchedulePayload {
  const timezone = raw.timezone || 'America/Santiago';
  const rawWh = (raw.working_hours ?? {}) as Record<string, unknown>;
  const keys: Array<keyof WorkingHoursMap> = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const workingHours: WorkingHoursMap = {};

  for (const key of keys) {
    const val = rawWh[key];
    if (Array.isArray(val)) {
      workingHours[key] = val
        .filter(
          (b): b is WorkingHoursInterval =>
            typeof b === 'object' &&
            b !== null &&
            typeof (b as WorkingHoursInterval).start === 'string' &&
            typeof (b as WorkingHoursInterval).end === 'string',
        )
        .map((b) => ({ start: b.start, end: b.end }));
    }
  }

  const busyBlocks: ZeroPiiBusyBlock[] = (raw.busy_blocks ?? []).map((b) => {
    const startLocal = toLocalDateAndHm(b.starts_at, timezone);
    const endLocal = toLocalDateAndHm(b.ends_at, timezone);
    return {
      date: startLocal.date,
      start: startLocal.hm,
      end: endLocal.hm,
    };
  });

  return {
    timezone,
    workingHours,
    slotIntervalMinutes,
    busyBlocks,
  };
}

function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(':').map((n) => Number.parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function minutesToHm(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const WEEKDAY_KEYS: Array<keyof WorkingHoursMap> = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
];

/**
 * Generates daily slot columns distinguishing available vs busy slots
 * while respecting working hours and lunch breaks.
 */
export function buildWeeklySlotGrid(
  days: string[],
  schedule: PublicSchedulePayload,
): DayScheduleColumn[] {
  const step = Math.max(15, Math.min(240, schedule.slotIntervalMinutes));

  return days.map((date) => {
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const weekdayKey = WEEKDAY_KEYS[dow] ?? 'mon';
    const intervals = schedule.workingHours[weekdayKey] ?? [];
    const dayBusy = schedule.busyBlocks
      .filter((b) => b.date === date)
      .map((b) => ({ start: hmToMinutes(b.start), end: hmToMinutes(b.end) }));

    const slots: DaySlot[] = [];
    for (const interval of intervals) {
      const iStart = hmToMinutes(interval.start);
      const iEnd = hmToMinutes(interval.end);
      for (let t = iStart; t + step <= iEnd; t += step) {
        const sEnd = t + step;
        const overlapsBusy = dayBusy.some((b) => t < b.end && sEnd > b.start);
        slots.push({
          start: minutesToHm(t),
          end: minutesToHm(sEnd),
          status: overlapsBusy ? 'busy' : 'available',
        });
      }
    }

    return { date, weekdayKey, slots };
  });
}
