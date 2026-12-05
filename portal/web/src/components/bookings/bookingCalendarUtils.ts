import type {
  BookingStatus,
  Calendar,
  CalendarEventInstance,
  EnrichedBooking,
  TimeRange,
  WorkingDayKey,
  WorkingHoursInterval,
} from '../../types/api';

export type CalendarPeriodMode = 'month' | 'week' | 'day';

export const DEFAULT_START_HOUR = 8;
export const DEFAULT_END_HOUR = 21;
export const HOUR_HEIGHT_PX = 64;
export const MIN_EVENT_HEIGHT_PX = 22;

export type EventDensityTier = 'micro' | 'compact' | 'full';

export type CalendarTimelineItem =
  | { kind: 'booking'; key: string; startsAt: string; endsAt: string; booking: EnrichedBooking }
  | { kind: 'event'; key: string; startsAt: string; endsAt: string; event: CalendarEventInstance };

export interface PositionedTimelineItem {
  item: CalendarTimelineItem;
  topPx: number;
  heightPx: number;
  colIndex: number;
  colCount: number;
  durationMinutes: number;
  density: EventDensityTier;
}

export const WEEKDAY_SHORT_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] as const;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function buildLocalDateTimeInput(date: Date, hour: number, minute = 0): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(hour)}:${pad2(minute)}`;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function endOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

/**
 * Returns Monday 00:00:00 local time for the week containing `date`.
 */
export function startOfWeekMonday(date: Date): Date {
  const d = startOfDay(date);
  const jsDay = d.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diff = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + diff);
  return d;
}

export function addDays(date: Date, amount: number): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + amount);
  return d;
}

export function addMonths(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

export function navigateAnchorDate(
  anchor: Date,
  mode: CalendarPeriodMode,
  direction: -1 | 1,
): Date {
  switch (mode) {
    case 'month':
      return addMonths(anchor, direction);
    case 'week':
      return addDays(anchor, direction * 7);
    case 'day':
      return addDays(anchor, direction);
  }
}

export interface CalendarVisibleRange {
  start: Date;
  end: Date;
  startIso: string;
  endIso: string;
  days: Date[];
}

export function getCalendarVisibleRange(
  anchor: Date,
  mode: CalendarPeriodMode,
): CalendarVisibleRange {
  let start: Date;
  let end: Date;
  const days: Date[] = [];

  if (mode === 'month') {
    const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const lastOfMonth = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const gridStart = startOfWeekMonday(firstOfMonth);
    const lastWeekMonday = startOfWeekMonday(lastOfMonth);
    const gridEndDay = addDays(lastWeekMonday, 6);

    start = startOfDay(gridStart);
    end = endOfDay(gridEndDay);

    let cursor = new Date(gridStart);
    while (cursor <= gridEndDay) {
      days.push(new Date(cursor));
      cursor = addDays(cursor, 1);
    }
  } else if (mode === 'week') {
    const monday = startOfWeekMonday(anchor);
    start = startOfDay(monday);
    const sunday = addDays(monday, 6);
    end = endOfDay(sunday);
    for (let i = 0; i < 7; i += 1) {
      days.push(addDays(monday, i));
    }
  } else {
    start = startOfDay(anchor);
    end = endOfDay(anchor);
    days.push(startOfDay(anchor));
  }

  return {
    start,
    end,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    days,
  };
}

export function formatPeriodTitle(anchor: Date, mode: CalendarPeriodMode): string {
  if (mode === 'month') {
    const formatted = new Intl.DateTimeFormat('es-CL', {
      month: 'long',
      year: 'numeric',
    }).format(anchor);
    return formatted.charAt(0).toUpperCase() + formatted.slice(1);
  }

  if (mode === 'week') {
    const monday = startOfWeekMonday(anchor);
    const sunday = addDays(monday, 6);
    const sameMonth = monday.getMonth() === sunday.getMonth();
    const sameYear = monday.getFullYear() === sunday.getFullYear();

    if (sameMonth) {
      const monthYear = new Intl.DateTimeFormat('es-CL', {
        month: 'long',
        year: 'numeric',
      }).format(monday);
      return `${monday.getDate()} – ${sunday.getDate()} de ${monthYear}`;
    }

    const startFmt = new Intl.DateTimeFormat('es-CL', {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(monday);
    const endFmt = new Intl.DateTimeFormat('es-CL', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(sunday);
    return `${startFmt} – ${endFmt}`;
  }

  const dayFormatted = new Intl.DateTimeFormat('es-CL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(anchor);
  return dayFormatted.charAt(0).toUpperCase() + dayFormatted.slice(1);
}

export function formatHourLabel(hour: number): string {
  return `${pad2(hour)}:00`;
}

export function formatBookingTimeRange(startsAtIso: string, endsAtIso: string): string {
  const start = new Date(startsAtIso);
  const end = new Date(endsAtIso);
  if (Number.isNaN(start.getTime())) return '';
  const fmt = new Intl.DateTimeFormat('es-CL', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (Number.isNaN(end.getTime())) return fmt.format(start);
  return `${fmt.format(start)}–${fmt.format(end)}`;
}

/**
 * Computes visible hour rows for week/day views.
 * Uses the calendar's configured `workingHours` bounds when present (falling back to 08:00–21:00),
 * and expands automatically if any booking or calendar event falls outside that range.
 */
export function computeVisibleHours(
  bookings: EnrichedBooking[],
  calendarEvents: CalendarEventInstance[] = [],
  workingHours?: Calendar['working_hours'] | null,
): number[] {
  let minHour: number | null = null;
  let maxHour: number | null = null;

  if (workingHours && typeof workingHours === 'object') {
    for (const rawDay of Object.values(workingHours)) {
      if (!Array.isArray(rawDay)) continue;
      for (const item of rawDay) {
        if (!item || typeof item !== 'object') continue;
        const iv = item as WorkingHoursInterval;
        if (typeof iv.start !== 'string' || typeof iv.end !== 'string') continue;
        const s = parseHhmmMinutes(iv.start);
        const e = parseHhmmMinutes(iv.end);
        if (s === null || e === null || e <= s) continue;
        const startH = Math.min(23, Math.max(0, Math.floor(s / 60)));
        const endH = Math.min(23, Math.max(0, Math.floor((e - 1) / 60)));
        if (minHour === null || startH < minHour) minHour = startH;
        if (maxHour === null || endH > maxHour) maxHour = endH;
      }
    }
  }

  let resolvedMin = minHour ?? DEFAULT_START_HOUR;
  let resolvedMax = maxHour ?? DEFAULT_END_HOUR;

  const inspectRange = (startsAtIso: string, endsAtIso: string) => {
    const start = new Date(startsAtIso);
    const end = new Date(endsAtIso);
    if (!Number.isNaN(start.getTime())) {
      const sHour = start.getHours();
      if (sHour < resolvedMin) resolvedMin = sHour;
      if (sHour > resolvedMax) resolvedMax = sHour;
    }
    if (!Number.isNaN(end.getTime())) {
      const eHour = end.getMinutes() > 0 ? end.getHours() + 1 : end.getHours();
      const clampedEnd = Math.min(23, Math.max(0, eHour));
      if (clampedEnd > resolvedMax) resolvedMax = clampedEnd;
    }
  };

  for (const b of bookings) {
    inspectRange(b.starts_at, b.ends_at);
  }
  for (const ev of calendarEvents) {
    inspectRange(ev.time_range.starts_at, ev.time_range.ends_at);
  }

  const hours: number[] = [];
  for (let h = Math.max(0, resolvedMin); h <= Math.min(23, resolvedMax); h += 1) {
    hours.push(h);
  }
  return hours;
}

export function groupBookingsByDateKey(
  bookings: EnrichedBooking[],
): Map<string, EnrichedBooking[]> {
  const map = new Map<string, EnrichedBooking[]>();
  const sorted = [...bookings].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
  );

  for (const booking of sorted) {
    const d = new Date(booking.starts_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = toLocalDateKey(d);
    const list = map.get(key);
    if (list) {
      list.push(booking);
    } else {
      map.set(key, [booking]);
    }
  }
  return map;
}

export function groupBookingsByDateAndHour(
  bookings: EnrichedBooking[],
): Map<string, EnrichedBooking[]> {
  const map = new Map<string, EnrichedBooking[]>();
  const sorted = [...bookings].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
  );

  for (const booking of sorted) {
    const d = new Date(booking.starts_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${toLocalDateKey(d)}_${d.getHours()}`;
    const list = map.get(key);
    if (list) {
      list.push(booking);
    } else {
      map.set(key, [booking]);
    }
  }
  return map;
}

export function bookingStatusCssClass(status: BookingStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'is-completed';
    case 'SCHEDULED':
    case 'IN_PROGRESS':
      return 'is-scheduled';
    case 'PENDING':
      return 'is-pending';
    case 'CANCELLED':
    case 'NO_SHOW':
      return 'is-cancelled';
  }
}

export function formatSlotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return buildLocalDateTimeInput(d, d.getHours(), d.getMinutes());
}

/**
 * Groups available slots by local `${YYYY-MM-DD}_${hour}` key,
 * filtering out slots that start outside the visible hour window.
 */
export function groupAvailableSlotsByDateAndHour(
  slots: TimeRange[],
  minHour: number,
  maxHour: number,
): Map<string, TimeRange[]> {
  const map = new Map<string, TimeRange[]>();
  const sorted = [...slots].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
  );

  for (const slot of sorted) {
    const start = new Date(slot.starts_at);
    if (Number.isNaN(start.getTime())) continue;
    const hour = start.getHours();
    if (hour < minHour || hour > maxHour) continue;
    const key = `${toLocalDateKey(start)}_${hour}`;
    const list = map.get(key);
    if (list) {
      list.push(slot);
    } else {
      map.set(key, [slot]);
    }
  }
  return map;
}

/**
 * Formats available slots for one or more days into a clean Spanish summary
 * ready to paste into WhatsApp, email, or chat.
 */
export function formatAvailableSlotsForClipboard(params: {
  slots: TimeRange[];
  days: Date[];
  calendarName: string;
  slotDurationMinutes: number;
  minHour: number;
  maxHour: number;
  now?: Date;
}): string | null {
  const { slots, days, calendarName, slotDurationMinutes, minHour, maxHour } = params;
  const nowMs = (params.now ?? new Date()).getTime();
  const byDay = new Map<string, TimeRange[]>();

  for (const slot of slots) {
    const start = new Date(slot.starts_at);
    if (Number.isNaN(start.getTime())) continue;
    if (start.getTime() < nowMs) continue;
    const hour = start.getHours();
    if (hour < minHour || hour > maxHour) continue;
    const key = toLocalDateKey(start);
    const list = byDay.get(key);
    if (list) {
      list.push(slot);
    } else {
      byDay.set(key, [slot]);
    }
  }

  const dayFmt = new Intl.DateTimeFormat('es-CL', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });

  const sections: string[] = [];
  for (const day of days) {
    const key = toLocalDateKey(day);
    const daySlots = (byDay.get(key) ?? []).sort(
      (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
    );
    if (daySlots.length === 0) continue;

    const morning: string[] = [];
    const afternoon: string[] = [];
    for (const s of daySlots) {
      const d = new Date(s.starts_at);
      const label = formatSlotTime(s.starts_at);
      if (d.getHours() < 12) {
        morning.push(label);
      } else {
        afternoon.push(label);
      }
    }

    const rawLabel = dayFmt.format(day);
    const dayLabel = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    const lines = [`• ${dayLabel}:`];
    if (morning.length > 0) lines.push(`  Mañana: ${morning.join(', ')}`);
    if (afternoon.length > 0) lines.push(`  Tarde: ${afternoon.join(', ')}`);
    sections.push(lines.join('\n'));
  }

  if (sections.length === 0) return null;

  return [
    `Horarios disponibles — ${calendarName} (bloques de ${slotDurationMinutes} min):`,
    ...sections,
  ].join('\n');
}

const JS_DAY_TO_KEY: WorkingDayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseHhmmMinutes(hhmm: string): number | null {
  const parts = hhmm.split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

/**
 * Returns true if the whole `[hour:00, (hour+1):00)` slot falls outside `working_hours`.
 * Always returns false when `working_hours` is null or empty `{}` (backward compatible).
 */
export function isHourOutsideWorkingHours(
  day: Date,
  hour: number,
  workingHours: Calendar['working_hours'] | undefined,
): boolean {
  if (!workingHours || typeof workingHours !== 'object' || Object.keys(workingHours).length === 0) {
    return false;
  }
  const dayKey = JS_DAY_TO_KEY[day.getDay()];
  const rawDay = (workingHours as Record<string, unknown>)[dayKey];
  if (!Array.isArray(rawDay) || rawDay.length === 0) {
    return true;
  }

  const slotStart = hour * 60;
  const slotEnd = (hour + 1) * 60;

  for (const item of rawDay) {
    if (!item || typeof item !== 'object') continue;
    const iv = item as WorkingHoursInterval;
    if (typeof iv.start !== 'string' || typeof iv.end !== 'string') continue;
    const s = parseHhmmMinutes(iv.start);
    const e = parseHhmmMinutes(iv.end);
    if (s === null || e === null) continue;
    // If any working interval overlaps this hour cell, the hour is working
    if (s < slotEnd && e > slotStart) {
      return false;
    }
  }
  return true;
}

export function groupCalendarEventsByDateKey(
  events: CalendarEventInstance[],
): Map<string, CalendarEventInstance[]> {
  const map = new Map<string, CalendarEventInstance[]>();
  const sorted = [...events].sort(
    (a, b) =>
      new Date(a.time_range.starts_at).getTime() - new Date(b.time_range.starts_at).getTime(),
  );
  for (const ev of sorted) {
    if (ev.status === 'CANCELLED') continue;
    const d = new Date(ev.time_range.starts_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = toLocalDateKey(d);
    const list = map.get(key);
    if (list) list.push(ev);
    else map.set(key, [ev]);
  }
  return map;
}

export function groupCalendarEventsByDateAndHour(
  events: CalendarEventInstance[],
): Map<string, CalendarEventInstance[]> {
  const map = new Map<string, CalendarEventInstance[]>();
  const sorted = [...events].sort(
    (a, b) =>
      new Date(a.time_range.starts_at).getTime() - new Date(b.time_range.starts_at).getTime(),
  );
  for (const ev of sorted) {
    if (ev.status === 'CANCELLED') continue;
    const d = new Date(ev.time_range.starts_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${toLocalDateKey(d)}_${d.getHours()}`;
    const list = map.get(key);
    if (list) list.push(ev);
    else map.set(key, [ev]);
  }
  return map;
}

/**
 * Computes proportional vertical coordinates (`topPx`, `heightPx`), adaptive density tier,
 * and side-by-side overlap columns (`colIndex`, `colCount`) for all bookings and calendar
 * events occurring on `day` within `[minHour:00, (maxHour + 1):00]`.
 */
export function layoutDayTimelineItems(params: {
  day: Date;
  bookings: EnrichedBooking[];
  calendarEvents: CalendarEventInstance[];
  minHour: number;
  maxHour: number;
  hourHeightPx?: number;
}): PositionedTimelineItem[] {
  const { day, bookings, calendarEvents, minHour, maxHour, hourHeightPx = HOUR_HEIGHT_PX } = params;
  const gridStartMs = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    minHour,
    0,
    0,
    0,
  ).getTime();
  const gridEndMs = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    maxHour + 1,
    0,
    0,
    0,
  ).getTime();
  const totalMinutes = Math.max(60, (maxHour - minHour + 1) * 60);
  const totalHeightPx = (totalMinutes / 60) * hourHeightPx;

  interface RawEntry {
    item: CalendarTimelineItem;
    startMin: number;
    endMin: number;
    actualDurationMin: number;
  }

  const entries: RawEntry[] = [];

  const pushIfVisible = (item: CalendarTimelineItem) => {
    const startMs = new Date(item.startsAt).getTime();
    const rawEndMs = new Date(item.endsAt).getTime();
    if (Number.isNaN(startMs)) return;
    const endMs = Number.isNaN(rawEndMs) || rawEndMs <= startMs ? startMs + 15 * 60_000 : rawEndMs;

    if (endMs <= gridStartMs || startMs >= gridEndMs) return;

    const clampedStartMs = Math.max(gridStartMs, startMs);
    const clampedEndMs = Math.min(gridEndMs, endMs);
    const startMin = (clampedStartMs - gridStartMs) / 60_000;
    const endMin = Math.max(startMin + 1, (clampedEndMs - gridStartMs) / 60_000);
    const actualDurationMin = Math.max(1, Math.round((endMs - startMs) / 60_000));

    entries.push({ item, startMin, endMin, actualDurationMin });
  };

  for (const booking of bookings) {
    pushIfVisible({
      kind: 'booking',
      key: `booking:${booking.id}`,
      startsAt: booking.starts_at,
      endsAt: booking.ends_at,
      booking,
    });
  }

  for (const ev of calendarEvents) {
    if (ev.status === 'CANCELLED') continue;
    pushIfVisible({
      kind: 'event',
      key: `event:${ev.event_id}:${ev.time_range.starts_at}`,
      startsAt: ev.time_range.starts_at,
      endsAt: ev.time_range.ends_at,
      event: ev,
    });
  }

  if (entries.length === 0) return [];

  // Sort by start time ASC, then longer events first for stable column packing
  entries.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  // Use visual end (accounting for MIN_EVENT_HEIGHT_PX) for overlap detection so short
  // adjacent events (e.g. 10:00-10:10 and 10:10-10:20) do not visually collide.
  const minVisualSpanMin = (MIN_EVENT_HEIGHT_PX / hourHeightPx) * 60;
  const visualEnd = (e: RawEntry) => Math.max(e.endMin, e.startMin + minVisualSpanMin);

  const result: PositionedTimelineItem[] = [];
  let cluster: RawEntry[] = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const assigned: Array<{ entry: RawEntry; colIndex: number }> = [];

    for (const entry of cluster) {
      let colIndex = colEnds.findIndex((end) => end <= entry.startMin + 0.01);
      if (colIndex === -1) {
        colIndex = colEnds.length;
        colEnds.push(visualEnd(entry));
      } else {
        colEnds[colIndex] = visualEnd(entry);
      }
      assigned.push({ entry, colIndex });
    }

    const colCount = Math.max(1, colEnds.length);
    for (const { entry, colIndex } of assigned) {
      const topPx = (entry.startMin / 60) * hourHeightPx;
      const rawHeightPx = ((entry.endMin - entry.startMin) / 60) * hourHeightPx;
      const availableBottom = Math.max(MIN_EVENT_HEIGHT_PX, totalHeightPx - topPx);
      const heightPx = Math.min(availableBottom, Math.max(MIN_EVENT_HEIGHT_PX, rawHeightPx - 2));

      const density: EventDensityTier =
        heightPx < 38 ? 'micro' : heightPx < 62 ? 'compact' : 'full';

      result.push({
        item: entry.item,
        topPx,
        heightPx,
        colIndex,
        colCount,
        durationMinutes: entry.actualDurationMin,
        density,
      });
    }

    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const entry of entries) {
    if (cluster.length === 0 || entry.startMin < clusterMaxEnd - 0.01) {
      cluster.push(entry);
      clusterMaxEnd = Math.max(clusterMaxEnd, visualEnd(entry));
    } else {
      flushCluster();
      cluster.push(entry);
      clusterMaxEnd = visualEnd(entry);
    }
  }
  flushCluster();

  return result;
}
