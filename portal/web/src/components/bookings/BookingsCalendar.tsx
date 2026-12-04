import {
  CalendarOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Plus,
  Repeat,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  BookingStatus,
  Calendar,
  CalendarEventInstance,
  EnrichedBooking,
  TimeRange,
} from '../../types/api';
import { Button, Skeleton, StatusBadge, formatMoney, type StatusTone } from '../../ui';
import {
  WEEKDAY_SHORT_LABELS,
  bookingStatusCssClass,
  buildLocalDateTimeInput,
  computeVisibleHours,
  formatAvailableSlotsForClipboard,
  formatBookingTimeRange,
  formatHourLabel,
  formatPeriodTitle,
  formatSlotTime,
  getCalendarVisibleRange,
  groupAvailableSlotsByDateAndHour,
  groupBookingsByDateAndHour,
  groupBookingsByDateKey,
  groupCalendarEventsByDateAndHour,
  groupCalendarEventsByDateKey,
  isHourOutsideWorkingHours,
  navigateAnchorDate,
  toLocalDateKey,
  toLocalDateTimeInput,
  type CalendarPeriodMode,
} from './bookingCalendarUtils';

export interface BookingsCalendarProps {
  bookings: EnrichedBooking[];
  calendarEvents: CalendarEventInstance[];
  workingHours: Calendar['working_hours'] | null;
  availableSlots: TimeRange[];
  availabilityLoading: boolean;
  selectedCalendarName: string | null;
  slotDurationMinutes: number;
  showAvailableSlots: boolean;
  periodMode: CalendarPeriodMode;
  anchorDate: Date;
  isLoading: boolean;
  canCreateBooking: boolean;
  canCreateEvent: boolean;
  canBookPast: boolean;
  statusLabels: Record<BookingStatus, string>;
  statusTone: (status: BookingStatus) => StatusTone;
  onToggleShowAvailable: () => void;
  onCopyFeedback: (copied: boolean, message: string) => void;
  onPeriodModeChange: (mode: CalendarPeriodMode) => void;
  onAnchorDateChange: (nextDate: Date) => void;
  onSelectBooking: (booking: EnrichedBooking) => void;
  onSelectCalendarEvent: (event: CalendarEventInstance) => void;
  onSelectEmptySlot: (startsAtLocal: string) => void;
}

const MAX_MONTH_VISIBLE_EVENTS = 3;

export function BookingsCalendar({
  bookings,
  calendarEvents,
  workingHours,
  availableSlots,
  availabilityLoading,
  selectedCalendarName,
  slotDurationMinutes,
  showAvailableSlots,
  periodMode,
  anchorDate,
  isLoading,
  canCreateBooking,
  canCreateEvent,
  canBookPast,
  statusLabels,
  statusTone,
  onToggleShowAvailable,
  onCopyFeedback,
  onPeriodModeChange,
  onAnchorDateChange,
  onSelectBooking,
  onSelectCalendarEvent,
  onSelectEmptySlot,
}: BookingsCalendarProps) {
  const [justCopied, setJustCopied] = useState(false);

  const visibleRange = useMemo(
    () => getCalendarVisibleRange(anchorDate, periodMode),
    [anchorDate, periodMode],
  );

  const periodTitle = useMemo(
    () => formatPeriodTitle(anchorDate, periodMode),
    [anchorDate, periodMode],
  );

  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const todayKey = toLocalDateKey(nowDate);
  const nowHour = nowDate.getHours();
  const canInteractWithSlot = canCreateBooking || canCreateEvent;

  const bookingsByDay = useMemo(() => groupBookingsByDateKey(bookings), [bookings]);
  const bookingsByDayHour = useMemo(() => groupBookingsByDateAndHour(bookings), [bookings]);
  const eventsByDay = useMemo(() => groupCalendarEventsByDateKey(calendarEvents), [calendarEvents]);
  const eventsByDayHour = useMemo(
    () => groupCalendarEventsByDateAndHour(calendarEvents),
    [calendarEvents],
  );
  const visibleHours = useMemo(
    () => computeVisibleHours(bookings, calendarEvents, workingHours),
    [bookings, calendarEvents, workingHours],
  );

  const minVisibleHour = visibleHours[0] ?? 8;
  const maxVisibleHour = visibleHours[visibleHours.length - 1] ?? 21;

  const availableByDayHour = useMemo(
    () => groupAvailableSlotsByDateAndHour(availableSlots, minVisibleHour, maxVisibleHour),
    [availableSlots, minVisibleHour, maxVisibleHour],
  );

  const hasSingleCalendar = Boolean(selectedCalendarName);
  const canShowAvailability = hasSingleCalendar && periodMode !== 'month';

  const handleGoToday = () => {
    onAnchorDateChange(new Date());
  };

  const handleStep = (direction: -1 | 1) => {
    onAnchorDateChange(navigateAnchorDate(anchorDate, periodMode, direction));
  };

  const handleEmptySlotClick = (day: Date, hour: number) => {
    if (!canInteractWithSlot) return;
    const slotStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, 0, 0, 0);
    if (!canBookPast && !canCreateEvent && slotStart.getTime() < Date.now()) return;
    onSelectEmptySlot(buildLocalDateTimeInput(day, hour, 0));
  };

  const handleAvailableSlotClick = (slot: TimeRange) => {
    if (!canCreateBooking) return;
    if (!canBookPast && new Date(slot.starts_at).getTime() < Date.now()) return;
    const localVal = toLocalDateTimeInput(slot.starts_at);
    if (localVal) {
      onSelectEmptySlot(localVal);
    }
  };

  const handleDayJump = (day: Date) => {
    onAnchorDateChange(day);
    onPeriodModeChange('day');
  };

  const handleCopyAvailability = async (targetDays?: Date[]) => {
    if (!selectedCalendarName) {
      onCopyFeedback(false, 'Selecciona un calendario específico para copiar horarios disponibles.');
      return;
    }

    const daysToFormat = targetDays ?? visibleRange.days;
    const text = formatAvailableSlotsForClipboard({
      slots: availableSlots,
      days: daysToFormat,
      calendarName: selectedCalendarName,
      slotDurationMinutes,
      minHour: minVisibleHour,
      maxHour: maxVisibleHour,
    });

    if (!text) {
      onCopyFeedback(false, 'No hay horarios disponibles en el período seleccionado.');
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 1800);
      onCopyFeedback(true, 'Horarios disponibles copiados al portapapeles.');
    } catch {
      onCopyFeedback(false, 'No se pudo copiar al portapapeles en este navegador.');
    }
  };

  return (
    <div className="bcal-shell">
      {/* Top Toolbar */}
      <div className="bcal-toolbar">
        <div className="bcal-nav-group">
          <Button variant="secondary" size="sm" onClick={handleGoToday}>
            Hoy
          </Button>
          <div className="bcal-arrow-group">
            <Button
              variant="ghost"
              size="sm"
              icon={<ChevronLeft size={16} />}
              onClick={() => handleStep(-1)}
              aria-label="Período anterior"
              title="Período anterior"
            />
            <Button
              variant="ghost"
              size="sm"
              icon={<ChevronRight size={16} />}
              onClick={() => handleStep(1)}
              aria-label="Período siguiente"
              title="Período siguiente"
            />
          </div>
          <h3 className="bcal-period-title">{periodTitle}</h3>
        </div>

        <div className="bcal-toolbar-right">
          {canShowAvailability && (
            <>
              <Button
                variant={showAvailableSlots ? 'secondary' : 'ghost'}
                size="sm"
                icon={showAvailableSlots ? <Eye size={14} /> : <EyeOff size={14} />}
                onClick={onToggleShowAvailable}
                title={
                  showAvailableSlots
                    ? 'Ocultar bloques disponibles'
                    : 'Mostrar bloques disponibles'
                }
              >
                {showAvailableSlots ? 'Disponibles visibles' : 'Mostrar disponibles'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={justCopied ? <Check size={14} /> : <Copy size={14} />}
                onClick={() => {
                  void handleCopyAvailability();
                }}
                disabled={availabilityLoading}
                title="Copiar horarios libres para enviar al cliente"
              >
                {justCopied ? 'Copiado' : 'Copiar disponibles'}
              </Button>
            </>
          )}

          <div className="tabs" role="tablist" aria-label="Escala del calendario">
            {(
              [
                { id: 'month', label: 'Mes' },
                { id: 'week', label: 'Semana' },
                { id: 'day', label: 'Día' },
              ] as Array<{ id: CalendarPeriodMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={periodMode === opt.id}
                className={`tab-btn ${periodMode === opt.id ? 'active' : ''}`}
                onClick={() => onPeriodModeChange(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="bcal-legend">
        <span className="bcal-legend-item">
          <span className="bcal-legend-dot is-scheduled" />
          Agendada / En curso
        </span>
        <span className="bcal-legend-item">
          <span className="bcal-legend-dot is-pending" />
          Pendiente
        </span>
        <span className="bcal-legend-item">
          <span className="bcal-legend-dot is-completed" />
          Completada
        </span>
        <span className="bcal-legend-item">
          <span className="bcal-legend-dot is-cancelled" />
          Cancelada / No asistió
        </span>
        <span className="bcal-legend-item">
          <span className="bcal-legend-dot is-calendar-event" />
          Bloqueo / Evento
        </span>
        {canShowAvailability && showAvailableSlots && (
          <span className="bcal-legend-item">
            <span className="bcal-legend-dot is-available" />
            Bloque libre ({slotDurationMinutes} min)
          </span>
        )}
        <span className="bcal-legend-hint">
          {!hasSingleCalendar
            ? 'Selecciona un calendario específico para ver y copiar horarios disponibles.'
            : periodMode === 'month'
              ? 'Haz clic en el número de un día para ver y copiar sus horarios disponibles.'
              : canCreateBooking
                ? 'Haz clic en un bloque libre para agendar directamente en ese horario.'
                : 'Vista de solo lectura de reservas y disponibilidad.'}
        </span>
      </div>

      {/* Body */}
      {isLoading ? (
        <div className="bcal-loading">
          <Skeleton variant="line-lg" />
          <Skeleton variant="line" />
          <Skeleton variant="line" />
          <Skeleton variant="line-sm" />
        </div>
      ) : periodMode === 'month' ? (
        <div className="bcal-month-scroll">
          <div className="bcal-month-grid">
            {WEEKDAY_SHORT_LABELS.map((weekday) => (
              <div key={weekday} className="bcal-weekday-header">
                {weekday}
              </div>
            ))}

            {visibleRange.days.map((day) => {
              const key = toLocalDateKey(day);
              const isCurrentMonth = day.getMonth() === anchorDate.getMonth();
              const isToday = key === todayKey;
              const dayBookings = bookingsByDay.get(key) ?? [];
              const dayEvents = eventsByDay.get(key) ?? [];
              const totalItems = dayBookings.length + dayEvents.length;
              const visibleBookings = dayBookings.slice(0, MAX_MONTH_VISIBLE_EVENTS);
              const remainingSlots = Math.max(0, MAX_MONTH_VISIBLE_EVENTS - visibleBookings.length);
              const visibleEvents = dayEvents.slice(0, remainingSlots);
              const overflowCount = totalItems - (visibleBookings.length + visibleEvents.length);

              return (
                <div
                  key={key}
                  className={[
                    'bcal-month-cell',
                    !isCurrentMonth ? 'is-outside' : '',
                    isToday ? 'is-today' : '',
                    canInteractWithSlot ? 'is-interactive' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleEmptySlotClick(day, 10)}
                >
                  <div className="bcal-month-cell-header">
                    <button
                      type="button"
                      className={`bcal-day-number ${isToday ? 'is-today' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDayJump(day);
                      }}
                      title="Ver agenda y horarios disponibles de este día"
                    >
                      {day.getDate()}
                    </button>
                    {canInteractWithSlot && (
                      <button
                        type="button"
                        className="bcal-cell-quick-add"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleEmptySlotClick(day, 10);
                        }}
                        aria-label={`Nuevo registro el ${key}`}
                        title="Nueva reserva o evento en este día"
                      >
                        <Plus size={12} />
                      </button>
                    )}
                  </div>

                  <div className="bcal-month-events">
                    {visibleBookings.map((booking) => (
                      <button
                        key={booking.id}
                        type="button"
                        className={`bcal-event-pill ${bookingStatusCssClass(booking.status)}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectBooking(booking);
                        }}
                        title={`${formatBookingTimeRange(booking.starts_at, booking.ends_at)} · ${booking.client?.full_name ?? 'Sin cliente'}`}
                      >
                        <span className="bcal-event-pill-time">
                          {formatBookingTimeRange(booking.starts_at, booking.ends_at).split('–')[0]}
                        </span>
                        <span className="bcal-event-pill-title">
                          {booking.client?.full_name ?? booking.booking_code}
                        </span>
                      </button>
                    ))}
                    {visibleEvents.map((ev) => (
                      <button
                        key={`${ev.event_id}_${ev.time_range.starts_at}`}
                        type="button"
                        className="bcal-event-pill is-calendar-event"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCalendarEvent(ev);
                        }}
                        title={`${formatBookingTimeRange(ev.time_range.starts_at, ev.time_range.ends_at)} · ${ev.title}`}
                      >
                        <CalendarOff size={10} className="bcal-event-pill-icon" />
                        <span className="bcal-event-pill-time">
                          {formatSlotTime(ev.time_range.starts_at)}
                        </span>
                        <span className="bcal-event-pill-title">{ev.title}</span>
                      </button>
                    ))}
                    {overflowCount > 0 && (
                      <button
                        type="button"
                        className="bcal-more-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDayJump(day);
                        }}
                      >
                        +{overflowCount} más
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : periodMode === 'week' ? (
        <div className="bcal-week-scroll">
          <div className="bcal-week-grid">
            {/* Header row */}
            <div className="bcal-time-corner">Hora</div>
            {visibleRange.days.map((day, idx) => {
              const key = toLocalDateKey(day);
              const isToday = key === todayKey;
              const count = bookingsByDay.get(key)?.length ?? 0;
              return (
                <div
                  key={key}
                  className={`bcal-week-day-header ${isToday ? 'is-today' : ''}`}
                >
                  <button
                    type="button"
                    className="bcal-week-day-jump"
                    onClick={() => handleDayJump(day)}
                    title="Ver detalle de este día"
                  >
                    <span className="bcal-week-day-name">{WEEKDAY_SHORT_LABELS[idx]}</span>
                    <span className={`bcal-week-day-num ${isToday ? 'is-today' : ''}`}>
                      {day.getDate()}
                    </span>
                    {count > 0 && <span className="bcal-week-day-count">{count}</span>}
                  </button>
                  {hasSingleCalendar && (
                    <button
                      type="button"
                      className="bcal-day-copy-icon"
                      onClick={() => {
                        void handleCopyAvailability([day]);
                      }}
                      aria-label={`Copiar horarios disponibles del ${key}`}
                      title="Copiar disponibles de este día"
                    >
                      <Copy size={12} />
                    </button>
                  )}
                </div>
              );
            })}

            {/* Hourly rows */}
            {visibleHours.map((hour) => (
              <div key={hour} className="bcal-week-row-contents">
                <div
                  className={`bcal-time-gutter ${hour === nowHour ? 'is-current-hour' : ''}`}
                >
                  {formatHourLabel(hour)}
                </div>
                {visibleRange.days.map((day) => {
                  const dayKey = toLocalDateKey(day);
                  const isToday = dayKey === todayKey;
                  const isCurrentSlot = isToday && hour === nowHour;
                  const slotKey = `${dayKey}_${hour}`;
                  const slotBookings = bookingsByDayHour.get(slotKey) ?? [];
                  const slotEvents = eventsByDayHour.get(slotKey) ?? [];
                  const isNonWorking = isHourOutsideWorkingHours(day, hour, workingHours);
                  const freeSlots =
                    showAvailableSlots && hasSingleCalendar
                      ? (availableByDayHour.get(slotKey) ?? [])
                      : [];

                  return (
                    <div
                      key={slotKey}
                      className={[
                        'bcal-time-cell',
                        isToday ? 'is-today' : '',
                        isCurrentSlot ? 'is-current-slot' : '',
                        isNonWorking ? 'is-non-working' : '',
                        canInteractWithSlot ? 'is-interactive' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => handleEmptySlotClick(day, hour)}
                    >
                      {slotBookings.map((booking) => (
                        <button
                          key={booking.id}
                          type="button"
                          className={`bcal-event-card ${bookingStatusCssClass(booking.status)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectBooking(booking);
                          }}
                        >
                          <div className="bcal-event-card-top">
                            <span className="bcal-event-card-time">
                              {formatBookingTimeRange(booking.starts_at, booking.ends_at)}
                            </span>
                            <span className="bcal-event-card-dur">
                              {booking.total_duration_minutes}m
                            </span>
                          </div>
                          <div className="bcal-event-card-client">
                            {booking.client?.full_name ?? 'Sin cliente'}
                          </div>
                          {booking.items.length > 0 && (
                            <div className="bcal-event-card-meta">
                              {booking.items.map((i) => i.name_snapshot).join(', ')}
                            </div>
                          )}
                        </button>
                      ))}

                      {slotEvents.map((ev) => (
                        <button
                          key={`${ev.event_id}_${ev.time_range.starts_at}`}
                          type="button"
                          className="bcal-event-card is-calendar-event"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectCalendarEvent(ev);
                          }}
                        >
                          <div className="bcal-event-card-top">
                            <span className="bcal-event-card-time row-xs">
                              <CalendarOff size={10} />
                              {formatBookingTimeRange(ev.time_range.starts_at, ev.time_range.ends_at)}
                            </span>
                            {ev.is_recurring && (
                              <Repeat size={10} className="text-muted" aria-label="Recurrente" />
                            )}
                          </div>
                          <div className="bcal-event-card-client">{ev.title}</div>
                        </button>
                      ))}

                      {freeSlots.length > 0 && (
                        <div className="bcal-slot-chips">
                          {freeSlots.map((slot) => {
                            const isPast = new Date(slot.starts_at).getTime() < nowMs;
                            const isBlockedPast = !canBookPast && isPast;
                            return (
                              <button
                                key={slot.starts_at}
                                type="button"
                                className="bcal-avail-chip"
                                disabled={!canCreateBooking || isBlockedPast}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAvailableSlotClick(slot);
                                }}
                                title={
                                  isBlockedPast
                                    ? 'Horario ya transcurrido'
                                    : canCreateBooking
                                      ? `Agendar a las ${formatSlotTime(slot.starts_at)}`
                                      : `Disponible ${formatSlotTime(slot.starts_at)}–${formatSlotTime(slot.ends_at)}`
                                }
                              >
                                <Clock size={10} />
                                <span>{formatSlotTime(slot.starts_at)}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Day View */
        <div className="bcal-day-view">
          {visibleHours.map((hour) => {
            const day = visibleRange.days[0];
            const dayKey = toLocalDateKey(day);
            const isToday = dayKey === todayKey;
            const isCurrentSlot = isToday && hour === nowHour;
            const slotKey = `${dayKey}_${hour}`;
            const slotBookings = bookingsByDayHour.get(slotKey) ?? [];
            const slotEvents = eventsByDayHour.get(slotKey) ?? [];
            const isNonWorking = isHourOutsideWorkingHours(day, hour, workingHours);
            const freeSlots =
              showAvailableSlots && hasSingleCalendar
                ? (availableByDayHour.get(slotKey) ?? [])
                : [];

            return (
              <div
                key={hour}
                className={[
                  'bcal-day-row',
                  isCurrentSlot ? 'is-current-slot' : '',
                  isNonWorking ? 'is-non-working' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className={`bcal-day-hour ${isCurrentSlot ? 'is-current-hour' : ''}`}>
                  {formatHourLabel(hour)}
                </div>
                <div
                  className={['bcal-day-slot', canInteractWithSlot ? 'is-interactive' : '']
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleEmptySlotClick(day, hour)}
                >
                  {(slotBookings.length > 0 || slotEvents.length > 0) && (
                    <div className="bcal-day-events-grid">
                      {slotBookings.map((booking) => (
                        <button
                          key={booking.id}
                          type="button"
                          className={`bcal-event-card bcal-event-card-detailed ${bookingStatusCssClass(booking.status)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectBooking(booking);
                          }}
                        >
                          <div className="row-between row-wrap">
                            <span className="bcal-event-card-time row-xs">
                              <Clock size={12} />
                              {formatBookingTimeRange(booking.starts_at, booking.ends_at)} (
                              {booking.total_duration_minutes} min)
                            </span>
                            <StatusBadge
                              label={statusLabels[booking.status] ?? booking.status}
                              tone={statusTone(booking.status)}
                            />
                          </div>
                          <div className="bcal-event-card-client">
                            {booking.client?.full_name ?? 'Sin cliente'}
                          </div>
                          <div className="bcal-event-card-footer">
                            <span className="bcal-event-card-meta">
                              {booking.calendar_name ? `${booking.calendar_name} · ` : ''}
                              {booking.items.map((i) => i.name_snapshot).join(', ') ||
                                booking.booking_code}
                            </span>
                            <span className="bcal-event-card-price">
                              {formatMoney(booking.total_price, booking.currency)}
                            </span>
                          </div>
                        </button>
                      ))}

                      {slotEvents.map((ev) => (
                        <button
                          key={`${ev.event_id}_${ev.time_range.starts_at}`}
                          type="button"
                          className="bcal-event-card bcal-event-card-detailed is-calendar-event"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectCalendarEvent(ev);
                          }}
                        >
                          <div className="row-between row-wrap">
                            <span className="bcal-event-card-time row-xs">
                              <CalendarOff size={12} />
                              {formatBookingTimeRange(ev.time_range.starts_at, ev.time_range.ends_at)}
                            </span>
                            <StatusBadge
                              label={ev.is_recurring ? 'Bloqueo recurrente' : 'Bloqueo / Evento'}
                              tone="gray"
                            />
                          </div>
                          <div className="bcal-event-card-client">{ev.title}</div>
                        </button>
                      ))}
                    </div>
                  )}

                  {freeSlots.length > 0 ? (
                    <div className="bcal-day-avail-row">
                      <span className="bcal-day-avail-label">Disponibles:</span>
                      <div className="bcal-slot-chips">
                        {freeSlots.map((slot) => {
                          const isPast = new Date(slot.starts_at).getTime() < nowMs;
                          const isBlockedPast = !canBookPast && isPast;
                          return (
                            <button
                              key={slot.starts_at}
                              type="button"
                              className="bcal-avail-chip bcal-avail-chip-lg"
                              disabled={!canCreateBooking || isBlockedPast}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleAvailableSlotClick(slot);
                              }}
                              title={
                                isBlockedPast
                                  ? 'Horario ya transcurrido'
                                  : canCreateBooking
                                    ? `Agendar a las ${formatSlotTime(slot.starts_at)}`
                                    : `Disponible ${formatSlotTime(slot.starts_at)}–${formatSlotTime(slot.ends_at)}`
                              }
                            >
                              <Clock size={11} />
                              <span>
                                {formatSlotTime(slot.starts_at)}–{formatSlotTime(slot.ends_at)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : slotBookings.length === 0 && slotEvents.length === 0 ? (
                    isNonWorking ? (
                      <span className="bcal-day-nonworking-label">
                        Fuera de horario de atención{canInteractWithSlot ? ' (clic para agendar o crear evento)' : ''}
                      </span>
                    ) : canInteractWithSlot ? (
                      <span className="bcal-day-empty-hint">
                        <Plus size={13} /> Agendar o crear evento a las {formatHourLabel(hour)}
                      </span>
                    ) : null
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
