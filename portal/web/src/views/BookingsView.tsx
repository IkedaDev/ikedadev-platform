import {
  CalendarOff,
  CalendarPlus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { AgendaSettingsDrawer } from '../components/bookings/AgendaSettingsDrawer';
import { BookingDetailDrawer } from '../components/bookings/BookingDetailDrawer';
import { BookingDrawerForm } from '../components/bookings/BookingDrawerForm';
import {
  BookingsCalendar,
  type BookingsStatusFilter,
} from '../components/bookings/BookingsCalendar';
import { CalendarEventDrawer } from '../components/bookings/CalendarEventDrawer';
import { CalendarSlotDrawer } from '../components/bookings/CalendarSlotDrawer';
import {
  getCalendarVisibleRange,
  type CalendarPeriodMode,
} from '../components/bookings/bookingCalendarUtils';
import {
  BOOKING_STATUS_LABEL,
  bookingStatusTone,
  readFavoriteCalendarId,
  toLocalDateTimeInputValue,
  writeFavoriteCalendarId,
} from '../components/bookings/bookingViewHelpers';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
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
import { Button, EmptyState, useDrawer, useModal, useToast } from '../ui';

type StatusFilter = BookingsStatusFilter;

export interface BookingsViewProps {
  user: AuthUser;
  health?: BffHealth | null;
  initialBookingClient?: Client | null;
  onConsumeInitialBookingClient?: () => void;
}

export function BookingsView({
  user,
  health,
  initialBookingClient,
  onConsumeInitialBookingClient,
}: BookingsViewProps) {
  const { settings } = useTheme();
  const { can, isAdmin } = usePermissions(user);
  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(settings.features, health),
    [settings.features, health],
  );
  const canWriteBookings = can('bookings:write');
  const canWriteEvents = can('events:write');
  const canChargeBooking = effectiveFeatures.billing && can('billing:write');
  const canSendReceiptEmail = effectiveFeatures.notifications && can('notifications:send');
  const canCreateCalendar = effectiveFeatures.events && isAdmin;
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
            canChargeBooking={canChargeBooking}
            canSendReceiptEmail={canSendReceiptEmail}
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
    [
      openDrawer,
      closeDrawer,
      canWriteBookings,
      canChargeBooking,
      canSendReceiptEmail,
      handleTransitionStatus,
      handleDeleteBooking,
    ],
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
