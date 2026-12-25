import { Check, Trash2, UserX, XCircle } from 'lucide-react';
import { useState } from 'react';
import type { BookingStatus, EnrichedBooking } from '../../types/api';
import { Button, StatusBadge, formatDateTime, formatMoney } from '../../ui';
import {
  BOOKING_STATUS_LABEL,
  bookingStatusTone,
  formatTimeOnly,
  isTerminalStatus,
} from './bookingViewHelpers';

export interface BookingDetailDrawerProps {
  booking: EnrichedBooking;
  canWriteBookings: boolean;
  onTransition: (booking: EnrichedBooking, status: BookingStatus) => Promise<void>;
  onDelete: (booking: EnrichedBooking) => Promise<void>;
}

export function BookingDetailDrawer({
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
