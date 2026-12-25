import { useState } from 'react';
import type { Calendar, CatalogItem, Client } from '../../types/api';
import { Tabs } from '../../ui';
import { BookingDrawerForm } from './BookingDrawerForm';
import { CalendarEventDrawer } from './CalendarEventDrawer';

export interface CalendarSlotDrawerProps {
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

export function CalendarSlotDrawer({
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
