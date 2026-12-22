import type { OfferSchedule, PublicActiveOffer } from '../types/offers.js';

const WEEKDAY_EN_TO_ISO: Readonly<Record<string, number>> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function parseHhmmToMinutes(raw: string, allow24: boolean): number | null {
  if (!/^\d{2}:\d{2}$/.test(raw)) return null;
  const hh = Number(raw.slice(0, 2));
  const mm = Number(raw.slice(3, 5));
  if (hh === 24 && mm === 0 && allow24) return 1440;
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * Pure, zero-dependency evaluator for `OfferSchedule` (Happy Hour / day-specific promotions)
 * using Web Standards `Intl.DateTimeFormat`.
 *
 * - Returns `true` when `schedule` is `undefined` or `null` (no schedule restriction).
 * - Always uses `'en-US'` locale internally for deterministic weekday mapping (`Mon..Sun -> 1..7`).
 * - Normalizes `hour % 24` so midnight is always in `0..1439` across JS/ICU engines.
 * - Fails closed (`false`) if `schedule.timezone` is invalid (`RangeError`) or `at` is invalid.
 */
export function isOfferScheduleActiveAt(
  schedule: OfferSchedule | null | undefined,
  at: Date = new Date(),
): boolean {
  if (!schedule) return true;
  if (!Array.isArray(schedule.windows) || schedule.windows.length === 0) return false;
  if (Number.isNaN(at.getTime())) return false;

  let parts: Intl.DateTimeFormatPart[];
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: schedule.timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    parts = formatter.formatToParts(at);
  } catch {
    return false;
  }

  const weekdayToken = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hourToken = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minuteToken = parts.find((p) => p.type === 'minute')?.value ?? '';

  const isoDay = WEEKDAY_EN_TO_ISO[weekdayToken];
  const rawHour = Number(hourToken);
  const rawMinute = Number(minuteToken);
  if (!isoDay || !Number.isFinite(rawHour) || !Number.isFinite(rawMinute)) {
    return false;
  }

  const localMinutes = (rawHour % 24) * 60 + rawMinute;

  for (const win of schedule.windows) {
    if (!Array.isArray(win.days) || !win.days.includes(isoDay)) continue;
    const startMin = parseHhmmToMinutes(win.start, false);
    const endMin = parseHhmmToMinutes(win.end, true);
    if (startMin === null || endMin === null || startMin >= endMin) continue;
    if (localMinutes >= startMin && localMinutes < endMin) {
      return true;
    }
  }

  return false;
}

function formatMinorUnits(amountMinor: number, currency: string, locale: string): string {
  const code = currency.trim().toUpperCase() || 'CLP';
  try {
    const formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
    });
    const decimals = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    const major = decimals === 0 ? amountMinor : amountMinor / 10 ** decimals;
    return formatter.format(major);
  } catch {
    return `${amountMinor} ${code}`;
  }
}

/**
 * Formats an offer's discount into a human-friendly label for storefronts:
 * - `PERCENTAGE_BPS`: `1500` -> `"15%"`, `1250` -> `"12,5%"` (or `"12.5%"` per locale)
 * - `FIXED_AMOUNT`: converts integer minor units using ISO 4217 currency decimals
 *   (`CLP` `5000` -> `"$5.000"`, `USD` `500` -> `"$5.00"`)
 */
export function formatOfferDiscountLabel(
  offer: Pick<
    PublicActiveOffer,
    'discount_type' | 'discount_value' | 'currency' | 'max_discount_amount'
  >,
  locale = 'es-CL',
): string {
  if (offer.discount_type === 'PERCENTAGE_BPS') {
    const pct = offer.discount_value / 100;
    const formattedPct = new Intl.NumberFormat(locale, {
      maximumFractionDigits: 2,
    }).format(pct);
    return `${formattedPct}%`;
  }

  return formatMinorUnits(offer.discount_value, offer.currency, locale);
}
