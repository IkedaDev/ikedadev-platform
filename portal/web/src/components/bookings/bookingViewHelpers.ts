import type { AuthUser, BookingStatus, Client } from '../../types/api';
import type { SearchableOption, StatusTone } from '../../ui';

export type CatalogTypeFilter = 'ALL' | 'SERVICE' | 'PRODUCT' | 'BUNDLE';

export function getFavoriteCalendarKey(user: AuthUser): string {
  return `kropy_fav_calendar:${user.tenant_id ?? 'default'}:${user.id}`;
}

export function readFavoriteCalendarId(user: AuthUser): string | null {
  try {
    return window.localStorage.getItem(getFavoriteCalendarKey(user));
  } catch {
    return null;
  }
}

export function writeFavoriteCalendarId(user: AuthUser, calendarId: string | null): void {
  try {
    const key = getFavoriteCalendarKey(user);
    if (calendarId) {
      window.localStorage.setItem(key, calendarId);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: 'Pendiente',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'En curso',
  COMPLETED: 'Completada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

export const ITEM_TYPE_SHORT: Record<string, string> = {
  SERVICE: 'Servicio',
  PRODUCT: 'Producto',
  BUNDLE: 'Paquete',
};

export function bookingStatusTone(status: BookingStatus): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'green';
    case 'SCHEDULED':
    case 'IN_PROGRESS':
      return 'blue';
    case 'PENDING':
      return 'amber';
    case 'CANCELLED':
    case 'NO_SHOW':
      return 'red';
  }
}

export function isTerminalStatus(status: BookingStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED' || status === 'NO_SHOW';
}

export function toLocalDateTimeInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

export function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('es-CL', { timeStyle: 'short' }).format(d);
}

export function clientToOption(c: Client): SearchableOption {
  const details = [c.tax_id, c.email, c.phone].filter(Boolean).join(' · ');
  return {
    value: c.id,
    label: c.full_name,
    description: details || undefined,
  };
}
