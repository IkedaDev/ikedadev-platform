import {
  AlertTriangle,
  CalendarOff,
  CalendarPlus,
  Check,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { BookingsCalendar } from '../components/bookings/BookingsCalendar';
import { CalendarEventDrawer } from '../components/bookings/CalendarEventDrawer';
import { CalendarWorkingHoursDrawer } from '../components/bookings/CalendarWorkingHoursDrawer';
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
  CalendarWhatsappMode,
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
  formatDateTime,
  formatMoney,
  useDrawer,
  useModal,
  useToast,
  type SearchableOption,
  type StatusTone,
} from '../ui';

type StatusFilter = 'ALL' | BookingStatus;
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

interface CalendarDrawerFormProps {
  defaultTimezone: string;
  tenantUsers: TenantUser[];
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (created: Calendar) => void;
  onCancel: () => void;
}

function CalendarDrawerForm({
  defaultTimezone,
  tenantUsers,
  onDirtyChange,
  onSaved,
  onCancel,
}: CalendarDrawerFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState(defaultTimezone || 'America/Santiago');
  const [preventOverlaps, setPreventOverlaps] = useState(true);
  const [isPublic, setIsPublic] = useState(false);
  const [ownerUserId, setOwnerUserId] = useState('');
  const [isWebDefault, setIsWebDefault] = useState(false);
  const [publicLabel, setPublicLabel] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [displayOrder, setDisplayOrder] = useState('0');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const activeUsers = tenantUsers.filter((u) => u.is_active);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError('El nombre del calendario es obligatorio.');
      return;
    }

    const parsedOrder = Number.parseInt(displayOrder.trim() || '0', 10);
    if (!Number.isFinite(parsedOrder)) {
      setFormError('El orden de visualización debe ser un número entero.');
      return;
    }

    setSaving(true);
    try {
      const created = await bffClient.createCalendar({
        name: name.trim(),
        timezone: timezone.trim() || 'America/Santiago',
        allow_overlaps: !preventOverlaps,
        is_public: isPublic,
        owner_user_id: ownerUserId ? ownerUserId : null,
        is_web_default: isWebDefault,
        public_label: publicLabel.trim() ? publicLabel.trim() : null,
        contact_phone: contactPhone.trim() ? contactPhone.trim() : null,
        display_order: parsedOrder,
      });
      toast.success(`Calendario "${created.name}" creado.`);
      onDirtyChange(false);
      onSaved(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error creando calendario';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <Input
        label="Nombre"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Box Atención 1 o Sala Principal"
      />

      <Input
        label="Zona horaria"
        value={timezone}
        onChange={(e) => {
          setTimezone(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="America/Santiago"
      />

      <Select
        label="Colaborador asignado"
        value={ownerUserId}
        onChange={(e) => {
          setOwnerUserId(e.target.value);
          onDirtyChange(true);
        }}
        hint="Asigna este calendario a un integrante del equipo o déjalo como general."
      >
        <option value="">Sin asignar / General</option>
        {activeUsers.map((u) => (
          <option key={u.id} value={u.id}>
            {u.full_name} ({u.email})
          </option>
        ))}
      </Select>

      <Input
        label="Nombre visible en la web"
        value={publicLabel}
        maxLength={120}
        onChange={(e) => {
          setPublicLabel(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Camila · Masoterapia"
        hint="Opcional. Si lo dejas vacío se usará el nombre del calendario."
      />

      <div className="form-grid-2">
        <Input
          label="WhatsApp de este calendario"
          value={contactPhone}
          maxLength={32}
          onChange={(e) => {
            setContactPhone(e.target.value);
            onDirtyChange(true);
          }}
          placeholder="Ej: +56 9 1234 5678"
          hint="Opcional. Usado en modo WhatsApp por calendario."
        />

        <Input
          label="Orden en la web"
          type="number"
          value={displayOrder}
          onChange={(e) => {
            setDisplayOrder(e.target.value);
            onDirtyChange(true);
          }}
          hint="Menor número aparece primero."
        />
      </div>

      <Checkbox
        checked={preventOverlaps}
        onChange={(e) => {
          setPreventOverlaps(e.target.checked);
          onDirtyChange(true);
        }}
        label="Evitar reservas simultáneas en el mismo horario"
      />

      <div className="stack-xs">
        <Checkbox
          checked={isWebDefault}
          onChange={(e) => {
            const nextChecked = e.target.checked;
            setIsWebDefault(nextChecked);
            if (nextChecked && !isPublic) {
              setIsPublic(true);
            }
            onDirtyChange(true);
          }}
          label="Calendario por defecto en la web"
        />
        <span className="text-xs text-muted">
          Solo 1 calendario por colaborador se muestra en tu sitio web.
        </span>
      </div>

      <div className="stack-xs">
        <Checkbox
          checked={isPublic}
          onChange={(e) => {
            setIsPublic(e.target.checked);
            onDirtyChange(true);
          }}
          label="Calendario público (solo disponibilidad)"
        />
      </div>

      {isWebDefault && !isPublic && (
        <div className="alert-banner alert-banner-warning" role="status">
          <AlertTriangle size={16} />
          <div className="alert-banner-body">
            Activa «Calendario público» para que este calendario aparezca en tu sitio web.
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Crear calendario
        </Button>
      </div>
    </form>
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
        <div className="tabs" role="tablist" aria-label="Tipo de registro en agenda">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'booking'}
            className={`tab-btn ${mode === 'booking' ? 'active' : ''}`}
            onClick={() => {
              setMode('booking');
              onDirtyChange(false);
            }}
          >
            Reserva (con servicio)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'event'}
            className={`tab-btn ${mode === 'event' ? 'active' : ''}`}
            onClick={() => {
              setMode('event');
              onDirtyChange(false);
            }}
          >
            Evento libre
          </button>
        </div>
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
  const [savingWhatsappMode, setSavingWhatsappMode] = useState(false);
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

  const dirtyRef = useRef(false);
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
  const crmEnabled = settings.features.crm !== false;
  const catalogEnabled = settings.features.catalog !== false;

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

  const openCalendarDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Nuevo calendario',
      subtitle: 'Agrega una sala, box o profesional con agenda propia.',
      size: 'sm',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <CalendarDrawerForm
          defaultTimezone={settings.locale.timezone}
          tenantUsers={tenantUsers}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onSaved={(created) => {
            closeDrawer(true);
            setSelectedCalendarId(created.id);
            void loadBaseData();
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, settings.locale.timezone, tenantUsers, loadBaseData]);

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
  const isSelectedFavorite = Boolean(
    selectedCalendarId && favoriteCalendarId === selectedCalendarId,
  );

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

  const handleWhatsappModeChange = useCallback(
    async (nextMode: CalendarWhatsappMode) => {
      if (!isAdmin || !eventsEnabled || savingWhatsappMode) return;
      const previous = calendarSettings;
      setCalendarSettings({ whatsapp_mode: nextMode });
      setSavingWhatsappMode(true);
      try {
        const saved = await bffClient.updateCalendarSettings({ whatsapp_mode: nextMode });
        setCalendarSettings(saved);
        toast.success(
          saved.whatsapp_mode === 'PER_CALENDAR'
            ? 'Reservas web configuradas con WhatsApp individual por calendario.'
            : 'Reservas web configuradas con el WhatsApp general del negocio.',
        );
      } catch (err) {
        setCalendarSettings(previous);
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error
              ? err.message
              : 'No pudimos actualizar la configuración de WhatsApp.',
          );
        }
      } finally {
        setSavingWhatsappMode(false);
      }
    },
    [isAdmin, eventsEnabled, savingWhatsappMode, calendarSettings, toast],
  );

  const openWorkingHoursDrawer = useCallback(() => {
    if (!selectedCalendar || !isAdmin) return;
    dirtyRef.current = false;
    openDrawer({
      title: 'Configurar calendario',
      subtitle: selectedCalendar.name,
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <CalendarWorkingHoursDrawer
          calendar={selectedCalendar}
          tenantUsers={tenantUsers}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onSaved={(updated) => {
            closeDrawer(true);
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
        />
      ),
    });
  }, [selectedCalendar, isAdmin, tenantUsers, openDrawer, closeDrawer, loadAvailability]);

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

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Agenda y Reservas</h1>
          <p className="page-subtitle">
            Visualiza citas, consulta horarios disponibles al instante y gestiona tu agenda.
          </p>
        </div>
        <div className="page-actions">
          {canCreateCalendar && (
            <Button
              variant="secondary"
              icon={<CalendarPlus size={15} />}
              onClick={openCalendarDrawer}
            >
              Nuevo calendario
            </Button>
          )}
          {canWriteEvents && selectedCalendar && (
            <Button
              variant="secondary"
              icon={<CalendarOff size={15} />}
              onClick={() => openCalendarEventDrawer(null)}
            >
              Nuevo evento
            </Button>
          )}
          <Button
            variant="secondary"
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
          >
            Actualizar
          </Button>
          {canCreateBooking && selectedCalendar && (
            <Button
              variant="primary"
              icon={<Plus size={15} />}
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

      {isAdmin && eventsEnabled && (
        <div className="card">
          <div className="card-header">
            <div className="row-sm">
              <MessageCircle size={18} />
              <div>
                <h2 className="card-title">Destino de reservas por WhatsApp</h2>
                <p className="card-subtitle">
                  {calendarSettings.whatsapp_mode === 'PER_CALENDAR'
                    ? 'Cada calendario público usará su propio WhatsApp configurado. Si un calendario no tiene número propio, usará automáticamente el WhatsApp general del negocio.'
                    : 'Todas las reservas realizadas desde tu sitio web se enviarán al WhatsApp general del negocio.'}
                </p>
              </div>
            </div>
            <StatusBadge
              label={
                calendarSettings.whatsapp_mode === 'PER_CALENDAR' ? 'Por calendario' : 'General'
              }
              tone={calendarSettings.whatsapp_mode === 'PER_CALENDAR' ? 'blue' : 'emerald'}
            />
          </div>
          <div className="form-grid-2">
            <Select
              label="Estrategia de WhatsApp web"
              value={calendarSettings.whatsapp_mode}
              disabled={savingWhatsappMode}
              onChange={(e) => {
                void handleWhatsappModeChange(e.target.value as CalendarWhatsappMode);
              }}
            >
              <option value="GENERAL">WhatsApp general del negocio</option>
              <option value="PER_CALENDAR">WhatsApp individual por calendario</option>
            </Select>
          </div>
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
                  onClick={openCalendarDrawer}
                >
                  Crear primer calendario
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          {/* Unified Calendar Controls */}
          <div className="card card-compact stack-md">
            <div className="bcal-controls-grid">
              <div className="bcal-calendar-picker">
                <Select
                  label="Calendario"
                  value={selectedCalendarId}
                  onChange={(e) => setSelectedCalendarId(e.target.value)}
                >
                  {calendars.map((cal) => (
                    <option key={cal.id} value={cal.id}>
                      {cal.name}
                      {cal.id === favoriteCalendarId ? ' ★' : ''}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="secondary"
                  size="md"
                  type="button"
                  className={`bcal-fav-btn ${isSelectedFavorite ? 'is-favorite' : ''}`}
                  disabled={!selectedCalendarId}
                  icon={<Star size={16} fill={isSelectedFavorite ? 'currentColor' : 'none'} />}
                  onClick={handleToggleFavoriteCalendar}
                  aria-label={
                    isSelectedFavorite
                      ? 'Quitar calendario favorito'
                      : 'Marcar como calendario favorito'
                  }
                  title={
                    isSelectedFavorite
                      ? 'Calendario favorito (clic para quitar)'
                      : 'Marcar como calendario favorito'
                  }
                />
                {isAdmin && selectedCalendar && (
                  <Button
                    variant="secondary"
                    size="md"
                    type="button"
                    className="bcal-hours-btn"
                    icon={<SlidersHorizontal size={15} />}
                    onClick={openWorkingHoursDrawer}
                    title="Configurar calendario, colaborador, web y horario de atención"
                  >
                    Configurar
                  </Button>
                )}
              </div>

              <Select
                label="Bloque de disponibilidad"
                value={String(slotDuration)}
                disabled={!selectedCalendarId}
                onChange={(e) => setSlotDuration(Number(e.target.value))}
              >
                <option value="15">15 minutos</option>
                <option value="30">30 minutos</option>
                <option value="45">45 minutos</option>
                <option value="60">60 minutos</option>
              </Select>

              <Input
                label="Buscar en agenda"
                icon={<Search size={14} />}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Código, cliente o evento..."
              />
            </div>

            <div className="row-between row-wrap">
              <div className="filter-pills">
                {(
                  ['ALL', 'SCHEDULED', 'PENDING', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as StatusFilter[]
                ).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`pill-btn ${statusFilter === st ? 'active' : ''}`}
                    onClick={() => setStatusFilter(st)}
                  >
                    {st === 'ALL' ? 'Todos los estados' : BOOKING_STATUS_LABEL[st]}
                  </button>
                ))}
              </div>

              {selectedCalendar && (
                <StatusBadge
                  label={
                    selectedCalendar.allow_overlaps
                      ? 'Permite reservas simultáneas'
                      : 'Sin reservas simultáneas'
                  }
                  tone={selectedCalendar.allow_overlaps ? 'amber' : 'blue'}
                />
              )}
            </div>
          </div>

          <BookingsCalendar
            bookings={filteredBookings}
            calendarEvents={freeCalendarEvents}
            workingHours={selectedCalendar?.working_hours ?? null}
            availableSlots={availableSlots}
            availabilityLoading={availLoading}
            selectedCalendarName={selectedCalendar?.name ?? null}
            slotDurationMinutes={slotDuration}
            showAvailableSlots={showAvailableSlots}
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
        </>
      )}
    </div>
  );
}
