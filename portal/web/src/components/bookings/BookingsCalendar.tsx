import {
  CalendarDays,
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
  Search,
  SlidersHorizontal,
  Star,
} from 'lucide-react';
import { useMemo, useState, type CSSProperties } from 'react';
import type {
  BookingStatus,
  Calendar,
  CalendarEventInstance,
  EnrichedBooking,
  TimeRange,
} from '../../types/api';
import {
  Button,
  Select,
  Skeleton,
  StatusBadge,
  Tabs,
  formatMoney,
  type StatusTone,
} from '../../ui';
import {
  HOUR_HEIGHT_PX,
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
  groupBookingsByDateKey,
  groupCalendarEventsByDateKey,
  isHourOutsideWorkingHours,
  layoutDayTimelineItems,
  navigateAnchorDate,
  toLocalDateKey,
  toLocalDateTimeInput,
  type CalendarPeriodMode,
  type PositionedTimelineItem,
} from './bookingCalendarUtils';

export type BookingsStatusFilter = 'ALL' | BookingStatus;

export interface BookingsCalendarProps {
  calendars: Calendar[];
  selectedCalendarId: string;
  favoriteCalendarId: string | null;
  onSelectCalendar: (calendarId: string) => void;
  onToggleFavoriteCalendar: () => void;
  onConfigureCalendar?: () => void;
  bookings: EnrichedBooking[];
  calendarEvents: CalendarEventInstance[];
  workingHours: Calendar['working_hours'] | null;
  availableSlots: TimeRange[];
  availabilityLoading: boolean;
  selectedCalendarName: string | null;
  slotDurationMinutes: number;
  onSlotDurationChange: (minutes: number) => void;
  showAvailableSlots: boolean;
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  statusFilter: BookingsStatusFilter;
  onStatusFilterChange: (value: BookingsStatusFilter) => void;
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
  calendars,
  selectedCalendarId,
  favoriteCalendarId,
  onSelectCalendar,
  onToggleFavoriteCalendar,
  onConfigureCalendar,
  bookings,
  calendarEvents,
  workingHours,
  availableSlots,
  availabilityLoading,
  selectedCalendarName,
  slotDurationMinutes,
  onSlotDurationChange,
  showAvailableSlots,
  searchTerm,
  onSearchTermChange,
  statusFilter,
  onStatusFilterChange,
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
  const isSelectedFavorite = Boolean(
    selectedCalendarId && favoriteCalendarId === selectedCalendarId,
  );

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
  const eventsByDay = useMemo(() => groupCalendarEventsByDateKey(calendarEvents), [calendarEvents]);
  const visibleHours = useMemo(
    () => computeVisibleHours(bookings, calendarEvents, workingHours),
    [bookings, calendarEvents, workingHours],
  );

  const minVisibleHour = visibleHours[0] ?? 8;
  const maxVisibleHour = visibleHours[visibleHours.length - 1] ?? 21;
  const timelineTotalHeightPx = visibleHours.length * HOUR_HEIGHT_PX;

  const availableByDayHour = useMemo(
    () => groupAvailableSlotsByDateAndHour(availableSlots, minVisibleHour, maxVisibleHour),
    [availableSlots, minVisibleHour, maxVisibleHour],
  );

  const positionedItemsByDay = useMemo(() => {
    const map = new Map<string, PositionedTimelineItem[]>();
    if (periodMode === 'month') return map;
    for (const day of visibleRange.days) {
      const key = toLocalDateKey(day);
      map.set(
        key,
        layoutDayTimelineItems({
          day,
          bookings,
          calendarEvents,
          minHour: minVisibleHour,
          maxHour: maxVisibleHour,
          hourHeightPx: HOUR_HEIGHT_PX,
        }),
      );
    }
    return map;
  }, [periodMode, visibleRange.days, bookings, calendarEvents, minVisibleHour, maxVisibleHour]);

  const timelineTrackStyle = useMemo(
    () => ({ '--bcal-track-height': `${timelineTotalHeightPx}px` }) as CSSProperties,
    [timelineTotalHeightPx],
  );

  const renderPositionedItem = (
    positioned: PositionedTimelineItem,
    variant: 'week' | 'day',
  ) => {
    const { item, topPx, heightPx, colIndex, colCount, durationMinutes, density } = positioned;
    const posStyle = {
      '--ev-top': `${topPx}px`,
      '--ev-height': `${heightPx}px`,
      '--ev-left': `calc(${(colIndex / colCount) * 100}% + 2px)`,
      '--ev-width': `calc(${(1 / colCount) * 100}% - 4px)`,
    } as CSSProperties;

    if (item.kind === 'booking') {
      const { booking } = item;
      const timeRange = formatBookingTimeRange(booking.starts_at, booking.ends_at);
      const startLabel = formatSlotTime(booking.starts_at);
      const clientName = booking.client?.full_name ?? 'Sin cliente';
      const itemsSummary = booking.items.map((i) => i.name_snapshot).join(', ');
      const tooltip = [
        `${timeRange} (${durationMinutes} min)`,
        clientName,
        itemsSummary || booking.booking_code,
        formatMoney(booking.total_price, booking.currency),
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <button
          key={item.key}
          type="button"
          style={posStyle}
          title={tooltip}
          className={[
            'bcal-event-card',
            'bcal-event-positioned',
            `is-density-${density}`,
            bookingStatusCssClass(booking.status),
            variant === 'day' ? 'is-day-variant' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={(e) => {
            e.stopPropagation();
            onSelectBooking(booking);
          }}
        >
          {density === 'micro' ? (
            <div className="bcal-event-micro-row">
              <span className="bcal-event-card-time">
                {variant === 'day' ? timeRange : startLabel}
              </span>
              <span className="bcal-event-card-client">{clientName}</span>
              {variant === 'day' && (
                <span className="bcal-event-card-dur">{durationMinutes}m</span>
              )}
            </div>
          ) : (
            <>
              <div className="bcal-event-card-top">
                <span className="bcal-event-card-time">
                  {variant === 'day' ? `${timeRange} (${durationMinutes} min)` : timeRange}
                </span>
                {variant === 'day' ? (
                  <StatusBadge
                    label={statusLabels[booking.status] ?? booking.status}
                    tone={statusTone(booking.status)}
                  />
                ) : (
                  <span className="bcal-event-card-dur">{durationMinutes}m</span>
                )}
              </div>
              <div className="bcal-event-card-client">{clientName}</div>
              {density === 'full' &&
                (variant === 'day' ? (
                  <div className="bcal-event-card-footer">
                    <span className="bcal-event-card-meta">
                      {booking.calendar_name ? `${booking.calendar_name} · ` : ''}
                      {itemsSummary || booking.booking_code}
                    </span>
                    <span className="bcal-event-card-price">
                      {formatMoney(booking.total_price, booking.currency)}
                    </span>
                  </div>
                ) : (
                  itemsSummary && <div className="bcal-event-card-meta">{itemsSummary}</div>
                ))}
            </>
          )}
        </button>
      );
    }

    const { event: ev } = item;
    const timeRange = formatBookingTimeRange(ev.time_range.starts_at, ev.time_range.ends_at);
    const startLabel = formatSlotTime(ev.time_range.starts_at);
    const tooltip = `${timeRange} (${durationMinutes} min) · ${ev.title}`;

    return (
      <button
        key={item.key}
        type="button"
        style={posStyle}
        title={tooltip}
        className={[
          'bcal-event-card',
          'bcal-event-positioned',
          `is-density-${density}`,
          'is-calendar-event',
          variant === 'day' ? 'is-day-variant' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={(e) => {
          e.stopPropagation();
          onSelectCalendarEvent(ev);
        }}
      >
        {density === 'micro' ? (
          <div className="bcal-event-micro-row">
            <CalendarOff size={10} className="bcal-event-pill-icon" />
            <span className="bcal-event-card-time">
              {variant === 'day' ? timeRange : startLabel}
            </span>
            <span className="bcal-event-card-client">{ev.title}</span>
          </div>
        ) : (
          <>
            <div className="bcal-event-card-top">
              <span className="bcal-event-card-time row-xs">
                <CalendarOff size={variant === 'day' ? 12 : 10} />
                {timeRange}
              </span>
              {variant === 'day' ? (
                <StatusBadge
                  label={ev.is_recurring ? 'Bloqueo recurrente' : 'Bloqueo / Evento'}
                  tone="gray"
                />
              ) : ev.is_recurring ? (
                <Repeat size={10} className="text-muted" aria-label="Recurrente" />
              ) : (
                <span className="bcal-event-card-dur">{durationMinutes}m</span>
              )}
            </div>
            <div className="bcal-event-card-client">{ev.title}</div>
          </>
        )}
      </button>
    );
  };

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
      {/* Unified Compact Command Bar (2 rows max) */}
      <div className="bcal-command-bar">
        {/* Row 1: Adaptive Calendar Selector + Date Nav + Scale */}
        <div className="bcal-command-row">
          <div className="bcal-command-left">
            {calendars.length === 1 && selectedCalendarName ? (
              <div className="bcal-cal-pill" title={selectedCalendarName}>
                <CalendarDays size={14} className="text-muted" aria-hidden="true" />
                <span className="bcal-cal-pill-name">{selectedCalendarName}</span>
                {onConfigureCalendar && (
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    icon={<SlidersHorizontal size={13} />}
                    onClick={onConfigureCalendar}
                    aria-label="Configurar calendario"
                    title="Configurar calendario"
                  />
                )}
              </div>
            ) : calendars.length > 1 ? (
              <div className="bcal-cal-select-group">
                <div className="bcal-cal-select-wrap">
                  <Select
                    size="sm"
                    aria-label="Calendario"
                    value={selectedCalendarId}
                    onChange={(e) => onSelectCalendar(e.target.value)}
                  >
                    {calendars.map((cal) => (
                      <option key={cal.id} value={cal.id}>
                        {cal.name}
                        {cal.id === favoriteCalendarId ? ' ★' : ''}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className={`bcal-fav-btn ${isSelectedFavorite ? 'is-favorite' : ''}`}
                  disabled={!selectedCalendarId}
                  icon={<Star size={14} fill={isSelectedFavorite ? 'currentColor' : 'none'} />}
                  onClick={onToggleFavoriteCalendar}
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
                {onConfigureCalendar && (
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    icon={<SlidersHorizontal size={14} />}
                    onClick={onConfigureCalendar}
                    aria-label="Configurar calendario"
                    title="Configurar calendario"
                  />
                )}
              </div>
            ) : null}

            <span className="bcal-command-divider" aria-hidden="true" />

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
          </div>

          <div className="bcal-command-right">
            <Tabs<CalendarPeriodMode>
              variant="segmented"
              size="sm"
              ariaLabel="Escala del calendario"
              value={periodMode}
              onChange={onPeriodModeChange}
              items={[
                { id: 'month', label: 'Mes' },
                { id: 'week', label: 'Semana' },
                { id: 'day', label: 'Día' },
              ]}
            />
          </div>
        </div>

        {/* Row 2: Search + Status Select + Availability Toggle */}
        <div className="bcal-command-row bcal-command-filters">
          <div className="bcal-command-left">
            <div className="bcal-inline-search">
              <span className="bcal-inline-search-icon" aria-hidden="true">
                <Search size={14} />
              </span>
              <input
                type="search"
                className="bcal-inline-search-input"
                value={searchTerm}
                onChange={(e) => onSearchTermChange(e.target.value)}
                placeholder="Código, cliente o evento..."
                aria-label="Buscar en agenda"
              />
            </div>

            <div className="bcal-status-select-wrap">
              <Select
                size="sm"
                aria-label="Filtrar por estado"
                value={statusFilter}
                onChange={(e) => onStatusFilterChange(e.target.value as BookingsStatusFilter)}
              >
                <option value="ALL">Todos los estados</option>
                {(
                  ['SCHEDULED', 'PENDING', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as BookingStatus[]
                ).map((st) => (
                  <option key={st} value={st}>
                    {statusLabels[st]}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {canShowAvailability && (
            <div className="bcal-avail-controls">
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
                Disponibles
              </Button>
              {showAvailableSlots && (
                <>
                  <div className="bcal-slot-select-wrap">
                    <Select
                      size="sm"
                      aria-label="Duración del bloque disponible"
                      value={String(slotDurationMinutes)}
                      onChange={(e) => onSlotDurationChange(Number(e.target.value))}
                    >
                      <option value="15">15 min</option>
                      <option value="30">30 min</option>
                      <option value="45">45 min</option>
                      <option value="60">60 min</option>
                    </Select>
                  </div>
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
            </div>
          )}
        </div>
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

            {/* Timeline body: gutter column + 7 proportional day columns */}
            <div className="bcal-gutter-col">
              {visibleHours.map((hour) => (
                <div
                  key={hour}
                  className={`bcal-time-gutter ${hour === nowHour ? 'is-current-hour' : ''}`}
                >
                  {formatHourLabel(hour)}
                </div>
              ))}
            </div>

            {visibleRange.days.map((day) => {
              const dayKey = toLocalDateKey(day);
              const isToday = dayKey === todayKey;
              const dayItems = positionedItemsByDay.get(dayKey) ?? [];

              return (
                <div key={dayKey} className="bcal-day-column" style={timelineTrackStyle}>
                  {visibleHours.map((hour) => {
                    const isCurrentSlot = isToday && hour === nowHour;
                    const slotKey = `${dayKey}_${hour}`;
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

                  <div className="bcal-events-layer">
                    {dayItems.map((positioned) => renderPositionedItem(positioned, 'week'))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Day View (proportional timeline) */
        (() => {
          const day = visibleRange.days[0];
          const dayKey = toLocalDateKey(day);
          const isToday = dayKey === todayKey;
          const dayItems = positionedItemsByDay.get(dayKey) ?? [];

          return (
            <div className="bcal-day-timeline">
              <div className="bcal-gutter-col">
                {visibleHours.map((hour) => {
                  const isCurrentSlot = isToday && hour === nowHour;
                  return (
                    <div
                      key={hour}
                      className={`bcal-day-hour ${isCurrentSlot ? 'is-current-hour' : ''}`}
                    >
                      {formatHourLabel(hour)}
                    </div>
                  );
                })}
              </div>

              <div className="bcal-day-column bcal-day-column-single" style={timelineTrackStyle}>
                {visibleHours.map((hour) => {
                  const isCurrentSlot = isToday && hour === nowHour;
                  const slotKey = `${dayKey}_${hour}`;
                  const isNonWorking = isHourOutsideWorkingHours(day, hour, workingHours);
                  const freeSlots =
                    showAvailableSlots && hasSingleCalendar
                      ? (availableByDayHour.get(slotKey) ?? [])
                      : [];

                  return (
                    <div
                      key={hour}
                      className={[
                        'bcal-day-slot',
                        isCurrentSlot ? 'is-current-slot' : '',
                        isNonWorking ? 'is-non-working' : '',
                        canInteractWithSlot ? 'is-interactive' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => handleEmptySlotClick(day, hour)}
                    >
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
                      ) : isNonWorking ? (
                        <span className="bcal-day-nonworking-label">
                          Fuera de horario de atención
                          {canInteractWithSlot ? ' (clic para agendar o crear evento)' : ''}
                        </span>
                      ) : canInteractWithSlot ? (
                        <span className="bcal-day-empty-hint">
                          <Plus size={13} /> Agendar o crear evento a las {formatHourLabel(hour)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}

                <div className="bcal-events-layer bcal-events-layer-day">
                  {dayItems.map((positioned) => renderPositionedItem(positioned, 'day'))}
                </div>
              </div>
            </div>
          );
        })()
      )}

      {/* Discrete Footer Legend below the calendar grid */}
      <div className="bcal-legend-footer" aria-label="Leyenda de estados del calendario">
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
      </div>
    </div>
  );
}
