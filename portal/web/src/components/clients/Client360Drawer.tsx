import {
  Activity,
  CalendarDays,
  CalendarPlus,
  Copy,
  KeyRound,
  MessageCircle,
  Pencil,
  UserPlus,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { bffClient } from '../../api/bffClient';
import type { EffectiveFeatures, Permission } from '../../auth/permissions';
import type {
  Client,
  ClientBookingCompactItem,
  ClientBookingsHistory,
  ClientCustomField,
  CustomerAccountView,
  CustomerAuthConfig,
  TagTone,
  TelemetryEvent,
} from '../../types/api';
import {
  Button,
  EmptyState,
  Skeleton,
  StatusBadge,
  formatDateTime,
  formatMoney,
  useDrawer,
  useToast,
} from '../../ui';
import { CreateCustomerAccountDrawer } from '../customer-auth/CreateCustomerAccountDrawer';
import { resolveCustomerAuthUiCapabilities } from '../customer-auth/customerAuthVisibility';
import {
  BOOKING_STATUS_LABEL,
  bookingStatusTone,
  formatCustomFieldDisplayValue,
  humanEventLabel,
  isPresentMetadataValue,
  resolveTagTone,
  toWhatsAppUrl,
} from './clientHelpers';

export interface Client360DrawerProps {
  client: Client;
  customFields: ClientCustomField[];
  tagToneMap: Map<string, TagTone>;
  showActivity: boolean;
  showBookings: boolean;
  canScheduleBooking: boolean;
  effectiveFeatures: Pick<EffectiveFeatures, 'customer_auth' | 'notifications' | 'crm'>;
  can: (permission: Permission) => boolean;
  onEdit?: () => void;
  onScheduleBooking?: (client: Client) => void;
}

export function Client360Drawer({
  client,
  customFields,
  tagToneMap,
  showActivity,
  showBookings,
  canScheduleBooking,
  effectiveFeatures,
  can,
  onEdit,
  onScheduleBooking,
}: Client360DrawerProps) {
  const { openDrawer, closeDrawer } = useDrawer();
  const { toast } = useToast();
  const [timeline, setTimeline] = useState<TelemetryEvent[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(showActivity);
  const [bookingsHistory, setBookingsHistory] = useState<ClientBookingsHistory | null>(null);
  const [loadingBookings, setLoadingBookings] = useState(showBookings);

  const customerAuthCaps = useMemo(
    () =>
      resolveCustomerAuthUiCapabilities({
        effectiveFeatures,
        can,
      }),
    [effectiveFeatures, can],
  );
  const [linkedAccount, setLinkedAccount] = useState<CustomerAccountView | null>(null);
  const [customerAuthCfg, setCustomerAuthCfg] = useState<CustomerAuthConfig | null>(null);
  const [loadingCustomerAuth, setLoadingCustomerAuth] = useState(
    customerAuthCaps.canQueryCustomerAuth,
  );

  // Strictly gated to effectiveFeatures.customer_auth && can('customer_auth:read'):
  // zero network requests to /api/customer-auth/* when B2C module is disabled.
  useEffect(() => {
    if (!customerAuthCaps.canQueryCustomerAuth) {
      setLinkedAccount(null);
      setCustomerAuthCfg(null);
      setLoadingCustomerAuth(false);
      return;
    }

    const controller = new AbortController();
    setLoadingCustomerAuth(true);
    void Promise.all([
      bffClient.listCustomerAuthAccounts(
        { crm_client_id: client.id, page: 1, limit: 1 },
        controller.signal,
      ),
      bffClient.getCustomerAuthConfig(controller.signal),
    ])
      .then(([accountsRes, cfg]) => {
        if (!controller.signal.aborted) {
          setLinkedAccount(accountsRes.data?.[0] ?? null);
          setCustomerAuthCfg(cfg);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLinkedAccount(null);
          setCustomerAuthCfg(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingCustomerAuth(false);
        }
      });

    return () => controller.abort();
  }, [client.id, customerAuthCaps.canQueryCustomerAuth]);

  const handleOpenCreateCustomerAccount = () => {
    if (!customerAuthCaps.canCreateCustomerAccount || !client.email) return;
    openDrawer({
      title: 'Crear acceso B2C',
      subtitle: client.full_name,
      size: 'md',
      content: (
        <CreateCustomerAccountDrawer
          mode="create"
          lockedCrmClient={client}
          effectiveFeatures={effectiveFeatures}
          can={can}
          allowedOrigins={customerAuthCfg?.allowed_redirect_origins ?? []}
          passwordEnabled={customerAuthCfg?.password_enabled ?? true}
          onCreated={(created) => setLinkedAccount(created)}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  };

  const handleOpenActivationForLinked = () => {
    if (!customerAuthCaps.canCreateCustomerAccount || !linkedAccount?.is_active) return;
    openDrawer({
      title: 'Generar / Enviar activación',
      subtitle: linkedAccount.email,
      size: 'md',
      content: (
        <CreateCustomerAccountDrawer
          mode="activation"
          existingAccount={linkedAccount}
          effectiveFeatures={effectiveFeatures}
          can={can}
          allowedOrigins={customerAuthCfg?.allowed_redirect_origins ?? []}
          passwordEnabled={customerAuthCfg?.password_enabled ?? true}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  };

  useEffect(() => {
    if (!showActivity) {
      setTimeline([]);
      setLoadingTimeline(false);
      return;
    }
    let active = true;
    setLoadingTimeline(true);
    bffClient
      .getClientTimeline(client.id, { page: 1, limit: 20 }, { silent: true })
      .then((res) => {
        if (active) setTimeline(res.data ?? []);
      })
      .catch(() => {
        if (active) setTimeline([]);
      })
      .finally(() => {
        if (active) setLoadingTimeline(false);
      });
    return () => {
      active = false;
    };
  }, [client.id, showActivity]);

  useEffect(() => {
    if (!showBookings) {
      setBookingsHistory(null);
      setLoadingBookings(false);
      return;
    }
    let active = true;
    setLoadingBookings(true);
    bffClient
      .getClientBookings(client.id, { silent: true })
      .then((res) => {
        if (active) setBookingsHistory(res);
      })
      .catch(() => {
        if (active) setBookingsHistory(null);
      })
      .finally(() => {
        if (active) setLoadingBookings(false);
      });
    return () => {
      active = false;
    };
  }, [client.id, showBookings]);

  const whatsappUrl = toWhatsAppUrl(client.phone);

  const handleCopy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copiado al portapapeles.`);
    } catch {
      toast.error(`No pudimos copiar el ${label.toLowerCase()}.`);
    }
  };

  const definedFieldEntries = useMemo(() => {
    const meta = client.metadata ?? {};
    return customFields
      .filter((def) => isPresentMetadataValue(meta[def.key]))
      .map((def) => ({
        key: def.key,
        label: def.label,
        value: formatCustomFieldDisplayValue(meta[def.key], def),
      }));
  }, [client.metadata, customFields]);

  const historicalEntries = useMemo(() => {
    const activeKeys = new Set(customFields.map((f) => f.key));
    return Object.entries(client.metadata ?? {}).filter(
      ([k, v]) => !activeKeys.has(k) && isPresentMetadataValue(v),
    );
  }, [client.metadata, customFields]);

  const renderBookingRow = (b: ClientBookingCompactItem) => {
    const servicesText =
      b.items.length > 0
        ? b.items
            .map((i) => (i.quantity > 1 ? `${i.name_snapshot} ×${i.quantity}` : i.name_snapshot))
            .join(', ')
        : b.booking_code;

    return (
      <div key={b.id} className="client-booking-row">
        <div className="row-between row-wrap">
          <span className="text-sm font-semibold">{servicesText}</span>
          <StatusBadge label={BOOKING_STATUS_LABEL[b.status]} tone={bookingStatusTone(b.status)} />
        </div>
        <div className="row-between row-wrap text-xs text-muted">
          <span>
            {formatDateTime(b.starts_at)}
            {b.calendar_name ? ` · ${b.calendar_name}` : ''}
          </span>
          <span className="font-semibold">{formatMoney(b.total_price, b.currency)}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="stack-lg">
      <div className="card card-compact stack-md">
        <div className="row-between row-wrap">
          <div className="stack-xs">
            <span className="font-bold">{client.full_name}</span>
            <div className="row-xs row-wrap">
              <StatusBadge
                label={client.is_active ? 'Activo' : 'Inactivo'}
                tone={client.is_active ? 'green' : 'gray'}
              />
              {(client.tags ?? []).map((tag) => (
                <StatusBadge key={tag} label={tag} tone={resolveTagTone(tag, tagToneMap)} />
              ))}
            </div>
          </div>
          {onEdit && (
            <Button variant="secondary" size="sm" icon={<Pencil size={13} />} onClick={onEdit}>
              Editar ficha
            </Button>
          )}
        </div>

        {(whatsappUrl || (canScheduleBooking && onScheduleBooking)) && (
          <div className="client-quick-actions">
            {whatsappUrl && (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                <MessageCircle size={14} />
                <span>WhatsApp</span>
              </a>
            )}
            {canScheduleBooking && onScheduleBooking && (
              <Button
                variant="primary"
                size="sm"
                icon={<CalendarPlus size={14} />}
                onClick={() => onScheduleBooking(client)}
              >
                Agendar reserva
              </Button>
            )}
          </div>
        )}

        <div className="detail-list">
          <div className="detail-row">
            <span className="text-muted">RUT / Documento</span>
            <span>{client.tax_id ?? '—'}</span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Correo</span>
            {client.email ? (
              <span className="client-copy-row">
                <span>{client.email}</span>
                <button
                  type="button"
                  className="client-copy-btn"
                  onClick={() => void handleCopy(client.email ?? '', 'Correo')}
                  aria-label="Copiar correo"
                  title="Copiar correo"
                >
                  <Copy size={13} />
                </button>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="detail-row">
            <span className="text-muted">Teléfono</span>
            {client.phone ? (
              <span className="client-copy-row">
                <span>{client.phone}</span>
                <button
                  type="button"
                  className="client-copy-btn"
                  onClick={() => void handleCopy(client.phone ?? '', 'Teléfono')}
                  aria-label="Copiar teléfono"
                  title="Copiar teléfono"
                >
                  <Copy size={13} />
                </button>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
          <div className="detail-row">
            <span className="text-muted">Dirección</span>
            <span>{client.address ?? '—'}</span>
          </div>
          <div className="detail-row">
            <span className="text-muted">Registrado</span>
            <span className="text-xs">{formatDateTime(client.created_at)}</span>
          </div>
        </div>

        {client.notes && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Notas internas</span>
            <p className="text-sm">{client.notes}</p>
          </div>
        )}

        {definedFieldEntries.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Campos personalizados</span>
            <div className="detail-list">
              {definedFieldEntries.map((entry) => (
                <div key={entry.key} className="detail-row">
                  <span className="text-muted">{entry.label}</span>
                  <span>{entry.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {historicalEntries.length > 0 && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Otros datos históricos</span>
            <div className="chip-list">
              {historicalEntries.map(([k, v]) => (
                <StatusBadge
                  key={k}
                  label={`${k}: ${formatCustomFieldDisplayValue(v)}`}
                  tone="gray"
                />
              ))}
            </div>
          </div>
        )}

        {customerAuthCaps.canShowCrmCustomerAuthSection && (
          <div className="stack-xs">
            <span className="text-xs font-semibold text-muted">Acceso web del cliente (B2C)</span>
            {loadingCustomerAuth ? (
              <Skeleton variant="line-sm" />
            ) : linkedAccount ? (
              <div className="row-between row-wrap">
                <div className="row-xs row-wrap">
                  <StatusBadge
                    label={linkedAccount.is_active ? 'Acceso B2C activo' : 'Acceso B2C suspendido'}
                    tone={linkedAccount.is_active ? 'green' : 'red'}
                  />
                  <span className="text-xs text-muted">{linkedAccount.email}</span>
                </div>
                {customerAuthCaps.canCreateCustomerAccount && linkedAccount.is_active && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<KeyRound size={13} />}
                    onClick={handleOpenActivationForLinked}
                  >
                    Generar / Enviar activación
                  </Button>
                )}
              </div>
            ) : customerAuthCaps.canCreateCustomerAccount ? (
              client.email ? (
                <div className="row-between row-wrap">
                  <span className="text-xs text-muted">Sin cuenta B2C vinculada</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<UserPlus size={13} />}
                    onClick={handleOpenCreateCustomerAccount}
                  >
                    Crear acceso B2C
                  </Button>
                </div>
              ) : (
                <span className="text-xs text-muted">
                  Agrega un correo electrónico a esta ficha para crear su acceso B2C.
                </span>
              )
            ) : (
              <span className="text-xs text-muted">Sin cuenta B2C vinculada</span>
            )}
          </div>
        )}
      </div>

      {showBookings && (
        <div className="stack-sm">
          <div className="row-between row-wrap">
            <h3 className="card-title">Reservas</h3>
            {bookingsHistory && (
              <div className="row-xs row-wrap">
                <StatusBadge
                  label={`Asistidas: ${bookingsHistory.summary.completed}`}
                  tone="green"
                />
                <StatusBadge
                  label={`No asistió: ${bookingsHistory.summary.no_show}`}
                  tone={bookingsHistory.summary.no_show > 0 ? 'red' : 'gray'}
                />
              </div>
            )}
          </div>

          {loadingBookings ? (
            <div className="stack-sm">
              <Skeleton variant="line" />
              <Skeleton variant="line-sm" />
            </div>
          ) : !bookingsHistory ||
            (bookingsHistory.upcoming.length === 0 && bookingsHistory.recent.length === 0) ? (
            <EmptyState
              title="Sin reservas registradas"
              description="Las reservas próximas y pasadas de este cliente aparecerán aquí."
              icon={<CalendarDays size={20} />}
            />
          ) : (
            <div className="stack-md">
              {bookingsHistory.upcoming.length > 0 && (
                <div className="stack-xs">
                  <span className="text-xs font-semibold text-muted">Próximas</span>
                  {bookingsHistory.upcoming.map(renderBookingRow)}
                </div>
              )}
              {bookingsHistory.recent.length > 0 && (
                <div className="stack-xs">
                  <span className="text-xs font-semibold text-muted">Recientes</span>
                  {bookingsHistory.recent.map(renderBookingRow)}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showActivity && (
        <div className="stack-sm">
          <div className="row-between">
            <h3 className="card-title">Historial de actividad</h3>
            <StatusBadge label={`${timeline.length} registros`} tone="blue" />
          </div>

          {loadingTimeline ? (
            <div className="stack-sm">
              <Skeleton variant="line" />
              <Skeleton variant="line" />
              <Skeleton variant="line-sm" />
            </div>
          ) : timeline.length === 0 ? (
            <EmptyState
              title="Sin actividad registrada"
              description="Las reservas e interacciones de este cliente aparecerán aquí."
              icon={<Activity size={20} />}
            />
          ) : (
            <div className="timeline-list">
              {timeline.map((ev) => (
                <div key={ev.id} className="timeline-item">
                  <span className="timeline-dot" />
                  <div className="row-between">
                    <span className="text-sm font-semibold">{humanEventLabel(ev.event_name)}</span>
                    <StatusBadge
                      label={ev.kind === 'AUDIT' ? 'Cambio' : 'Interacción'}
                      tone={ev.kind === 'AUDIT' ? 'amber' : 'blue'}
                    />
                  </div>
                  <span className="text-xs text-muted">{formatDateTime(ev.occurred_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
