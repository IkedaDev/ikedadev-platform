import type {
  CouponStatus,
  DiscountType,
  Offer,
  OfferSchedule,
  RedemptionReferenceType,
  ScheduleWindow,
} from '../../types/api';

export const ISO_WEEKDAYS: Array<{ value: number; short: string; label: string }> = [
  { value: 1, short: 'Lun', label: 'Lunes' },
  { value: 2, short: 'Mar', label: 'Martes' },
  { value: 3, short: 'Mié', label: 'Miércoles' },
  { value: 4, short: 'Jue', label: 'Jueves' },
  { value: 5, short: 'Vie', label: 'Viernes' },
  { value: 6, short: 'Sáb', label: 'Sábado' },
  { value: 7, short: 'Dom', label: 'Domingo' },
];

export const OFFER_TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'America/Santiago', label: 'America/Santiago (Chile)' },
  { value: 'America/Argentina/Buenos_Aires', label: 'America/Argentina/Buenos_Aires (Argentina)' },
  { value: 'America/Lima', label: 'America/Lima (Perú)' },
  { value: 'America/Bogota', label: 'America/Bogota (Colombia)' },
  { value: 'America/Mexico_City', label: 'America/Mexico_City (México)' },
  { value: 'America/Sao_Paulo', label: 'America/Sao_Paulo (Brasil)' },
  { value: 'Europe/Madrid', label: 'Europe/Madrid (España)' },
  { value: 'UTC', label: 'UTC' },
];

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

export function minorUnitDecimalsFor(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.trim().toUpperCase()) ? 0 : 2;
}

/** Formats an integer minor-unit monetary amount into localized currency text. */
export function formatMinorMoney(amountMinor: number, currency = 'CLP'): string {
  const code = currency.trim().toUpperCase() || 'CLP';
  const decimals = minorUnitDecimalsFor(code);
  const major = decimals === 0 ? amountMinor : amountMinor / 10 ** decimals;
  try {
    return new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(major);
  } catch {
    return `${major} ${code}`;
  }
}

/** Converts basis points (`1500`) to human percentage string (`"15"` or `"15.5"`). */
export function bpsToHumanPercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : String(Number(pct.toFixed(2)));
}

/** Converts human percentage input (`"15.5"`) into integer basis points (`1550`), or `null` if invalid. */
export function humanPercentToBps(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return null;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0 || num > 100) return null;
  const bps = Math.round(num * 100);
  if (bps < 1 || bps > 10000) return null;
  return bps;
}

/** Formats an offer's headline discount (e.g. `"15% DCTO"` or `"$5.000"`). */
export function formatOfferDiscount(
  discountType: DiscountType,
  discountValue: number,
  currency: string,
  maxDiscountAmount?: number | null,
): string {
  if (discountType === 'PERCENTAGE_BPS') {
    const base = `${bpsToHumanPercent(discountValue)}%`;
    if (maxDiscountAmount && maxDiscountAmount > 0) {
      return `${base} (tope ${formatMinorMoney(maxDiscountAmount, currency)})`;
    }
    return base;
  }
  return formatMinorMoney(discountValue, currency);
}

/** Formats an `OfferSchedule` into a concise Spanish summary (e.g. `"Mar–Jue 10:00–14:00"`). */
export function formatScheduleSummary(schedule?: OfferSchedule): string {
  if (!schedule || schedule.windows.length === 0) return 'Todo horario';
  const first = schedule.windows[0];
  const dayNames = [...first.days]
    .sort((a, b) => a - b)
    .map((d) => ISO_WEEKDAYS.find((w) => w.value === d)?.short ?? String(d));
  const extra = schedule.windows.length > 1 ? ` (+${schedule.windows.length - 1})` : '';
  return `${dayNames.join(', ')} ${first.start}–${first.end}${extra}`;
}

/** Parses strict `HH:MM` into minutes since midnight (`0..=1440`). */
export function parseHhmmMinutes(raw: string, allowEnd24: boolean): number | null {
  if (!/^\d{2}:\d{2}$/.test(raw)) return null;
  const hh = Number(raw.slice(0, 2));
  const mm = Number(raw.slice(3, 5));
  if (hh === 24 && mm === 0 && allowEnd24) return 1440;
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/** Validates schedule windows client-side and returns the first Spanish error message, or `null` if valid. */
export function validateScheduleWindows(windows: ScheduleWindow[]): string | null {
  if (windows.length === 0) {
    return 'Agrega al menos un tramo horario o desactiva la restricción de horario.';
  }
  if (windows.length > 28) {
    return 'Máximo 28 tramos horarios permitidos.';
  }
  const byDay = new Map<number, Array<[number, number]>>();
  for (let i = 0; i < windows.length; i += 1) {
    const w = windows[i];
    if (w.days.length === 0) {
      return `El tramo #${i + 1} debe tener al menos un día seleccionado.`;
    }
    const startMin = parseHhmmMinutes(w.start, false);
    const endMin = parseHhmmMinutes(w.end, true);
    if (startMin === null) {
      return `Hora de inicio inválida en el tramo #${i + 1} (usa HH:MM entre 00:00 y 23:59).`;
    }
    if (endMin === null) {
      return `Hora de término inválida en el tramo #${i + 1} (usa HH:MM entre 00:01 y 24:00).`;
    }
    if (startMin >= endMin) {
      return `En el tramo #${i + 1}, la hora de término (${w.end}) debe ser mayor que la de inicio (${w.start}).`;
    }
    for (const d of w.days) {
      const list = byDay.get(d) ?? [];
      list.push([startMin, endMin]);
      byDay.set(d, list);
    }
  }
  for (const [day, intervals] of byDay.entries()) {
    intervals.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < intervals.length; i += 1) {
      if (intervals[i - 1][1] > intervals[i][0]) {
        const dayLabel = ISO_WEEKDAYS.find((d) => d.value === day)?.label ?? `día ${day}`;
        return `Hay tramos horarios solapados el día ${dayLabel}.`;
      }
    }
  }
  return null;
}

export function couponStatusToSpanish(status: CouponStatus): {
  label: string;
  tone: 'emerald' | 'amber' | 'red' | 'gray';
} {
  switch (status) {
    case 'APPLIED':
      return { label: 'Cupón aplicado correctamente', tone: 'emerald' };
    case 'NOT_FOUND':
      return { label: 'Código de cupón no encontrado', tone: 'red' };
    case 'INACTIVE':
      return { label: 'El cupón está inactivo', tone: 'red' };
    case 'EXPIRED':
      return { label: 'El cupón ya expiró', tone: 'red' };
    case 'NOT_STARTED':
      return { label: 'El cupón aún no inicia su vigencia', tone: 'amber' };
    case 'SCHEDULE_MISMATCH':
      return { label: 'Fuera de la franja horaria (Happy Hour) del cupón', tone: 'amber' };
    case 'MIN_SUBTOTAL_NOT_MET':
      return { label: 'No se alcanza el monto mínimo requerido para el cupón', tone: 'amber' };
    case 'LIMIT_REACHED':
      return { label: 'El cupón alcanzó su límite máximo de canjes', tone: 'red' };
    case 'CLIENT_REQUIRED':
      return { label: 'Este cupón requiere seleccionar un cliente (tiene tope por cliente)', tone: 'amber' };
    case 'NO_ELIGIBLE_ITEMS':
      return { label: 'Ningún ítem seleccionado aplica para este cupón', tone: 'amber' };
    case 'CURRENCY_MISMATCH':
      return { label: 'La moneda del cupón no coincide con la del carrito', tone: 'red' };
    case 'NOT_SELECTED':
      return {
        label: 'No seleccionado: otra promoción no acumulable otorgó un mejor beneficio o mayor prioridad',
        tone: 'gray',
      };
  }
}

export function referenceTypeLabel(refType: RedemptionReferenceType): string {
  switch (refType) {
    case 'INVOICE':
      return 'Factura';
    case 'BOOKING':
      return 'Reserva';
    case 'SUBSCRIPTION':
      return 'Suscripción';
    case 'ORDER':
      return 'Pedido';
  }
}

export function formatOfferValidityStatus(offer: Offer): {
  label: string;
  tone: 'emerald' | 'amber' | 'gray' | 'red';
} {
  if (!offer.is_active) {
    return { label: 'Inactiva', tone: 'gray' };
  }
  const now = Date.now();
  const start = new Date(offer.starts_at).getTime();
  const end = offer.ends_at ? new Date(offer.ends_at).getTime() : null;
  if (start > now) {
    return { label: 'Programada', tone: 'amber' };
  }
  if (end !== null && end <= now) {
    return { label: 'Expirada', tone: 'red' };
  }
  return { label: 'Activa', tone: 'emerald' };
}

/** Converts an ISO UTC string into a `YYYY-MM-DDTHH:mm` value for `<input type="datetime-local">`. */
export function isoToDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Converts a `<input type="datetime-local">` value into an ISO-8601 UTC string. */
export function datetimeLocalToIso(localVal: string): string | null {
  const trimmed = localVal.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
