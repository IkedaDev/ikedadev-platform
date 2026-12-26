import { Check, CreditCard, FileText, MessageCircle, Trash2, UserX, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import { useTheme } from '../../context/ThemeProvider';
import type { BookingStatus, EnrichedBooking, Invoice } from '../../types/api';
import {
  Button,
  Skeleton,
  StatusBadge,
  formatDateTime,
  formatMoney,
  useModal,
  useToast,
} from '../../ui';
import { CheckoutInvoiceForm } from '../billing/InvoiceDrawers';
import { InvoiceReceiptModal } from '../billing/InvoiceReceiptModal';
import {
  buildWhatsAppInvoiceHref,
  formatMinorMoney,
  generateIdempotencyKey,
  getInvoiceAmountDue,
  invoiceStatusMeta,
} from '../billing/billingHelpers';
import {
  BOOKING_STATUS_LABEL,
  bookingStatusTone,
  formatTimeOnly,
  isTerminalStatus,
} from './bookingViewHelpers';

const ACTIVE_INVOICE_STATUSES = new Set<Invoice['status']>(['OPEN', 'PARTIALLY_PAID', 'PAID']);

export interface BookingDetailDrawerProps {
  booking: EnrichedBooking;
  canWriteBookings: boolean;
  canChargeBooking: boolean;
  canSendReceiptEmail: boolean;
  onTransition: (booking: EnrichedBooking, status: BookingStatus) => Promise<void>;
  onDelete: (booking: EnrichedBooking) => Promise<void>;
}

export function BookingDetailDrawer({
  booking,
  canWriteBookings,
  canChargeBooking,
  canSendReceiptEmail,
  onTransition,
  onDelete,
}: BookingDetailDrawerProps) {
  const { settings } = useTheme();
  const { openModal, closeModal } = useModal();
  const { toast } = useToast();

  const [busy, setBusy] = useState(false);
  const [invoiceLoading, setInvoiceLoading] = useState(canChargeBooking);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [linkedInvoice, setLinkedInvoice] = useState<Invoice | null>(null);

  const fetchLinkedInvoice = useCallback(
    async (signal?: AbortSignal) => {
      if (!canChargeBooking) {
        setInvoiceLoading(false);
        return;
      }
      setInvoiceLoading(true);
      try {
        const page = await bffClient.listBillingInvoices(
          { booking_id: booking.id, limit: 10 },
          signal,
        );
        if (!signal?.aborted) {
          const active = page.data.find((inv) => ACTIVE_INVOICE_STATUSES.has(inv.status)) ?? null;
          setLinkedInvoice(active);
        }
      } catch {
        if (!signal?.aborted) {
          setLinkedInvoice(null);
        }
      } finally {
        if (!signal?.aborted) {
          setInvoiceLoading(false);
        }
      }
    },
    [booking.id, canChargeBooking],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchLinkedInvoice(controller.signal);
    return () => controller.abort();
  }, [fetchLinkedInvoice]);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const openCheckoutModal = useCallback(
    (invoice: Invoice) => {
      const due = getInvoiceAmountDue(invoice);
      const modalId = openModal({
        title: `Cobrar ${invoice.invoice_number}`,
        subtitle: `Saldo pendiente: ${formatMinorMoney(due, invoice.currency, invoice.minor_unit_decimals)}`,
        size: 'sm',
        content: (
          <CheckoutInvoiceForm
            invoice={invoice}
            defaultPayerEmail={booking.client?.email ?? null}
            onClose={() => closeModal(modalId)}
            onCompleted={() => {
              void fetchLinkedInvoice();
            }}
          />
        ),
      });
    },
    [booking.client?.email, closeModal, fetchLinkedInvoice, openModal],
  );

  const openReceiptModal = useCallback(
    (invoice: Invoice) => {
      const modalId = openModal({
        title: `Comprobante ${invoice.invoice_number}`,
        subtitle: booking.client?.full_name ?? `Reserva ${booking.booking_code}`,
        size: 'lg',
        content: (
          <InvoiceReceiptModal
            invoice={invoice}
            client={booking.client}
            canSendEmail={canSendReceiptEmail}
            onClose={() => closeModal(modalId)}
          />
        ),
      });
    },
    [booking.booking_code, booking.client, canSendReceiptEmail, closeModal, openModal],
  );

  const handleChargeBooking = async () => {
    if (creatingInvoice) return;
    setCreatingInvoice(true);
    try {
      const res = await bffClient.createBookingInvoice(
        booking.id,
        generateIdempotencyKey(`bk-inv-${booking.id.slice(0, 8)}`),
      );
      setLinkedInvoice(res.data);
      if (res.meta?.created) {
        toast.success(`Factura ${res.data.invoice_number} generada para la reserva.`);
      }
      if (res.data.status === 'OPEN' || res.data.status === 'PARTIALLY_PAID') {
        openCheckoutModal(res.data);
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo generar el cobro.');
      }
    } finally {
      setCreatingInvoice(false);
    }
  };

  const invoiceDue = linkedInvoice ? getInvoiceAmountDue(linkedInvoice) : 0;
  const invoiceMeta = linkedInvoice ? invoiceStatusMeta(linkedInvoice.status) : null;
  const canCollectInvoice =
    linkedInvoice && (linkedInvoice.status === 'OPEN' || linkedInvoice.status === 'PARTIALLY_PAID');
  const whatsappHref =
    linkedInvoice && canCollectInvoice
      ? buildWhatsAppInvoiceHref(linkedInvoice, booking.client, settings.branding.displayName)
      : null;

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

      {canChargeBooking && (
        <div className="billing-booking-card">
          <div className="row-between row-wrap">
            <span className="text-xs font-semibold text-muted">Facturación y cobro</span>
            {invoiceMeta && <StatusBadge label={invoiceMeta.label} tone={invoiceMeta.tone} />}
          </div>

          {invoiceLoading ? (
            <Skeleton variant="line-lg" />
          ) : linkedInvoice ? (
            <div className="stack-sm">
              <div className="detail-list">
                <div className="detail-row">
                  <span className="text-muted">Factura</span>
                  <code>{linkedInvoice.invoice_number}</code>
                </div>
                <div className="detail-row">
                  <span className="text-muted">Abonado</span>
                  <span>
                    {formatMinorMoney(
                      linkedInvoice.amount_paid,
                      linkedInvoice.currency,
                      linkedInvoice.minor_unit_decimals,
                    )}
                  </span>
                </div>
                <div className="detail-row">
                  <span className="text-muted">Saldo pendiente</span>
                  <strong>
                    {formatMinorMoney(
                      invoiceDue,
                      linkedInvoice.currency,
                      linkedInvoice.minor_unit_decimals,
                    )}
                  </strong>
                </div>
              </div>

              <div className="row-xs row-wrap">
                {canCollectInvoice && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<CreditCard size={14} />}
                    onClick={() => openCheckoutModal(linkedInvoice)}
                  >
                    {linkedInvoice.status === 'PARTIALLY_PAID' ? 'Registrar abono' : 'Cobrar'}
                  </Button>
                )}
                {whatsappHref && (
                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <MessageCircle size={14} />
                    <span>WhatsApp</span>
                  </a>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<FileText size={14} />}
                  onClick={() => openReceiptModal(linkedInvoice)}
                >
                  Ver comprobante
                </Button>
              </div>
            </div>
          ) : (
            <div className="row-between row-wrap gap-sm">
              <span className="text-xs text-muted">
                Esta reserva aún no tiene un cobro o factura asociada.
              </span>
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<CreditCard size={14} />}
                isLoading={creatingInvoice}
                disabled={creatingInvoice || busy}
                onClick={() => void handleChargeBooking()}
              >
                Cobrar reserva
              </Button>
            </div>
          )}
        </div>
      )}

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
