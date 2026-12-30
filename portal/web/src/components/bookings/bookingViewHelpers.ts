import type {
  AuthUser,
  BookingStatus,
  Calendar,
  CalendarEventInstance,
  CalendarSettings,
  CatalogItem,
  Client,
  EnrichedBooking,
  TenantUser,
  TimeRange,
} from '../../types/api';
import type { EffectiveFeatures, Permission } from '../../auth/permissions';
import type { SearchableOption, StatusTone } from '../../ui';

export interface BookingsViewCapabilities {
  eventsEnabled: boolean;
  crmEnabled: boolean;
  catalogEnabled: boolean;
  canWriteBookings: boolean;
  canWriteEvents: boolean;
  canChargeBooking: boolean;
  canSendReceiptEmail: boolean;
  canCreateCalendar: boolean;
  canCreateBooking: boolean;
}

export function resolveBookingsViewCapabilities(input: {
  effectiveFeatures: Pick<
    EffectiveFeatures,
    'events' | 'crm' | 'catalog' | 'billing' | 'notifications'
  >;
  can: (permission: Permission) => boolean;
  isAdmin: boolean;
}): BookingsViewCapabilities {
  const { effectiveFeatures, can, isAdmin } = input;
  const eventsEnabled = effectiveFeatures.events && can('events:read');
  const crmEnabled = effectiveFeatures.crm && can('crm:read');
  const catalogEnabled = effectiveFeatures.catalog && can('catalog:read');
  const canWriteBookings = can('bookings:write');
  const canWriteEvents = effectiveFeatures.events && can('events:write');
  const canChargeBooking = effectiveFeatures.billing && can('billing:write');
  const canSendReceiptEmail = effectiveFeatures.notifications && can('notifications:send');
  const canCreateCalendar = eventsEnabled && isAdmin;
  const canCreateBooking = canWriteBookings && canWriteEvents;

  return {
    eventsEnabled,
    crmEnabled,
    catalogEnabled,
    canWriteBookings,
    canWriteEvents,
    canChargeBooking,
    canSendReceiptEmail,
    canCreateCalendar,
    canCreateBooking,
  };
}

export interface BookingsDataClient {
  listCalendars: () => Promise<Calendar[]>;
  getCalendarSettings: () => Promise<CalendarSettings>;
  listCalendarEvents: (query: {
    calendar_id: string;
    starts_at: string;
    ends_at: string;
  }) => Promise<CalendarEventInstance[]>;
  getAvailability: (
    calendarId: string,
    query: { starts_at: string; ends_at: string; slot_duration_minutes?: number },
  ) => Promise<{ available_slots?: TimeRange[] }>;
  listBookings: (query: {
    start?: string;
    end?: string;
    calendarId?: string;
  }) => Promise<EnrichedBooking[]>;
  searchClients: (criteria: {
    pagination: { page: number; limit: number };
  }) => Promise<{ data: Client[] }>;
  searchItems: (criteria: {
    filter: { and: Array<{ field: string; operator: 'eq'; value: boolean }> };
    pagination: { page: number; limit: number };
  }) => Promise<{ data: CatalogItem[] }>;
  listUsers: () => Promise<TenantUser[]>;
}

export async function loadBookingsBaseDataGuarded(
  client: Pick<
    BookingsDataClient,
    'listCalendars' | 'searchClients' | 'searchItems' | 'listUsers' | 'getCalendarSettings'
  >,
  opts: {
    eventsEnabled: boolean;
    crmEnabled: boolean;
    catalogEnabled: boolean;
    isAdmin: boolean;
  },
): Promise<{
  calendars: Calendar[];
  clients: Client[];
  catalogItems: CatalogItem[];
  tenantUsers: TenantUser[];
  calendarSettings: CalendarSettings;
}> {
  const [calendars, clients, catalogItems, tenantUsers, calendarSettings] = await Promise.all([
    opts.eventsEnabled ? client.listCalendars().catch((): Calendar[] => []) : Promise.resolve([]),
    opts.crmEnabled
      ? client
          .searchClients({ pagination: { page: 1, limit: 100 } })
          .then((r) => r.data)
          .catch((): Client[] => [])
      : Promise.resolve([]),
    opts.catalogEnabled
      ? client
          .searchItems({
            filter: { and: [{ field: 'is_active', operator: 'eq', value: true }] },
            pagination: { page: 1, limit: 100 },
          })
          .then((r) => r.data)
          .catch((): CatalogItem[] => [])
      : Promise.resolve([]),
    opts.isAdmin ? client.listUsers().catch((): TenantUser[] => []) : Promise.resolve([]),
    opts.isAdmin && opts.eventsEnabled
      ? client
          .getCalendarSettings()
          .catch((): CalendarSettings => ({ whatsapp_mode: 'GENERAL' }))
      : Promise.resolve<CalendarSettings>({ whatsapp_mode: 'GENERAL' }),
  ]);

  return { calendars, clients, catalogItems, tenantUsers, calendarSettings };
}

export async function loadBookingsAndEventsGuarded(
  client: Pick<BookingsDataClient, 'listBookings' | 'listCalendarEvents'>,
  opts: {
    selectedCalendarId: string;
    startIso: string;
    endIso: string;
    eventsEnabled: boolean;
  },
): Promise<{
  bookings: EnrichedBooking[];
  calendarEvents: CalendarEventInstance[];
}> {
  if (!opts.selectedCalendarId) {
    return { bookings: [], calendarEvents: [] };
  }
  const [bookings, calendarEvents] = await Promise.all([
    client.listBookings({
      start: opts.startIso,
      end: opts.endIso,
      calendarId: opts.selectedCalendarId,
    }),
    opts.eventsEnabled
      ? client
          .listCalendarEvents({
            calendar_id: opts.selectedCalendarId,
            starts_at: opts.startIso,
            ends_at: opts.endIso,
          })
          .catch((): CalendarEventInstance[] => [])
      : Promise.resolve<CalendarEventInstance[]>([]),
  ]);
  return { bookings, calendarEvents };
}

export async function loadCalendarAvailabilityGuarded(
  client: Pick<BookingsDataClient, 'getAvailability'>,
  opts: {
    selectedCalendarId: string;
    startIso: string;
    endIso: string;
    slotDurationMinutes: number;
    eventsEnabled: boolean;
    isMonthView: boolean;
  },
): Promise<TimeRange[]> {
  if (!opts.eventsEnabled || !opts.selectedCalendarId || opts.isMonthView) {
    return [];
  }
  const res = await client.getAvailability(opts.selectedCalendarId, {
    starts_at: opts.startIso,
    ends_at: opts.endIso,
    slot_duration_minutes: opts.slotDurationMinutes,
  });
  return res.available_slots ?? [];
}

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
