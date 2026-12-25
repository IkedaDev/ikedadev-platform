import { Mail, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import { useTheme } from '../../context/ThemeProvider';
import type { Client, Invoice, PaymentTransaction } from '../../types/api';
import { Button, Input, Skeleton, StatusBadge, formatDateTime, useToast } from '../../ui';
import { sanitizeLogoUrl } from '../../utils/url';
import {
  RECEIPT_LEGAL_NOTICE,
  formatMinorMoney,
  generateIdempotencyKey,
  getInvoiceAmountDue,
  invoiceStatusMeta,
  paymentSourceLabel,
  resolveInvoiceTaxLabel,
} from './billingHelpers';

export interface InvoiceReceiptModalProps {
  invoice: Invoice;
  client?: Pick<Client, 'full_name' | 'email' | 'phone'> | null;
  canSendEmail: boolean;
  onClose: () => void;
}

export function InvoiceReceiptModal({
  invoice,
  client,
  canSendEmail,
  onClose,
}: InvoiceReceiptModalProps) {
  const { settings } = useTheme();
  const { toast } = useToast();

  const [payments, setPayments] = useState<PaymentTransaction[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [recipientEmail, setRecipientEmail] = useState(client?.email?.trim() ?? '');
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingPayments(true);
    bffClient
      .listBillingInvoicePayments(invoice.id, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setPayments(list);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPayments([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingPayments(false);
        }
      });

    return () => controller.abort();
  }, [invoice.id]);

  const decimals = invoice.minor_unit_decimals;
  const currency = invoice.currency;
  const amountDue = getInvoiceAmountDue(invoice);
  const statusMeta = invoiceStatusMeta(invoice.status);
  const safeLogo = sanitizeLogoUrl(settings.branding.logoUrl);
  const displayName = settings.branding.displayName || 'Comprobante';
  const approvedPayments = payments.filter((p) => p.status === 'APPROVED');
  const taxLabel = resolveInvoiceTaxLabel(invoice);

  const handlePrint = () => {
    window.print();
  };

  const handleSendEmail = async () => {
    if (sendingEmail) return;
    const trimmed = recipientEmail.trim();
    if (!trimmed) {
      setEmailError('Ingresa un correo electrónico destinatario para enviar el comprobante.');
      return;
    }
    setEmailError(null);
    setSendingEmail(true);
    try {
      await bffClient.sendBillingInvoiceReceipt(
        invoice.id,
        { email: trimmed },
        generateIdempotencyKey(`rcpt-${invoice.id.slice(0, 8)}`),
      );
      toast.success(`Comprobante enviado a ${trimmed}.`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo enviar el comprobante por correo.';
      setEmailError(message);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(message);
      }
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="stack-md">
      <div className="receipt-sheet">
        <div className="receipt-header">
          <div className="receipt-brand">
            {safeLogo && <img src={safeLogo} alt={displayName} className="receipt-logo" />}
            <div className="stack-xs">
              <strong>{displayName}</strong>
              <span className="text-xs text-muted">Folio {invoice.invoice_number}</span>
            </div>
          </div>
          <StatusBadge label={statusMeta.label} tone={statusMeta.tone} />
        </div>

        <div className="receipt-meta-grid">
          <div className="stack-xs">
            <span className="text-xs text-muted">Cliente</span>
            <strong>{client?.full_name || 'Cobro directo'}</strong>
            {client?.email && <span className="text-xs text-muted">{client.email}</span>}
            {client?.phone && <span className="text-xs text-muted">{client.phone}</span>}
          </div>
          <div className="stack-xs">
            <span className="text-xs text-muted">Fecha de emisión</span>
            <span className="text-sm font-medium">{formatDateTime(invoice.created_at)}</span>
            {invoice.paid_at && (
              <span className="text-xs text-muted">Pagada: {formatDateTime(invoice.paid_at)}</span>
            )}
          </div>
        </div>

        <div className="receipt-table-wrap">
          <table className="receipt-table">
            <thead>
              <tr>
                <th>Detalle</th>
                <th className="is-center">Cant.</th>
                <th className="is-num">Unitario</th>
                <th className="is-num">Total</th>
              </tr>
            </thead>
            <tbody>
              {invoice.items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="stack-xs">
                      <span>{item.description_snapshot}</span>
                      {item.sku_snapshot && (
                        <span className="text-xs text-muted">SKU: {item.sku_snapshot}</span>
                      )}
                      {item.discount_amount_snapshot > 0 && (
                        <span className="text-xs offer-discount-amount">
                          Descuento: -
                          {formatMinorMoney(item.discount_amount_snapshot, currency, decimals)}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="is-center">{item.quantity}</td>
                  <td className="is-num">
                    {formatMinorMoney(item.unit_price_snapshot, currency, decimals)}
                  </td>
                  <td className="is-num font-semibold">
                    {formatMinorMoney(item.line_total, currency, decimals)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="receipt-totals">
          <div className="receipt-total-row">
            <span className="text-muted">Neto</span>
            <span>{formatMinorMoney(invoice.subtotal, currency, decimals)}</span>
          </div>
          {invoice.discount_total > 0 && (
            <div className="receipt-total-row">
              <span className="offer-discount-amount">Descuentos</span>
              <span className="offer-discount-amount">
                -{formatMinorMoney(invoice.discount_total, currency, decimals)}
              </span>
            </div>
          )}
          <div className="receipt-total-row">
            <span className="text-muted">{taxLabel}</span>
            <span>{formatMinorMoney(invoice.tax_total, currency, decimals)}</span>
          </div>
          <div className="receipt-total-row is-grand">
            <span>Total</span>
            <span>{formatMinorMoney(invoice.total_amount, currency, decimals)}</span>
          </div>
          <div className="receipt-total-row is-paid">
            <span>Total abonado</span>
            <span>{formatMinorMoney(invoice.amount_paid, currency, decimals)}</span>
          </div>
          <div className={`receipt-total-row ${amountDue > 0 ? 'is-due' : ''}`}>
            <span>Saldo pendiente</span>
            <span>{formatMinorMoney(amountDue, currency, decimals)}</span>
          </div>
        </div>

        <div className="stack-xs">
          <span className="text-xs font-semibold text-muted">Historial de abonos y pagos</span>
          {loadingPayments ? (
            <Skeleton variant="line-lg" />
          ) : approvedPayments.length === 0 ? (
            <p className="text-xs text-muted">Aún no se registran abonos aprobados para esta factura.</p>
          ) : (
            <div className="receipt-table-wrap">
              <table className="receipt-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Medio</th>
                    <th>Referencia</th>
                    <th className="is-num">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {approvedPayments.map((tx) => (
                    <tr key={tx.id}>
                      <td>{formatDateTime(tx.processed_at ?? tx.created_at)}</td>
                      <td>{paymentSourceLabel(tx)}</td>
                      <td>{tx.reference?.trim() || '—'}</td>
                      <td className="is-num font-semibold">
                        {formatMinorMoney(tx.amount, tx.currency, tx.minor_unit_decimals)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {invoice.notes?.trim() && (
          <div className="receipt-notes">
            <strong>Notas:</strong> {invoice.notes.trim()}
          </div>
        )}

        <div className="receipt-legal-footer">{RECEIPT_LEGAL_NOTICE}</div>
      </div>

      {canSendEmail && (
        <div className="receipt-email-bar receipt-no-print">
          <div className="input-action-row">
            <Input
              label="Enviar comprobante por correo"
              type="email"
              value={recipientEmail}
              onChange={(e) => {
                setRecipientEmail(e.target.value);
                if (emailError) setEmailError(null);
              }}
              placeholder="cliente@ejemplo.cl"
              hint={
                !client?.email
                  ? 'Este cliente no tiene correo guardado en CRM; puedes escribir uno aquí.'
                  : undefined
              }
            />
            <Button
              type="button"
              variant="secondary"
              icon={<Mail size={14} />}
              isLoading={sendingEmail}
              disabled={sendingEmail || !recipientEmail.trim()}
              onClick={() => void handleSendEmail()}
            >
              Enviar por correo
            </Button>
          </div>
          {emailError && (
            <div className="alert-banner alert-banner-warning" role="alert">
              <div className="alert-banner-body text-xs">{emailError}</div>
            </div>
          )}
        </div>
      )}

      <div className="row-between row-wrap gap-sm receipt-no-print">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
        <Button type="button" variant="primary" icon={<Printer size={14} />} onClick={handlePrint}>
          Imprimir / Guardar PDF
        </Button>
      </div>
    </div>
  );
}
