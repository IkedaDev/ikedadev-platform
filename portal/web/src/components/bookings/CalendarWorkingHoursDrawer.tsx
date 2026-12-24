import { AlertTriangle, Copy, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  Calendar,
  TenantUser,
  WorkingDayKey,
  WorkingHoursInterval,
  WorkingHoursMap,
} from '../../types/api';
import { Button, Checkbox, Input, Select, useToast } from '../../ui';

const DAY_ROWS: Array<{ key: WorkingDayKey; label: string }> = [
  { key: 'mon', label: 'Lunes' },
  { key: 'tue', label: 'Martes' },
  { key: 'wed', label: 'Miércoles' },
  { key: 'thu', label: 'Jueves' },
  { key: 'fri', label: 'Viernes' },
  { key: 'sat', label: 'Sábado' },
  { key: 'sun', label: 'Domingo' },
];

const DEFAULT_INTERVAL: WorkingHoursInterval = { start: '09:00', end: '18:00' };

function normalizeWorkingHours(raw: Calendar['working_hours']): Record<WorkingDayKey, WorkingHoursInterval[]> {
  const result: Record<WorkingDayKey, WorkingHoursInterval[]> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };

  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) {
    // Default friendly template when calendar has no working_hours configured yet
    result.mon = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '19:00' }];
    result.tue = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '19:00' }];
    result.wed = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '19:00' }];
    result.thu = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '19:00' }];
    result.fri = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '19:00' }];
    result.sat = [{ start: '10:00', end: '14:00' }];
    result.sun = [];
    return result;
  }

  for (const { key } of DAY_ROWS) {
    const val = (raw as Record<string, unknown>)[key];
    if (Array.isArray(val)) {
      result[key] = val
        .filter(
          (item): item is WorkingHoursInterval =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as WorkingHoursInterval).start === 'string' &&
            typeof (item as WorkingHoursInterval).end === 'string',
        )
        .map((item) => ({ start: item.start, end: item.end }));
    }
  }

  return result;
}

function validateSchedule(
  schedule: Record<WorkingDayKey, WorkingHoursInterval[]>,
): string | null {
  for (const { key, label } of DAY_ROWS) {
    const intervals = schedule[key];
    for (const iv of intervals) {
      if (!iv.start || !iv.end) {
        return `${label}: completa hora de inicio y término en todos los tramos.`;
      }
      if (iv.start >= iv.end) {
        return `${label}: la hora de inicio (${iv.start}) debe ser anterior al término (${iv.end}).`;
      }
    }
    const sorted = [...intervals].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i - 1].end > sorted[i].start) {
        return `${label}: hay tramos solapados (${sorted[i - 1].start}–${sorted[i - 1].end} y ${sorted[i].start}–${sorted[i].end}).`;
      }
    }
  }
  return null;
}

export interface CalendarWorkingHoursDrawerProps {
  calendar: Calendar;
  tenantUsers: TenantUser[];
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (updated: Calendar) => void;
  onCancel: () => void;
}

export function CalendarWorkingHoursDrawer({
  calendar,
  tenantUsers,
  onDirtyChange,
  onSaved,
  onCancel,
}: CalendarWorkingHoursDrawerProps) {
  const { toast } = useToast();
  const [name, setName] = useState(calendar.name);
  const [timezone, setTimezone] = useState(calendar.timezone || 'America/Santiago');
  const [preventOverlaps, setPreventOverlaps] = useState(!calendar.allow_overlaps);
  const [isPublic, setIsPublic] = useState(Boolean(calendar.is_public));
  const [ownerUserId, setOwnerUserId] = useState<string>(calendar.owner_user_id ?? '');
  const [isWebDefault, setIsWebDefault] = useState(Boolean(calendar.is_web_default));
  const [publicLabel, setPublicLabel] = useState(calendar.public_label ?? '');
  const [contactPhone, setContactPhone] = useState(calendar.contact_phone ?? '');
  const [displayOrder, setDisplayOrder] = useState(String(calendar.display_order ?? 0));
  const [schedule, setSchedule] = useState<Record<WorkingDayKey, WorkingHoursInterval[]>>(() =>
    normalizeWorkingHours(calendar.working_hours),
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const activeUsers = tenantUsers.filter((u) => u.is_active);

  const toggleDayOpen = (dayKey: WorkingDayKey, open: boolean) => {
    setSchedule((prev) => ({
      ...prev,
      [dayKey]: open ? [{ ...DEFAULT_INTERVAL }] : [],
    }));
    onDirtyChange(true);
  };

  const addInterval = (dayKey: WorkingDayKey) => {
    setSchedule((prev) => {
      const existing = prev[dayKey];
      const lastEnd = existing[existing.length - 1]?.end;
      const nextInterval: WorkingHoursInterval =
        lastEnd && lastEnd < '18:00'
          ? { start: lastEnd === '13:00' ? '14:00' : lastEnd, end: '19:00' }
          : { start: '14:00', end: '19:00' };
      return {
        ...prev,
        [dayKey]: [...existing, nextInterval],
      };
    });
    onDirtyChange(true);
  };

  const updateInterval = (
    dayKey: WorkingDayKey,
    index: number,
    field: 'start' | 'end',
    value: string,
  ) => {
    setSchedule((prev) => ({
      ...prev,
      [dayKey]: prev[dayKey].map((iv, idx) => (idx === index ? { ...iv, [field]: value } : iv)),
    }));
    onDirtyChange(true);
  };

  const removeInterval = (dayKey: WorkingDayKey, index: number) => {
    setSchedule((prev) => ({
      ...prev,
      [dayKey]: prev[dayKey].filter((_, idx) => idx !== index),
    }));
    onDirtyChange(true);
  };

  const copyMondayToWeekdays = () => {
    setSchedule((prev) => {
      const monCopy = prev.mon.map((iv) => ({ ...iv }));
      return {
        ...prev,
        tue: monCopy.map((iv) => ({ ...iv })),
        wed: monCopy.map((iv) => ({ ...iv })),
        thu: monCopy.map((iv) => ({ ...iv })),
        fri: monCopy.map((iv) => ({ ...iv })),
      };
    });
    onDirtyChange(true);
  };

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

    const validationError = validateSchedule(schedule);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    const workingHoursPayload: WorkingHoursMap = {};
    for (const { key } of DAY_ROWS) {
      workingHoursPayload[key] = [...schedule[key]].sort((a, b) => a.start.localeCompare(b.start));
    }

    setSaving(true);
    try {
      const updated = await bffClient.updateCalendar(calendar.id, {
        name: name.trim(),
        timezone: timezone.trim() || 'America/Santiago',
        allow_overlaps: !preventOverlaps,
        is_public: isPublic,
        owner_user_id: ownerUserId ? ownerUserId : null,
        is_web_default: isWebDefault,
        public_label: publicLabel.trim() ? publicLabel.trim() : null,
        contact_phone: contactPhone.trim() ? contactPhone.trim() : null,
        display_order: parsedOrder,
        working_hours: workingHoursPayload,
      });
      toast.success(`Configuración de "${updated.name}" actualizada.`);
      onDirtyChange(false);
      onSaved(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No pudimos guardar la configuración.';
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

      <div className="form-grid-2">
        <Input
          label="Nombre del calendario"
          required
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            onDirtyChange(true);
          }}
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
      </div>

      <div className="form-grid-2">
        <Select
          label="Colaborador asignado"
          value={ownerUserId}
          onChange={(e) => {
            setOwnerUserId(e.target.value);
            onDirtyChange(true);
          }}
          hint="Asigna este calendario a un integrante de tu equipo o déjalo como general."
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
      </div>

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
          hint="Opcional. Se usa si el negocio tiene activo WhatsApp por calendario."
        />

        <Input
          label="Orden en la web"
          type="number"
          value={displayOrder}
          onChange={(e) => {
            setDisplayOrder(e.target.value);
            onDirtyChange(true);
          }}
          hint="Menor número aparece primero en el selector público."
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
          Solo 1 calendario por colaborador se muestra en tu sitio web. Al activarlo, cualquier otro
          calendario web por defecto de la misma persona se desmarcará automáticamente.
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
        <span className="text-xs text-muted">
          Permite consultar bloques ocupados y horarios libres desde tu sitio web sin exponer
          nombres, datos de clientes ni títulos de eventos.
        </span>
      </div>

      {isWebDefault && !isPublic && (
        <div className="alert-banner alert-banner-warning" role="status">
          <AlertTriangle size={16} />
          <div className="alert-banner-body">
            Este calendario está marcado como predeterminado en la web, pero está privado. Activa
            «Calendario público» para que sea visible en tu sitio web.
          </div>
        </div>
      )}

      <div className="stack-sm">
        <div className="row-between row-wrap">
          <div className="stack-xs">
            <span className="field-label">Horario de atención semanal</span>
            <span className="text-xs text-muted">
              Agrega más de un tramo por día para dejar fuera la hora de colación o descansos.
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            icon={<Copy size={13} />}
            onClick={copyMondayToWeekdays}
          >
            Copiar Lunes a Lun–Vie
          </Button>
        </div>

        <div className="wh-list">
          {DAY_ROWS.map(({ key, label }) => {
            const intervals = schedule[key];
            const isOpen = intervals.length > 0;
            return (
              <div key={key} className={`wh-day-row ${isOpen ? '' : 'is-closed'}`}>
                <div className="wh-day-header">
                  <Checkbox
                    wrapperClassName="wh-day-toggle"
                    checked={isOpen}
                    onChange={(e) => toggleDayOpen(key, e.target.checked)}
                  >
                    <strong>{label}</strong>
                  </Checkbox>
                  {isOpen ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      icon={<Plus size={13} />}
                      onClick={() => addInterval(key)}
                    >
                      Agregar tramo
                    </Button>
                  ) : (
                    <span className="text-xs text-muted">Cerrado</span>
                  )}
                </div>

                {isOpen && (
                  <div className="wh-intervals">
                    {intervals.map((iv, idx) => (
                      <div key={`${key}_${idx}`} className="wh-interval-row">
                        <input
                          type="time"
                          className="input wh-time-input"
                          value={iv.start}
                          onChange={(e) => updateInterval(key, idx, 'start', e.target.value)}
                          aria-label={`${label} inicio tramo ${idx + 1}`}
                        />
                        <span className="text-xs text-muted">a</span>
                        <input
                          type="time"
                          className="input wh-time-input"
                          value={iv.end}
                          onChange={(e) => updateInterval(key, idx, 'end', e.target.value)}
                          aria-label={`${label} término tramo ${idx + 1}`}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          icon={<Trash2 size={13} />}
                          onClick={() => removeInterval(key, idx)}
                          aria-label={`Quitar tramo ${idx + 1} de ${label}`}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Guardar cambios
        </Button>
      </div>
    </form>
  );
}
