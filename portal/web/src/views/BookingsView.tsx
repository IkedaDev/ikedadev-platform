import {
  AlertTriangle,
  CalendarOff,
  CalendarPlus,
  Check,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { AgendaSettingsDrawer } from '../components/bookings/AgendaSettingsDrawer';
import {
  BookingsCalendar,
  type BookingsStatusFilter,
} from '../components/bookings/BookingsCalendar';
import { CalendarEventDrawer } from '../components/bookings/CalendarEventDrawer';
import {
  getCalendarVisibleRange,
  type CalendarPeriodMode,
} from '../components/bookings/bookingCalendarUtils';
import { useTheme } from '../context/ThemeProvider';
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
} from '../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  SearchableSelect,
  Select,
  StatusBadge,
  Tabs,
  formatDateTime,
  formatMoney,
  useDrawer,
  useModal,
  useToast,
  type SearchableOption,
  type StatusTone,
} from '../ui';

type StatusFilter = BookingsStatusFilter;
type CatalogTypeFilter = 'ALL' | 'SERVICE' | 'PRODUCT' | 'BUNDLE';

function getFavoriteCalendarKey(user: AuthUser): string {
  return `kropy_fav_calendar:${user.tenant_id ?? 'default'}:${user.id}`;
}

function readFavoriteCalendarId(user: AuthUser): string | null {
  try {
    return window.localStorage.getItem(getFavoriteCalendarKey(user));
  } catch {
    return null;
  }
}

function writeFavoriteCalendarId(user: AuthUser, calendarId: string | null): void {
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

const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: 'Pendiente',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'En curso',
  COMPLETED: 'Completada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

const ITEM_TYPE_SHORT: Record<string, string> = {
  SERVICE: 'Servicio',
  PRODUCT: 'Producto',
  BUNDLE: 'Paquete',
};

function bookingStatusTone(status: BookingStatus): StatusTone {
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

function isTerminalStatus(status: BookingStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED' || status === 'NO_SHOW';
}

function toLocalDateTimeInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('es-CL', { timeStyle: 'short' }).format(d);
}

interface BookingDrawerFormProps {
  calendars: Calendar[];
  clients: Client[];
  catalogItems: CatalogItem[];
  defaultCalendarId: string;
  defaultStartsAtLocal: string;
  defaultCurrency: string;
  defaultClient?: Client | null;
  canBookPast: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

function clientToOption(c: Client): SearchableOption {
  const details = [c.tax_id, c.email, c.phone].filter(Boolean).join(' · ');
  return {
    value: c.id,
    label: c.full_name,
    description: details || undefined,
  };
}

function BookingDrawerForm({
  calendars,
  clients,
  catalogItems,
  defaultCalendarId,
  defaultStartsAtLocal,
  defaultCurrency,
  defaultClient,
  canBookPast,
  onDirtyChange,
  onSaved,
  onCancel,
}: BookingDrawerFormProps) {
  const { toast } = useToast();
  const [calendarId, setCalendarId] = useState(defaultCalendarId || calendars[0]?.id || '');
  const [clientId, setClientId] = useState(defaultClient?.id ?? '');
  const [selectedClientOption, setSelectedClientOption] = useState<SearchableOption | null>(
    defaultClient ? clientToOption(defaultClient) : null,
  );
  const [clientQuery, setClientQuery] = useState('');
  const [remoteClients, setRemoteClients] = useState<Client[] | null>(null);
  const [searchingClients, setSearchingClients] = useState(false);

  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [itemTypeFilter, setItemTypeFilter] = useState<CatalogTypeFilter>('ALL');

  const [startsAtLocal, setStartsAtLocal] = useState(defaultStartsAtLocal);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictAlert, setConflictAlert] = useState<string | null>(null);

  // Debounced remote client search so tenants with >100 clients can find any client cleanly
  useEffect(() => {
    const trimmed = clientQuery.trim();
    if (!trimmed) {
      setRemoteClients(null);
      setSearchingClients(false);
      return;
    }

    let cancelled = false;
    setSearchingClients(true);
    const timer = setTimeout(() => {
      bffClient
        .searchClients({
          filter: {
            or: [
              { field: 'full_name', operator: 'contains', value: trimmed },
              { field: 'tax_id', operator: 'contains', value: trimmed },
              { field: 'email', operator: 'contains', value: trimmed },
            ],
          },
          orderBy: [{ field: 'full_name', direction: 'asc' }],
          pagination: { page: 1, limit: 25 },
        })
        .then((res) => {
          if (!cancelled) setRemoteClients(res.data);
        })
        .catch(() => {
          if (!cancelled) setRemoteClients(null);
        })
        .finally(() => {
          if (!cancelled) setSearchingClients(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clientQuery]);

  const clientOptions = useMemo<SearchableOption[]>(() => {
    const q = clientQuery.trim().toLowerCase();
    const source =
      q && remoteClients !== null
        ? remoteClients
        : q
          ? clients.filter(
              (c) =>
                c.full_name.toLowerCase().includes(q) ||
                (c.tax_id?.toLowerCase().includes(q) ?? false) ||
                (c.email?.toLowerCase().includes(q) ?? false),
            )
          : clients;
    return source.map(clientToOption);
  }, [clientQuery, remoteClients, clients]);

  const catalogItemMap = useMemo(
    () => new Map<string, CatalogItem>(catalogItems.map((i) => [i.id, i])),
    [catalogItems],
  );

  const selectedItems = useMemo(
    () =>
      selectedItemIds
        .map((id) => catalogItemMap.get(id))
        .filter((i): i is CatalogItem => Boolean(i)),
    [selectedItemIds, catalogItemMap],
  );

  const filteredCatalogItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return catalogItems.filter((item) => {
      if (itemTypeFilter !== 'ALL' && item.item_type !== itemTypeFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.sku?.toLowerCase().includes(q) ?? false) ||
        (item.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [catalogItems, itemSearch, itemTypeFilter]);

  const toggleItem = (id: string) => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
    onDirtyChange(true);
  };

  const previewSummary = useMemo(() => {
    const totalPrice = selectedItems.reduce((sum, i) => sum + i.base_price, 0);
    const totalDuration = selectedItems.reduce(
      (sum, i) => sum + (i.item_type === 'SERVICE' ? (i.duration_minutes ?? 0) : 0),
      0,
    );
    const currency = selectedItems[0]?.currency ?? defaultCurrency ?? 'CLP';
    return {
      count: selectedItems.length,
      totalPrice,
      totalDuration: totalDuration || 30,
      currency,
    };
  }, [selectedItems, defaultCurrency]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setConflictAlert(null);

    if (!calendarId || !clientId || selectedItemIds.length === 0 || !startsAtLocal) {
      setFormError('Selecciona calendario, cliente, al menos un servicio y la fecha/hora.');
      return;
    }

    const parsedStart = new Date(startsAtLocal);
    if (Number.isNaN(parsedStart.getTime())) {
      setFormError('La fecha y hora de inicio no es válida.');
      return;
    }
    const PAST_TOLERANCE_MS = 5 * 60 * 1000;
    if (!canBookPast && parsedStart.getTime() < Date.now() - PAST_TOLERANCE_MS) {
      setFormError('No puedes agendar reservas en un horario anterior a la hora actual.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await bffClient.createBooking({
        calendarId,
        clientId,
        catalogItemIds: selectedItemIds,
        startsAt: new Date(startsAtLocal).toISOString(),
        notes: notes.trim() || undefined,
      });

      toast.success(
        `Reserva ${created.booking_code} creada (${formatMoney(created.total_price, created.currency)}).`,
      );
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      if (err instanceof BffApiError && err.status === 409) {
        setConflictAlert('Horario no disponible: ya existe una reserva en ese horario.');
      } else {
        const msg = err instanceof Error ? err.message : 'No pudimos crear la reserva.';
        setFormError(msg);
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(msg);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      {conflictAlert && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <AlertTriangle size={17} />
          <div className="alert-banner-body stack-xs">
            <strong>Horario no disponible</strong>
            <span>{conflictAlert}</span>
          </div>
        </div>
      )}

      <Select
        label="Calendario"
        required
        value={calendarId}
        onChange={(e) => {
          setCalendarId(e.target.value);
          onDirtyChange(true);
        }}
      >
        <option value="">Selecciona un calendario...</option>
        {calendars.map((cal) => (
          <option key={cal.id} value={cal.id}>
            {cal.name}
          </option>
        ))}
      </Select>

      <SearchableSelect
        label="Cliente"
        required
        value={clientId}
        selectedOption={selectedClientOption}
        options={clientOptions}
        isLoading={searchingClients}
        placeholder="Selecciona o busca un cliente..."
        searchPlaceholder="Buscar por nombre, RUT o correo..."
        emptyMessage="No se encontraron clientes."
        onSearchChange={setClientQuery}
        onChange={(nextId, opt) => {
          setClientId(nextId);
          setSelectedClientOption(opt);
          onDirtyChange(true);
        }}
      />

      <div className="field">
        <div className="row-between row-wrap">
          <span className="field-label">
            Servicios o productos <span className="field-required">*</span>
          </span>
          {selectedItems.length > 0 && (
            <span className="text-xs font-semibold text-muted">
              {selectedItems.length} seleccionado(s)
            </span>
          )}
        </div>

        {selectedItems.length > 0 && (
          <div className="booking-selected-chips">
            {selectedItems.map((item) => (
              <span key={item.id} className="booking-selected-chip">
                <span>{item.name}</span>
                <button
                  type="button"
                  className="booking-selected-chip-remove"
                  onClick={() => toggleItem(item.id)}
                  aria-label={`Quitar ${item.name}`}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="booking-catalog-picker">
          <div className="booking-catalog-controls">
            <Input
              icon={<Search size={14} />}
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Buscar servicio o producto por nombre o SKU..."
              aria-label="Buscar servicio o producto"
            />
            <div className="filter-pills">
              {(
                [
                  { id: 'ALL', label: 'Todos' },
                  { id: 'SERVICE', label: 'Servicios' },
                  { id: 'PRODUCT', label: 'Productos' },
                  { id: 'BUNDLE', label: 'Paquetes' },
                ] as Array<{ id: CatalogTypeFilter; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`pill-btn ${itemTypeFilter === opt.id ? 'active' : ''}`}
                  onClick={() => setItemTypeFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="booking-catalog-list">
            {catalogItems.length === 0 ? (
              <span className="text-sm text-muted">No hay servicios activos en el catálogo.</span>
            ) : filteredCatalogItems.length === 0 ? (
              <span className="text-sm text-muted">
                No hay ítems que coincidan con tu búsqueda.
              </span>
            ) : (
              filteredCatalogItems.map((item) => {
                const checked = selectedItemIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    className={`row-between booking-catalog-row ${checked ? 'is-checked' : ''}`}
                  >
                    <Checkbox
                      wrapperClassName="min-w-0 flex-1"
                      checked={checked}
                      onChange={() => toggleItem(item.id)}
                    >
                      <span className="booking-catalog-row-text">
                        <strong>{item.name}</strong>{' '}
                        <span className="text-xs text-muted">
                          ({ITEM_TYPE_SHORT[item.item_type] ?? item.item_type}
                          {item.item_type === 'SERVICE' ? ` · ${item.duration_minutes} min` : ''}
                          {item.sku ? ` · ${item.sku}` : ''})
                        </span>
                      </span>
                    </Checkbox>
                    <span className="text-xs font-semibold booking-catalog-row-price">
                      {formatMoney(item.base_price, item.currency)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <Input
        label="Fecha y hora de inicio"
        required
        type="datetime-local"
        min={!canBookPast ? toLocalDateTimeInputValue(new Date().toISOString()) : undefined}
        value={startsAtLocal}
        onChange={(e) => {
          setStartsAtLocal(e.target.value);
          onDirtyChange(true);
        }}
      />

      <Input
        label="Notas"
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Cliente solicita confirmación previa"
      />

      {previewSummary.count > 0 && (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body row-between">
            <span>
              <strong>{previewSummary.count} ítem(s)</strong> · Duración estimada:{' '}
              <strong>{previewSummary.totalDuration} min</strong>
            </span>
            <strong className="font-bold">
              {formatMoney(previewSummary.totalPrice, previewSummary.currency)}
            </strong>
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={submitting}>
          Cancelar
        </Button>
        <Button
          variant="primary"
          type="submit"
          isLoading={submitting}
          disabled={selectedItemIds.length === 0 || !calendarId || !clientId}
        >
          Confirmar reserva
        </Button>
      </div>
    </form>
  );
}

interface BookingDetailDrawerProps {
  booking: EnrichedBooking;
  canWriteBookings: boolean;
  onTransition: (booking: EnrichedBooking, status: BookingStatus) => Promise<void>;
  onDelete: (booking: EnrichedBooking) => Promise<void>;
}

function BookingDetailDrawer({
  booking,
  canWriteBookings,
  onTransition,
  onDelete,
}: BookingDetailDrawerProps) {
  const [busy, setBusy] = useState(false);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="card card-compact stack-md">
        <div className="row-between row-wrap">
          <div className="stack-xs">
            <code className="text-xs font-bold">{booking.booking_code}</code>
            <span className="font-bold">{booking.client?.full_name ?? 'Sin cliente'}</span>
          </div>
          <StatusBadge
            label={BOOKING_STATUS_LABEL[booking.status] ?? booking.status}
            tone={bookingStatusTone(booking.status)}
          />
        </div>

        <div className="detail-list">
          <div className="detail-row">
            <span className="text-muted">Inicio</span>
            <span className="font-medium">{formatDateTime(booking.starts_at)}</span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Término</span>
            <span>
              {formatTimeOnly(booking.ends_at)} ({booking.total_duration_minutes} min)
            </span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Calendario</span>
            <span>{booking.calendar_name ?? '—'}</span>
          </div>
          {booking.client?.phone && (
            <div className="detail-row">
              <span className="text-muted">Teléfono</span>
              <span>{booking.client.phone}</span>
            </div>
          )}
          {booking.client?.email && (
            <div className="detail-row">
              <span className="text-muted">Correo</span>
              <span>{booking.client.email}</span>
            </div>
          )}
          <div className="detail-row">
            <span className="text-muted">Total</span>
            <span className="font-bold">{formatMoney(booking.total_price, booking.currency)}</span>
          </div>
        </div>

        {booking.items.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Servicios / productos</span>
            <div className="chip-list">
              {booking.items.map((item) => (
                <StatusBadge
                  key={item.id}
                  label={`${item.name_snapshot} ×${item.quantity} (${formatMoney(item.line_total, booking.currency)})`}
                  tone="gray"
                />
              ))}
            </div>
          </div>
        )}

        {(booking.notes || booking.cancellation_reason) && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">
              {booking.cancellation_reason ? 'Motivo de cancelación' : 'Notas'}
            </span>
            <p className="text-sm">{booking.cancellation_reason ?? booking.notes}</p>
          </div>
        )}
      </div>

      {canWriteBookings && (
        <div className="stack-sm">
          {!isTerminalStatus(booking.status) && (
            <div className="row-wrap row-sm">
              <Button
                variant="primary"
                size="sm"
                icon={<Check size={14} />}
                disabled={busy}
                isLoading={busy}
                onClick={() => runAction(() => onTransition(booking, 'COMPLETED'))}
              >
                Completar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<UserX size={14} />}
                disabled={busy}
                onClick={() => runAction(() => onTransition(booking, 'NO_SHOW'))}
              >
                No asistió
              </Button>
              <Button
                variant="danger"
                size="sm"
                icon={<XCircle size={14} />}
                disabled={busy}
                onClick={() => runAction(() => onTransition(booking, 'CANCELLED'))}
              >
                Cancelar reserva
              </Button>
            </div>
          )}
          <div className="row-end">
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={14} />}
              disabled={busy}
              onClick={() => runAction(() => onDelete(booking))}
            >
              Eliminar reserva
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface CalendarSlotDrawerProps {
  selectedCalendar: Calendar;
  calendars: Calendar[];
  clients: Client[];
  catalogItems: CatalogItem[];
  defaultStartsAtLocal: string;
  defaultCurrency: string;
  canCreateBooking: boolean;
  canWriteEvents: boolean;
  canBookPast: boolean;
  initialMode: 'booking' | 'event';
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

function CalendarSlotDrawer({
  selectedCalendar,
  calendars,
  clients,
  catalogItems,
  defaultStartsAtLocal,
  defaultCurrency,
  canCreateBooking,
  canWriteEvents,
  canBookPast,
  initialMode,
  onDirtyChange,
  onSaved,
  onCancel,
}: CalendarSlotDrawerProps) {
  const [mode, setMode] = useState<'booking' | 'event'>(initialMode);
  const showModeTabs = canCreateBooking && canWriteEvents;

  return (
    <div className="stack-md">
      {showModeTabs && (
        <Tabs<'booking' | 'event'>
          variant="segmented"
          ariaLabel="Tipo de registro en agenda"
          value={mode}
          onChange={(next) => {
            setMode(next);
            onDirtyChange(false);
          }}
          items={[
            { id: 'booking', label: 'Reserva (con servicio)' },
            { id: 'event', label: 'Evento libre' },
          ]}
        />
      )}

      {mode === 'booking' && canCreateBooking ? (
        <BookingDrawerForm
          calendars={calendars}
          clients={clients}
          catalogItems={catalogItems}
          defaultCalendarId={selectedCalendar.id}
          defaultStartsAtLocal={defaultStartsAtLocal}
          defaultCurrency={defaultCurrency}
          canBookPast={canBookPast}
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
          onCancel={onCancel}
        />
      ) : (
        <CalendarEventDrawer
          calendar={selectedCalendar}
          existingInstance={null}
          defaultStartsAtLocal={defaultStartsAtLocal}
          canWriteEvents={canWriteEvents}
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}

export interface BookingsViewProps {
  user: AuthUser;
  initialBookingClient?: Client | null;
  onConsumeInitialBookingClient?: () => void;
}

export function BookingsView({
  user,
  initialBookingClient,
  onConsumeInitialBookingClient,
}: BookingsViewProps) {
  const { settings } = useTheme();
  const { can, isAdmin } = usePermissions(user);
  const canWriteBookings = can('bookings:write');
  const canWriteEvents = can('events:write');
  const canCreateCalendar = settings.features.events !== false && isAdmin;
  const canCreateBooking = canWriteBookings && canWriteEvents;
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [tenantUsers, setTenantUsers] = useState<TenantUser[]>([]);
  const [calendarSettings, setCalendarSettings] = useState<CalendarSettings>({
    whatsapp_mode: 'GENERAL',
  });
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('');
  const [favoriteCalendarId, setFavoriteCalendarId] = useState<string | null>(() =>
    readFavoriteCalendarId(user),
  );
  const [clients, setClients] = useState<Client[]>([]);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [bookings, setBookings] = useState<EnrichedBooking[]>([]);
  const [rawCalendarEvents, setRawCalendarEvents] = useState<CalendarEventInstance[]>([]);
  const [availableSlots, setAvailableSlots] = useState<TimeRange[]>([]);

  const [slotDuration, setSlotDuration] = useState<number>(30);
  const [showAvailableSlots, setShowAvailableSlots] = useState<boolean>(false);
  const [calendarPeriod, setCalendarPeriod] = useState<CalendarPeriodMode>('week');
  const [calendarAnchor, setCalendarAnchor] = useState<Date>(() => new Date());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  const [loading, setLoading] = useState(true);
  const [bookingsLoading, setBookingsLoading] = useState(true);
  const [availLoading, setAvailLoading] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agendaSettingsState, setAgendaSettingsState] = useState<{
    open: boolean;
    initialCreating: boolean;
  }>({ open: false, initialCreating: false });

  const dirtyRef = useRef(false);
  const settingsDirtyRef = useRef(false);
  const initializedCalendarRef = useRef(false);

  const loadBookings = useCallback(async () => {
    if (!selectedCalendarId) {
      setBookings([]);
      setRawCalendarEvents([]);
      setBookingsLoading(false);
      return;
    }
    setBookingsLoading(true);
    try {
      const range = getCalendarVisibleRange(calendarAnchor, calendarPeriod);
      const [bookingsList, eventsList] = await Promise.all([
        bffClient.listBookings({
          start: range.startIso,
          end: range.endIso,
          calendarId: selectedCalendarId,
        }),
        bffClient
          .listCalendarEvents({
            calendar_id: selectedCalendarId,
            starts_at: range.startIso,
            ends_at: range.endIso,
          })
          .catch((): CalendarEventInstance[] => []),
      ]);
      setBookings(bookingsList);
      setRawCalendarEvents(eventsList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos cargar las reservas.');
    } finally {
      setBookingsLoading(false);
    }
  }, [calendarAnchor, calendarPeriod, selectedCalendarId]);

  const eventsEnabled = settings.features.events !== false;
  const crmEnabled = settings.features.crm !== false && can('crm:read');
  const catalogEnabled = settings.features.catalog !== false && can('catalog:read');

  const loadBaseData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cals, clientsData, itemsData, usersData, calSettingsData] = await Promise.all([
        eventsEnabled ? bffClient.listCalendars().catch((): Calendar[] => []) : Promise.resolve([]),
        crmEnabled
          ? bffClient
              .searchClients({ pagination: { page: 1, limit: 100 } })
              .then((r) => r.data)
              .catch((): Client[] => [])
          : Promise.resolve([]),
        catalogEnabled
          ? bffClient
              .searchItems({
                filter: { and: [{ field: 'is_active', operator: 'eq', value: true }] },
                pagination: { page: 1, limit: 100 },
              })
              .then((r) => r.data)
              .catch((): CatalogItem[] => [])
          : Promise.resolve([]),
        isAdmin ? bffClient.listUsers().catch((): TenantUser[] => []) : Promise.resolve([]),
        isAdmin && eventsEnabled
          ? bffClient
              .getCalendarSettings()
              .catch((): CalendarSettings => ({ whatsapp_mode: 'GENERAL' }))
          : Promise.resolve<CalendarSettings>({ whatsapp_mode: 'GENERAL' }),
      ]);

      setCalendars(cals);
      setClients(clientsData);
      setCatalogItems(itemsData);
      setTenantUsers(usersData);
      setCalendarSettings(calSettingsData);

      if (!initializedCalendarRef.current) {
        initializedCalendarRef.current = true;
        const storedFav = readFavoriteCalendarId(user);
        setFavoriteCalendarId(storedFav);
        const favExists = storedFav && cals.some((c) => c.id === storedFav);
        setSelectedCalendarId(favExists ? storedFav : (cals[0]?.id ?? ''));
      } else {
        setSelectedCalendarId((prev) =>
          prev && cals.some((c) => c.id === prev) ? prev : (cals[0]?.id ?? ''),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos cargar la agenda.');
    } finally {
      setLoading(false);
    }
  }, [user, isAdmin, eventsEnabled, crmEnabled, catalogEnabled]);

  useEffect(() => {
    void loadBaseData();
  }, [loadBaseData]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const loadAvailability = useCallback(async () => {
    if (!selectedCalendarId || calendarPeriod === 'month') {
      setAvailableSlots([]);
      setAvailLoading(false);
      return;
    }
    setAvailLoading(true);
    try {
      const range = getCalendarVisibleRange(calendarAnchor, calendarPeriod);
      const res = await bffClient.getAvailability(selectedCalendarId, {
        starts_at: range.startIso,
        ends_at: range.endIso,
        slot_duration_minutes: slotDuration,
      });
      setAvailableSlots(res.available_slots ?? []);
    } catch (err) {
      setAvailableSlots([]);
      setError(err instanceof Error ? err.message : 'Error consultando disponibilidad');
    } finally {
      setAvailLoading(false);
    }
  }, [selectedCalendarId, calendarAnchor, calendarPeriod, slotDuration]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  const handleToggleFavoriteCalendar = () => {
    if (!selectedCalendarId) return;
    if (favoriteCalendarId === selectedCalendarId) {
      writeFavoriteCalendarId(user, null);
      setFavoriteCalendarId(null);
      toast.info('Calendario favorito eliminado.');
    } else {
      const cal = calendars.find((c) => c.id === selectedCalendarId);
      writeFavoriteCalendarId(user, selectedCalendarId);
      setFavoriteCalendarId(selectedCalendarId);
      toast.success(
        cal
          ? `"${cal.name}" guardado como tu calendario favorito.`
          : 'Calendario favorito guardado.',
      );
    }
  };

  const refreshAll = useCallback(() => {
    return Promise.all([loadBaseData(), loadBookings(), loadAvailability()]);
  }, [loadBaseData, loadBookings, loadAvailability]);

  const openBookingDrawer = useCallback(
    (prefillStartsAt?: string, prefillClient?: Client | null) => {
      const defaultStart =
        prefillStartsAt ??
        (() => {
          const tomorrow = new Date();
          tomorrow.setDate(tomorrow.getDate() + 1);
          tomorrow.setHours(10, 0, 0, 0);
          return toLocalDateTimeInputValue(tomorrow.toISOString());
        })();

      dirtyRef.current = false;
      openDrawer({
        title: 'Nueva reserva',
        subtitle: prefillClient
          ? `Agendar reserva para ${prefillClient.full_name}.`
          : 'Selecciona cliente, servicios y horario disponible.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <BookingDrawerForm
            calendars={calendars}
            clients={clients}
            catalogItems={catalogItems}
            defaultCalendarId={selectedCalendarId}
            defaultStartsAtLocal={defaultStart}
            defaultCurrency={settings.locale.currency}
            defaultClient={prefillClient ?? null}
            canBookPast={isAdmin}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void Promise.all([loadBookings(), loadAvailability()]);
            }}
          />
        ),
      });
    },
    [
      openDrawer,
      closeDrawer,
      calendars,
      clients,
      catalogItems,
      selectedCalendarId,
      settings.locale.currency,
      isAdmin,
      loadBookings,
      loadAvailability,
    ],
  );

  // Auto-open the new booking drawer when navigated from Client360Drawer ("Agendar reserva")
  useEffect(() => {
    if (!initialBookingClient || loading) return;
    if (!canCreateBooking || calendars.length === 0) {
      onConsumeInitialBookingClient?.();
      return;
    }
    openBookingDrawer(undefined, initialBookingClient);
    onConsumeInitialBookingClient?.();
  }, [
    initialBookingClient,
    loading,
    canCreateBooking,
    calendars.length,
    openBookingDrawer,
    onConsumeInitialBookingClient,
  ]);

  const openAgendaSettingsView = useCallback(
    (opts?: { initialCreating?: boolean }) => {
      if (!isAdmin || !eventsEnabled) return;
      settingsDirtyRef.current = false;
      setAgendaSettingsState({
        open: true,
        initialCreating: Boolean(opts?.initialCreating),
      });
    },
    [isAdmin, eventsEnabled],
  );

  const closeAgendaSettingsView = useCallback(
    async (force = false) => {
      if (!force && settingsDirtyRef.current) {
        const ok = await confirm({
          title: 'Cambios sin guardar',
          message:
            'Tienes cambios sin guardar en la configuración de agenda. ¿Deseas salir y descartarlos?',
          variant: 'danger',
          confirmLabel: 'Descartar cambios',
          cancelLabel: 'Seguir editando',
        });
        if (!ok) return;
      }
      settingsDirtyRef.current = false;
      setAgendaSettingsState({ open: false, initialCreating: false });
    },
    [confirm],
  );

  const handleTransitionStatus = useCallback(
    async (booking: EnrichedBooking, targetStatus: BookingStatus) => {
      if (busyBookingId === booking.id) return;
      if (targetStatus === 'CANCELLED') {
        const ok = await confirm({
          title: `Cancelar reserva ${booking.booking_code}`,
          message:
            '¿Deseas cancelar esta reserva? El horario quedará disponible nuevamente para otros clientes.',
          variant: 'danger',
          confirmLabel: 'Cancelar reserva',
        });
        if (!ok) return;
      }

      setBusyBookingId(booking.id);
      try {
        const updated = await bffClient.transitionBookingStatus(booking.id, {
          status: targetStatus,
          cancellationReason:
            targetStatus === 'CANCELLED' ? 'Cancelada desde el portal' : undefined,
        });
        toast.success(
          `Reserva ${updated.booking_code} marcada como ${BOOKING_STATUS_LABEL[updated.status] ?? updated.status}.`,
        );
        await Promise.all([loadBookings(), loadAvailability()]);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'Error actualizando estado de la reserva',
          );
        }
      } finally {
        setBusyBookingId((prev) => (prev === booking.id ? null : prev));
      }
    },
    [busyBookingId, confirm, toast, loadBookings, loadAvailability],
  );

  const handleDeleteBooking = useCallback(
    async (booking: EnrichedBooking) => {
      if (busyBookingId === booking.id) return;
      const ok = await confirm({
        title: `Eliminar reserva ${booking.booking_code}`,
        message: '¿Seguro que deseas eliminar esta reserva del listado?',
        variant: 'danger',
        confirmLabel: 'Eliminar',
      });
      if (!ok) return;

      setBusyBookingId(booking.id);
      try {
        await bffClient.deleteBooking(booking.id);
        toast.success(`Reserva ${booking.booking_code} eliminada.`);
        await Promise.all([loadBookings(), loadAvailability()]);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando reserva');
        }
      } finally {
        setBusyBookingId((prev) => (prev === booking.id ? null : prev));
      }
    },
    [busyBookingId, confirm, toast, loadBookings, loadAvailability],
  );

  const openBookingDetailDrawer = useCallback(
    (booking: EnrichedBooking) => {
      dirtyRef.current = false;
      openDrawer({
        title: `Reserva ${booking.booking_code}`,
        subtitle: booking.client?.full_name ?? 'Detalle de la reserva',
        size: 'md',
        content: (
          <BookingDetailDrawer
            booking={booking}
            canWriteBookings={canWriteBookings}
            onTransition={async (b, targetStatus) => {
              await handleTransitionStatus(b, targetStatus);
              closeDrawer(true);
            }}
            onDelete={async (b) => {
              await handleDeleteBooking(b);
              closeDrawer(true);
            }}
          />
        ),
      });
    },
    [openDrawer, closeDrawer, canWriteBookings, handleTransitionStatus, handleDeleteBooking],
  );

  const filteredBookings = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return bookings.filter((b) => {
      if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;

      if (!q) return true;
      return (
        b.booking_code.toLowerCase().includes(q) ||
        (b.client?.full_name.toLowerCase().includes(q) ?? false) ||
        (b.calendar_name?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [bookings, statusFilter, searchTerm]);

  const selectedCalendar = calendars.find((c) => c.id === selectedCalendarId) ?? null;

  // Exclude any event_id managed by a booking (unfiltered bookings set) so reservations never render twice
  const freeCalendarEvents = useMemo(() => {
    const bookingEventIds = new Set(
      bookings.map((b) => b.event_id).filter((id): id is string => Boolean(id)),
    );
    const q = searchTerm.trim().toLowerCase();
    return rawCalendarEvents.filter((ev) => {
      if (bookingEventIds.has(ev.event_id)) return false;
      if (!q) return true;
      return ev.title.toLowerCase().includes(q);
    });
  }, [rawCalendarEvents, bookings, searchTerm]);

  const openCalendarEventDrawer = useCallback(
    (existing?: CalendarEventInstance | null, prefillStartLocal?: string) => {
      if (!selectedCalendar) return;
      if (!existing && !canWriteEvents) return;
      dirtyRef.current = false;
      openDrawer({
        title: existing ? 'Evento del calendario' : 'Nuevo evento',
        subtitle: selectedCalendar.name,
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <CalendarEventDrawer
            calendar={selectedCalendar}
            existingInstance={existing ?? null}
            defaultStartsAtLocal={prefillStartLocal}
            canWriteEvents={canWriteEvents}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void Promise.all([loadBookings(), loadAvailability()]);
            }}
          />
        ),
      });
    },
    [selectedCalendar, canWriteEvents, openDrawer, closeDrawer, loadBookings, loadAvailability],
  );

  const openSlotDrawer = useCallback(
    (prefillStartsAt: string) => {
      if (!selectedCalendar) return;
      if (!canCreateBooking && !canWriteEvents) return;

      const parsedStart = new Date(prefillStartsAt);
      const isPast = !Number.isNaN(parsedStart.getTime()) && parsedStart.getTime() < Date.now();
      const initialMode: 'booking' | 'event' =
        !canCreateBooking || (!isAdmin && isPast && canWriteEvents) ? 'event' : 'booking';

      dirtyRef.current = false;
      openDrawer({
        title: 'Agendar o crear evento',
        subtitle: selectedCalendar.name,
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <CalendarSlotDrawer
            selectedCalendar={selectedCalendar}
            calendars={calendars}
            clients={clients}
            catalogItems={catalogItems}
            defaultStartsAtLocal={prefillStartsAt}
            defaultCurrency={settings.locale.currency}
            canCreateBooking={canCreateBooking}
            canWriteEvents={canWriteEvents}
            canBookPast={isAdmin}
            initialMode={initialMode}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void Promise.all([loadBookings(), loadAvailability()]);
            }}
          />
        ),
      });
    },
    [
      selectedCalendar,
      canCreateBooking,
      canWriteEvents,
      isAdmin,
      openDrawer,
      closeDrawer,
      calendars,
      clients,
      catalogItems,
      settings.locale.currency,
      loadBookings,
      loadAvailability,
    ],
  );

  if (agendaSettingsState.open && isAdmin && eventsEnabled) {
    return (
      <AgendaSettingsDrawer
        calendars={calendars}
        selectedCalendarId={selectedCalendarId}
        defaultTimezone={settings.locale.timezone}
        tenantUsers={tenantUsers}
        calendarSettings={calendarSettings}
        canCreateCalendar={canCreateCalendar}
        initialCreating={agendaSettingsState.initialCreating}
        onDirtyChange={(dirty) => {
          settingsDirtyRef.current = dirty;
        }}
        onCalendarCreated={(created) => {
          setSelectedCalendarId(created.id);
          void loadBaseData();
        }}
        onCalendarUpdated={(updated) => {
          setCalendars((prev) =>
            prev.map((c) => {
              if (c.id === updated.id) return updated;
              if (
                updated.is_web_default &&
                updated.owner_user_id &&
                c.owner_user_id === updated.owner_user_id &&
                c.is_web_default
              ) {
                return { ...c, is_web_default: false };
              }
              return c;
            }),
          );
          void loadAvailability();
        }}
        onWhatsappSettingsUpdated={(saved) => {
          setCalendarSettings(saved);
        }}
        onClose={(force) => {
          void closeAgendaSettingsView(Boolean(force));
        }}
      />
    );
  }

  return (
    <div className="bookings-page">
      <div className="bookings-compact-header">
        <h1 className="page-title">Agenda y Reservas</h1>
        <div className="bookings-compact-actions">
          <Button
            variant="ghost"
            size="sm"
            icon={
              <RefreshCw
                size={15}
                className={loading || bookingsLoading || availLoading ? 'btn-spinner' : ''}
              />
            }
            onClick={() => {
              void refreshAll();
            }}
            disabled={loading || bookingsLoading}
            aria-label="Actualizar agenda"
            title="Actualizar agenda"
          />
          {isAdmin && eventsEnabled && (
            <Button
              variant="secondary"
              size="sm"
              icon={<SlidersHorizontal size={14} />}
              onClick={() => openAgendaSettingsView()}
            >
              Configuración de agenda
            </Button>
          )}
          {canWriteEvents && selectedCalendar && (
            <Button
              variant="secondary"
              size="sm"
              icon={<CalendarOff size={14} />}
              onClick={() => openCalendarEventDrawer(null)}
            >
              Nuevo evento
            </Button>
          )}
          {canCreateBooking && selectedCalendar && (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => openBookingDrawer()}
            >
              Nueva reserva
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      {!loading && calendars.length === 0 ? (
        <div className="card">
          <EmptyState
            title="Aún no tienes calendarios creados"
            description="Crea tu primer calendario (sala, box o profesional) para comenzar a gestionar disponibilidad y reservas."
            icon={<CalendarPlus size={24} />}
            action={
              canCreateCalendar ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<CalendarPlus size={14} />}
                  onClick={() => openAgendaSettingsView({ initialCreating: true })}
                >
                  Crear primer calendario
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <BookingsCalendar
          calendars={calendars}
          selectedCalendarId={selectedCalendarId}
          favoriteCalendarId={favoriteCalendarId}
          onSelectCalendar={setSelectedCalendarId}
          onToggleFavoriteCalendar={handleToggleFavoriteCalendar}
          onConfigureCalendar={
            isAdmin && eventsEnabled ? () => openAgendaSettingsView() : undefined
          }
          bookings={filteredBookings}
          calendarEvents={freeCalendarEvents}
          workingHours={selectedCalendar?.working_hours ?? null}
          availableSlots={availableSlots}
          availabilityLoading={availLoading}
          selectedCalendarName={selectedCalendar?.name ?? null}
          slotDurationMinutes={slotDuration}
          onSlotDurationChange={setSlotDuration}
          showAvailableSlots={showAvailableSlots}
          searchTerm={searchTerm}
          onSearchTermChange={setSearchTerm}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          periodMode={calendarPeriod}
          anchorDate={calendarAnchor}
          isLoading={loading || bookingsLoading}
          canCreateBooking={canCreateBooking}
          canCreateEvent={canWriteEvents && Boolean(selectedCalendar)}
          canBookPast={isAdmin}
          statusLabels={BOOKING_STATUS_LABEL}
          statusTone={bookingStatusTone}
          onToggleShowAvailable={() => setShowAvailableSlots((prev) => !prev)}
          onCopyFeedback={(copied, message) => {
            if (copied) {
              toast.success(message);
            } else {
              toast.info(message);
            }
          }}
          onPeriodModeChange={setCalendarPeriod}
          onAnchorDateChange={setCalendarAnchor}
          onSelectBooking={openBookingDetailDrawer}
          onSelectCalendarEvent={(ev) => openCalendarEventDrawer(ev)}
          onSelectEmptySlot={(startsAtLocal) => {
            openSlotDrawer(startsAtLocal);
          }}
        />
      )}
    </div>
  );
}
