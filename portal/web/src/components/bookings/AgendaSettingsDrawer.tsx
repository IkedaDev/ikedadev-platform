import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CalendarPlus,
  MessageCircle,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  Calendar,
  CalendarSettings,
  CalendarWhatsappMode,
  TenantUser,
} from '../../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  StatusBadge,
  useToast,
} from '../../ui';
import { CalendarWorkingHoursDrawer } from './CalendarWorkingHoursDrawer';

export interface AgendaSettingsDrawerProps {
  calendars: Calendar[];
  selectedCalendarId: string;
  defaultTimezone: string;
  tenantUsers: TenantUser[];
  calendarSettings: CalendarSettings;
  canCreateCalendar: boolean;
  initialCreating?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onCalendarCreated: (created: Calendar) => void;
  onCalendarUpdated: (updated: Calendar) => void;
  onWhatsappSettingsUpdated: (saved: CalendarSettings) => void;
  onClose: (force?: boolean) => void;
}

function CreateCalendarSubForm({
  defaultTimezone,
  tenantUsers,
  onDirtyChange,
  onSaved,
  onCancel,
}: {
  defaultTimezone: string;
  tenantUsers: TenantUser[];
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (created: Calendar) => void;
  onCancel: () => void;
}) {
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

      <div className="form-grid-2">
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
      </div>

      <div className="form-grid-2">
        <Select
          label="Colaborador asignado"
          value={ownerUserId}
          onChange={(e) => {
            setOwnerUserId(e.target.value);
            onDirtyChange(true);
          }}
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
        />
        <Input
          label="Orden en la web"
          type="number"
          value={displayOrder}
          onChange={(e) => {
            setDisplayOrder(e.target.value);
            onDirtyChange(true);
          }}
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

      <Checkbox
        checked={isPublic}
        onChange={(e) => {
          setIsPublic(e.target.checked);
          onDirtyChange(true);
        }}
        label="Calendario público (solo disponibilidad)"
      />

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

export function AgendaSettingsDrawer({
  calendars: initialCalendars,
  selectedCalendarId,
  defaultTimezone,
  tenantUsers,
  calendarSettings: initialSettings,
  canCreateCalendar,
  initialCreating = false,
  onDirtyChange,
  onCalendarCreated,
  onCalendarUpdated,
  onWhatsappSettingsUpdated,
  onClose,
}: AgendaSettingsDrawerProps) {
  const { toast } = useToast();
  const [calendars, setCalendars] = useState<Calendar[]>(initialCalendars);
  const [editingCalendarId, setEditingCalendarId] = useState<string>(
    selectedCalendarId || initialCalendars[0]?.id || '',
  );
  const [creating, setCreating] = useState<boolean>(
    initialCreating || initialCalendars.length === 0,
  );
  const [whatsappMode, setWhatsappMode] = useState<CalendarWhatsappMode>(
    initialSettings.whatsapp_mode,
  );
  const [savingWhatsapp, setSavingWhatsapp] = useState(false);

  const editingCalendar = calendars.find((c) => c.id === editingCalendarId) ?? calendars[0] ?? null;

  const handleWhatsappModeChange = async (nextMode: CalendarWhatsappMode) => {
    if (savingWhatsapp || nextMode === whatsappMode) return;
    const previous = whatsappMode;
    setWhatsappMode(nextMode);
    setSavingWhatsapp(true);
    try {
      const saved = await bffClient.updateCalendarSettings({ whatsapp_mode: nextMode });
      setWhatsappMode(saved.whatsapp_mode);
      onWhatsappSettingsUpdated(saved);
      toast.success(
        saved.whatsapp_mode === 'PER_CALENDAR'
          ? 'Reservas web configuradas con WhatsApp individual por calendario.'
          : 'Reservas web configuradas con el WhatsApp general del negocio.',
      );
    } catch (err) {
      setWhatsappMode(previous);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No pudimos actualizar la configuración de WhatsApp.',
        );
      }
    } finally {
      setSavingWhatsapp(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="stack-xs">
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<ArrowLeft size={15} />}
              onClick={() => onClose(false)}
            >
              Volver a Agenda y Reservas
            </Button>
          </div>
          <h1 className="page-title">Configuración de agenda</h1>
          <p className="page-subtitle">
            Administra calendarios, horarios de atención, visibilidad web y destino de WhatsApp.
          </p>
        </div>

        {canCreateCalendar && !creating && (
          <div className="page-actions">
            <Button
              type="button"
              variant="primary"
              icon={<CalendarPlus size={15} />}
              onClick={() => {
                setCreating(true);
                onDirtyChange(false);
              }}
            >
              Nuevo calendario
            </Button>
          </div>
        )}
      </div>

      <div className="agenda-settings-grid">
        {/* Left Column: Calendars List + WhatsApp Web Strategy */}
        <div className="stack-lg">
          <div className="card stack-md">
            <div className="card-header">
              <div className="row-xs">
                <CalendarDays size={16} />
                <h2 className="card-title">Calendarios</h2>
              </div>
              <StatusBadge label={String(calendars.length)} tone="gray" />
            </div>

            {calendars.length === 0 ? (
              <p className="text-sm text-muted">
                Aún no tienes calendarios creados. Crea el primero desde el formulario.
              </p>
            ) : (
              <div className="agenda-cal-list">
                {calendars.map((cal) => {
                  const isSelected = !creating && cal.id === editingCalendar?.id;
                  return (
                    <button
                      key={cal.id}
                      type="button"
                      className={`agenda-cal-card ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setCreating(false);
                        setEditingCalendarId(cal.id);
                        onDirtyChange(false);
                      }}
                    >
                      <div className="agenda-cal-meta">
                        <strong className="text-sm truncate">{cal.name}</strong>
                        <div className="row-xs row-wrap">
                          <StatusBadge
                            label={cal.is_public ? 'Público' : 'Privado'}
                            tone={cal.is_public ? 'emerald' : 'gray'}
                          />
                          {cal.is_web_default && (
                            <StatusBadge label="Web por defecto" tone="blue" />
                          )}
                          <StatusBadge
                            label={
                              cal.allow_overlaps
                                ? 'Permite simultáneas'
                                : 'Sin simultáneas'
                            }
                            tone={cal.allow_overlaps ? 'amber' : 'gray'}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="card stack-md">
            <div className="card-header">
              <div className="row-xs">
                <MessageCircle size={16} />
                <h2 className="card-title">WhatsApp web</h2>
              </div>
              <StatusBadge
                label={whatsappMode === 'PER_CALENDAR' ? 'Por calendario' : 'General'}
                tone={whatsappMode === 'PER_CALENDAR' ? 'blue' : 'emerald'}
              />
            </div>

            <Select
              label="Estrategia de destino"
              value={whatsappMode}
              disabled={savingWhatsapp}
              onChange={(e) => {
                void handleWhatsappModeChange(e.target.value as CalendarWhatsappMode);
              }}
            >
              <option value="GENERAL">WhatsApp general del negocio</option>
              <option value="PER_CALENDAR">WhatsApp individual por calendario</option>
            </Select>

            <p className="text-xs text-muted">
              {whatsappMode === 'PER_CALENDAR'
                ? 'Cada calendario público usa su propio número. Si no tiene uno configurado, usa automáticamente el WhatsApp general del negocio.'
                : 'Todas las reservas iniciadas desde tu sitio web se envían al WhatsApp general del negocio.'}
            </p>
          </div>
        </div>

        {/* Right Column: Active Calendar Editor or New Calendar Form */}
        <div className="card stack-md">
          {creating ? (
            <>
              <div className="card-header">
                <div>
                  <h2 className="card-title">Nuevo calendario</h2>
                  <p className="card-subtitle">
                    Agrega una sala, box o profesional con agenda propia.
                  </p>
                </div>
                {calendars.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setCreating(false);
                      onDirtyChange(false);
                    }}
                  >
                    Cancelar
                  </Button>
                )}
              </div>
              <CreateCalendarSubForm
                defaultTimezone={defaultTimezone}
                tenantUsers={tenantUsers}
                onDirtyChange={onDirtyChange}
                onCancel={() => {
                  if (calendars.length > 0) {
                    setCreating(false);
                    onDirtyChange(false);
                  } else {
                    onClose(true);
                  }
                }}
                onSaved={(created) => {
                  setCalendars((prev) => [...prev, created]);
                  setEditingCalendarId(created.id);
                  setCreating(false);
                  onCalendarCreated(created);
                }}
              />
            </>
          ) : editingCalendar ? (
            <>
              <div className="card-header">
                <div>
                  <h2 className="card-title">{editingCalendar.name}</h2>
                  <p className="card-subtitle">
                    Datos generales, visibilidad en tu sitio web y horario de atención semanal.
                  </p>
                </div>
              </div>
              <CalendarWorkingHoursDrawer
                key={editingCalendar.id}
                calendar={editingCalendar}
                tenantUsers={tenantUsers}
                onDirtyChange={onDirtyChange}
                onCancel={() => onClose(false)}
                onSaved={(updated) => {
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
                  onCalendarUpdated(updated);
                }}
              />
            </>
          ) : (
            <EmptyState
              title="Selecciona un calendario"
              description="Elige un calendario de la lista o crea uno nuevo para editar su configuración."
              icon={<CalendarDays size={24} />}
            />
          )}
        </div>
      </div>
    </div>
  );
}
