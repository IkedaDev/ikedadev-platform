import { AlertTriangle, Repeat, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Calendar, CalendarEventInstance } from '../../types/api';
import { Button, Input, Select, Skeleton, Textarea, useModal, useToast } from '../../ui';
import { buildLocalDateTimeInput, toLocalDateTimeInput } from './bookingCalendarUtils';

type RecurrencePreset = 'NONE' | 'DAILY' | 'WEEKDAYS' | 'WEEKLY';

const TITLE_PRESETS = ['Colación', 'Reunión de equipo', 'Bloqueo personal', 'Mantención'];

function presetToRrule(preset: RecurrencePreset): string | null {
  switch (preset) {
    case 'NONE':
      return null;
    case 'DAILY':
      return 'FREQ=DAILY';
    case 'WEEKDAYS':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'WEEKLY':
      return 'FREQ=WEEKLY';
  }
}

function rruleToPreset(rrule: string | null | undefined): RecurrencePreset {
  if (!rrule) return 'NONE';
  const upper = rrule.toUpperCase();
  if (upper.includes('BYDAY=MO,TU,WE,TH,FR')) return 'WEEKDAYS';
  if (upper.includes('FREQ=DAILY')) return 'DAILY';
  if (upper.includes('FREQ=WEEKLY')) return 'WEEKLY';
  return 'NONE';
}

function addMinutesToLocalInput(localVal: string, minutes: number): string {
  const d = new Date(localVal);
  if (Number.isNaN(d.getTime())) return localVal;
  const end = new Date(d.getTime() + minutes * 60 * 1000);
  return buildLocalDateTimeInput(end, end.getHours(), end.getMinutes());
}

export interface CalendarEventDrawerProps {
  calendar: Calendar;
  existingInstance?: CalendarEventInstance | null;
  defaultStartsAtLocal?: string;
  canWriteEvents: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

export function CalendarEventDrawer({
  calendar,
  existingInstance = null,
  defaultStartsAtLocal,
  canWriteEvents,
  onDirtyChange,
  onSaved,
  onCancel,
}: CalendarEventDrawerProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const initialStart =
    existingInstance
      ? toLocalDateTimeInput(existingInstance.time_range.starts_at)
      : defaultStartsAtLocal ||
        (() => {
          const d = new Date();
          d.setHours(13, 0, 0, 0);
          return buildLocalDateTimeInput(d, 13, 0);
        })();

  const initialEnd = existingInstance
    ? toLocalDateTimeInput(existingInstance.time_range.ends_at)
    : addMinutesToLocalInput(initialStart, 60);

  const [loadingDetail, setLoadingDetail] = useState(Boolean(existingInstance));
  const [title, setTitle] = useState(existingInstance?.title ?? '');
  const [description, setDescription] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState(initialStart);
  const [endsAtLocal, setEndsAtLocal] = useState(initialEnd);
  const [recurrence, setRecurrence] = useState<RecurrencePreset>('NONE');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!existingInstance) return;
    let active = true;
    setLoadingDetail(true);
    bffClient
      .getCalendarEvent(existingInstance.event_id)
      .then((rec) => {
        if (!active) return;
        setTitle(rec.title);
        setDescription(rec.description ?? '');
        setStartsAtLocal(toLocalDateTimeInput(rec.time_range.starts_at));
        setEndsAtLocal(toLocalDateTimeInput(rec.time_range.ends_at));
        setRecurrence(rruleToPreset(rec.rrule));
      })
      .catch(() => {
        // Keep instance fallback values if detail fails
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [existingInstance]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWriteEvents) return;
    setFormError(null);

    if (!title.trim() || !startsAtLocal || !endsAtLocal) {
      setFormError('Completa el título y el horario de inicio y término.');
      return;
    }

    const startDate = new Date(startsAtLocal);
    const endDate = new Date(endsAtLocal);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      setFormError('Fecha u hora inválida.');
      return;
    }
    if (startDate.getTime() >= endDate.getTime()) {
      setFormError('La hora de término debe ser posterior a la hora de inicio.');
      return;
    }

    setSaving(true);
    try {
      if (existingInstance) {
        await bffClient.updateCalendarEvent(existingInstance.event_id, {
          title: title.trim(),
          description: description.trim() || null,
          starts_at: startDate.toISOString(),
          ends_at: endDate.toISOString(),
          rrule: presetToRrule(recurrence),
        });
        toast.success(`Evento "${title.trim()}" actualizado.`);
      } else {
        await bffClient.createCalendarEvent({
          calendar_id: calendar.id,
          title: title.trim(),
          description: description.trim() || null,
          starts_at: startDate.toISOString(),
          ends_at: endDate.toISOString(),
          timezone: calendar.timezone || 'America/Santiago',
          rrule: presetToRrule(recurrence),
        });
        toast.success(`Horario bloqueado: "${title.trim()}".`);
      }
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      if (err instanceof BffApiError && err.status === 409) {
        setFormError('Ya existe otro evento o reserva ocupando ese horario en este calendario.');
      } else {
        const msg = err instanceof Error ? err.message : 'No pudimos guardar el evento.';
        setFormError(msg);
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(msg);
        }
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!existingInstance || !canWriteEvents || deleting) return;
    const ok = await confirm({
      title: `Eliminar evento "${title || existingInstance.title}"`,
      message: existingInstance.is_recurring
        ? 'Este es un evento recurrente. Al eliminarlo se liberará toda la serie en este calendario.'
        : '¿Seguro que deseas eliminar este bloqueo y liberar el horario?',
      variant: 'danger',
      confirmLabel: 'Eliminar evento',
    });
    if (!ok) return;

    setDeleting(true);
    try {
      await bffClient.deleteCalendarEvent(existingInstance.event_id);
      toast.success('Evento eliminado y horario liberado.');
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No pudimos eliminar el evento.');
      }
    } finally {
      setDeleting(false);
    }
  };

  if (loadingDetail) {
    return (
      <div className="stack-md">
        <Skeleton variant="line" />
        <Skeleton variant="line" />
        <Skeleton variant="line-sm" />
      </div>
    );
  }

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <AlertTriangle size={16} />
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <div className="stack-xs">
        <Input
          label="Título del evento o bloqueo"
          required
          disabled={!canWriteEvents}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            onDirtyChange(true);
          }}
          placeholder="Ej: Colación, Reunión, Trámite médico..."
        />
        {!existingInstance && canWriteEvents && (
          <div className="filter-pills">
            {TITLE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`pill-btn ${title === preset ? 'active' : ''}`}
                onClick={() => {
                  setTitle(preset);
                  onDirtyChange(true);
                }}
              >
                {preset}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="form-grid-2">
        <Input
          label="Inicio"
          type="datetime-local"
          required
          disabled={!canWriteEvents}
          value={startsAtLocal}
          onChange={(e) => {
            const next = e.target.value;
            setStartsAtLocal(next);
            if (!existingInstance && next) {
              setEndsAtLocal(addMinutesToLocalInput(next, 60));
            }
            onDirtyChange(true);
          }}
        />
        <Input
          label="Término"
          type="datetime-local"
          required
          disabled={!canWriteEvents}
          value={endsAtLocal}
          onChange={(e) => {
            setEndsAtLocal(e.target.value);
            onDirtyChange(true);
          }}
        />
      </div>

      <Select
        label="Repetición"
        icon={<Repeat size={14} />}
        disabled={!canWriteEvents}
        value={recurrence}
        onChange={(e) => {
          setRecurrence(e.target.value as RecurrencePreset);
          onDirtyChange(true);
        }}
      >
        <option value="NONE">No se repite (solo esta vez)</option>
        <option value="WEEKDAYS">Lunes a Viernes (ej. colación diaria)</option>
        <option value="DAILY">Todos los días</option>
        <option value="WEEKLY">Todas las semanas</option>
      </Select>

      <Textarea
        label="Descripción o notas"
        disabled={!canWriteEvents}
        value={description}
        onChange={(e) => {
          setDescription(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Detalle opcional interno para el equipo..."
      />

      <div className="row-between row-wrap">
        {existingInstance && canWriteEvents ? (
          <Button
            variant="danger"
            type="button"
            icon={<Trash2 size={14} />}
            isLoading={deleting}
            disabled={saving || deleting}
            onClick={() => {
              void handleDelete();
            }}
          >
            Eliminar
          </Button>
        ) : (
          <span />
        )}

        <div className="row-sm">
          <Button variant="secondary" type="button" onClick={onCancel} disabled={saving || deleting}>
            {canWriteEvents ? 'Cancelar' : 'Cerrar'}
          </Button>
          {canWriteEvents && (
            <Button variant="primary" type="submit" isLoading={saving} disabled={deleting}>
              {existingInstance ? 'Guardar cambios' : 'Bloquear horario'}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
