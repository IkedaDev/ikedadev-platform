import { Clock, Plus, Trash2 } from 'lucide-react';
import type { OfferSchedule, ScheduleWindow } from '../../types/api';
import { Button, Checkbox, Input, Select } from '../../ui';
import {
  ISO_WEEKDAYS,
  OFFER_TIMEZONE_OPTIONS,
  validateScheduleWindows,
} from './offerFormatters';

export interface OfferScheduleEditorProps {
  value: OfferSchedule | undefined;
  defaultTimezone: string;
  hasBookingsOrEvents: boolean;
  disabled?: boolean;
  onChange: (next: OfferSchedule | undefined) => void;
}

export function OfferScheduleEditor({
  value,
  defaultTimezone,
  hasBookingsOrEvents,
  disabled = false,
  onChange,
}: OfferScheduleEditorProps) {
  const enabled = Boolean(value);
  const validationError = value ? validateScheduleWindows(value.windows) : null;

  const timezoneOptions = OFFER_TIMEZONE_OPTIONS.some((tz) => tz.value === defaultTimezone)
    ? OFFER_TIMEZONE_OPTIONS
    : [{ value: defaultTimezone, label: defaultTimezone }, ...OFFER_TIMEZONE_OPTIONS];

  const handleToggle = () => {
    if (disabled) return;
    if (enabled) {
      onChange(undefined);
    } else {
      onChange({
        timezone: defaultTimezone || 'America/Santiago',
        windows: [{ days: [2, 3, 4], start: '10:00', end: '14:00' }],
      });
    }
  };

  const updateWindow = (idx: number, patch: Partial<ScheduleWindow>) => {
    if (!value) return;
    const nextWindows = value.windows.map((w, i) => (i === idx ? { ...w, ...patch } : w));
    onChange({ ...value, windows: nextWindows });
  };

  const toggleDay = (idx: number, day: number) => {
    if (!value || disabled) return;
    const win = value.windows[idx];
    const exists = win.days.includes(day);
    const nextDays = exists
      ? win.days.filter((d) => d !== day)
      : [...win.days, day].sort((a, b) => a - b);
    updateWindow(idx, { days: nextDays });
  };

  const addWindow = () => {
    if (!value || value.windows.length >= 28) return;
    onChange({
      ...value,
      windows: [...value.windows, { days: [1, 2, 3, 4, 5], start: '15:00', end: '18:00' }],
    });
  };

  const removeWindow = (idx: number) => {
    if (!value) return;
    const next = value.windows.filter((_, i) => i !== idx);
    onChange(next.length > 0 ? { ...value, windows: next } : undefined);
  };

  return (
    <div className="offer-section-card stack-sm">
      <div className="row-between row-wrap">
        <div className="row-sm">
          <Clock size={16} className="text-muted" />
          <div className="stack-xs">
            <span className="font-semibold text-sm">Happy Hour / Horarios específicos</span>
            <span className="text-xs text-muted">
              {hasBookingsOrEvents
                ? 'Restringe la oferta a días y franjas horarias concretas (aplicable a la hora de compra o cita agendada).'
                : 'Restringe la oferta a días y franjas horarias concretas de compra o atención.'}
            </span>
          </div>
        </div>
        <Checkbox
          checked={enabled}
          onChange={handleToggle}
          disabled={disabled}
          aria-label="Activar restricción de horario Happy Hour"
        />
      </div>

      {value && (
        <div className="stack-sm">
          <Select
            label="Zona horaria (IANA)"
            value={value.timezone}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, timezone: e.target.value })}
          >
            {timezoneOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          <div className="stack-sm">
            {value.windows.map((win, idx) => (
              <div key={idx} className="offer-window-row stack-xs">
                <div className="row-between row-wrap">
                  <span className="text-xs font-semibold text-muted">Tramo #{idx + 1}</span>
                  {!disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={14} />}
                      onClick={() => removeWindow(idx)}
                      aria-label={`Eliminar tramo ${idx + 1}`}
                    />
                  )}
                </div>

                <div className="offer-day-chips" role="group" aria-label={`Días tramo ${idx + 1}`}>
                  {ISO_WEEKDAYS.map((day) => {
                    const active = win.days.includes(day.value);
                    return (
                      <button
                        key={day.value}
                        type="button"
                        disabled={disabled}
                        className={`offer-day-chip ${active ? 'is-selected' : ''}`}
                        onClick={() => toggleDay(idx, day.value)}
                        aria-pressed={active}
                        title={day.label}
                      >
                        {day.short}
                      </button>
                    );
                  })}
                </div>

                <div className="form-grid-2">
                  <Input
                    label="Desde (HH:MM)"
                    value={win.start}
                    disabled={disabled}
                    placeholder="10:00"
                    onChange={(e) => updateWindow(idx, { start: e.target.value })}
                  />
                  <Input
                    label="Hasta (HH:MM, hasta 24:00)"
                    value={win.end}
                    disabled={disabled}
                    placeholder="14:00"
                    onChange={(e) => updateWindow(idx, { end: e.target.value })}
                  />
                </div>
              </div>
            ))}
          </div>

          {validationError && (
            <div className="offer-inline-alert is-danger" role="alert">
              {validationError}
            </div>
          )}

          {!disabled && value.windows.length < 28 && (
            <div className="row-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={addWindow}
              >
                Agregar franja horaria
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
