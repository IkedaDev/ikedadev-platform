import { Copy, ExternalLink } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Client, GatewayProvider, Invoice, PaymentSource } from '../../types/api';
import { Button, Input, Select, Textarea, useToast } from '../../ui';
import { sanitizeExternalHref } from '../../utils/url';
import {
  CURRENCY_OPTIONS,
  MANUAL_PAYMENT_SOURCE_OPTIONS,
  currencyDecimals,
  formatMinorMoney,
  generateIdempotencyKey,
  getInvoiceAmountDue,
} from './billingHelpers';

export function CreateInvoiceForm({
  clients,
  onClose,
  onCreated,
}: {
  clients: Client[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [clientId, setClientId] = useState('');
  const [currency, setCurrency] = useState('CLP');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPriceMajor, setUnitPriceMajor] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!description.trim() || saving) return;
    const qty = Math.max(1, Math.round(Number(quantity) || 1));
    const decimals = currencyDecimals(currency);
    const parsedPrice = Number(unitPriceMajor);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      toast.error('Ingresa un monto unitario válido.');
      return;
    }
    const unitMinor = Math.round(parsedPrice * 10 ** decimals);

    setSaving(true);
    try {
      await bffClient.createBillingInvoice(
        {
          client_id: clientId || undefined,
          currency,
          status: 'OPEN',
          notes: notes.trim() || undefined,
          items: [
            {
              description_snapshot: description.trim(),
              quantity: qty,
              unit_price_snapshot: unitMinor,
              tax_rate_bps: 0,
              tax_included: true,
            },
          ],
        },
        generateIdempotencyKey('inv'),
      );
      onCreated();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear la factura.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Select label="Cliente (opcional)" value={clientId} onChange={(e) => setClientId(e.target.value)}>
        <option value="">Cobro directo sin cliente</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.full_name} {c.email ? `(${c.email})` : ''}
          </option>
        ))}
      </Select>

      <Select label="Moneda" value={currency} onChange={(e) => setCurrency(e.target.value)}>
        {CURRENCY_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </Select>

      <Input
        label="Concepto / descripción"
        required
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Ej: Mensualidad Gimnasio Full"
      />

      <div className="form-grid-2">
        <Input
          label="Cantidad"
          type="number"
          min={1}
          required
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        <Input
          label={`Precio unitario (${currency})`}
          type="number"
          min={0}
          step={currencyDecimals(currency) === 0 ? 1 : 0.01}
          required
          value={unitPriceMajor}
          onChange={(e) => setUnitPriceMajor(e.target.value)}
        />
      </div>

      <Textarea
        label="Notas (opcional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Detalles adicionales visibles en el comprobante..."
      />

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          Crear cobro
        </Button>
      </div>
    </form>
  );
}

export function CheckoutInvoiceForm({
  invoice,
  defaultPayerEmail,
  onDirtyChange,
  onClose,
  onCompleted,
}: {
  invoice: Invoice;
  defaultPayerEmail?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const { toast } = useToast();
  const decimals = invoice.minor_unit_decimals;
  const divisor = 10 ** Math.max(0, decimals);
  const amountDue = getInvoiceAmountDue(invoice);
  const initialAmountStr = (amountDue / divisor).toFixed(decimals);

  const [provider, setProvider] = useState<GatewayProvider>('MANUAL');
  const [paymentSource, setPaymentSource] = useState<Exclude<PaymentSource, 'GATEWAY'>>('MANUAL');
  const [paymentMethod, setPaymentMethod] = useState('bank_transfer');
  const [amountMajor, setAmountMajor] = useState(initialAmountStr);
  const [reference, setReference] = useState('');
  const [payerEmail, setPayerEmail] = useState(defaultPayerEmail ?? '');
  const [saving, setSaving] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [txId, setTxId] = useState<string | null>(null);

  useEffect(() => {
    const isDirty =
      !txId &&
      (amountMajor !== initialAmountStr ||
        reference.trim() !== '' ||
        provider !== 'MANUAL' ||
        paymentSource !== 'MANUAL');
    onDirtyChange?.(isDirty);
  }, [amountMajor, initialAmountStr, reference, provider, paymentSource, txId, onDirtyChange]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const parsedMajor = Number(amountMajor);
    const amountMinor = Math.round(parsedMajor * divisor);
    if (invoice.total_amount > 0) {
      if (!Number.isFinite(parsedMajor) || amountMinor < 1) {
        toast.error('Ingresa un monto de abono mayor a 0.');
        return;
      }
      if (amountMinor > amountDue) {
        toast.error(
          `El monto no puede superar el saldo pendiente (${formatMinorMoney(amountDue, invoice.currency, decimals)}).`,
        );
        return;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        provider,
        amount: invoice.total_amount > 0 ? amountMinor : undefined,
        payment_source: provider === 'MANUAL' ? paymentSource : 'GATEWAY',
        reference: reference.trim() || undefined,
      };
      if (provider === 'MANUAL') {
        payload.payment_method_type = paymentSource === 'MANUAL' ? paymentMethod : paymentSource.toLowerCase();
      } else {
        payload.payer_email = payerEmail.trim() || undefined;
      }

      const tx = await bffClient.checkoutBillingInvoice(
        invoice.id,
        payload,
        generateIdempotencyKey(`chk-${invoice.id.slice(0, 8)}`),
      );
      setTxId(tx.id);
      onDirtyChange?.(false);
      if (tx.checkout_url) {
        setCheckoutUrl(tx.checkout_url);
        toast.success('Enlace de pago generado.');
      } else if (amountMinor < amountDue) {
        toast.success('Abono parcial registrado correctamente.');
      } else {
        toast.success('Pago registrado y factura marcada como pagada.');
      }
      onCompleted();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo generar el cobro.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copiado.`);
    } catch {
      toast.error('No se pudo copiar.');
    }
  };

  const minStep = decimals === 0 ? 1 : Number((1 / divisor).toFixed(decimals));

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <div className="billing-booking-card">
        <div className="detail-row">
          <span className="text-muted">Total factura</span>
          <span className="font-medium">
            {formatMinorMoney(invoice.total_amount, invoice.currency, decimals)}
          </span>
        </div>
        {invoice.amount_paid > 0 && (
          <div className="detail-row">
            <span className="text-muted">Abonado a la fecha</span>
            <span className="font-medium">
              {formatMinorMoney(invoice.amount_paid, invoice.currency, decimals)}
            </span>
          </div>
        )}
        <div className="detail-row">
          <span className="text-muted">Saldo pendiente</span>
          <strong>{formatMinorMoney(amountDue, invoice.currency, decimals)}</strong>
        </div>
      </div>

      {invoice.total_amount > 0 && (
        <Input
          label={`Monto a cobrar / abonar (${invoice.currency})`}
          type="number"
          min={minStep}
          max={Number((amountDue / divisor).toFixed(decimals))}
          step={minStep}
          required
          value={amountMajor}
          onChange={(e) => setAmountMajor(e.target.value)}
          hint={`Puedes ingresar un abono parcial o el saldo total (${formatMinorMoney(amountDue, invoice.currency, decimals)}).`}
        />
      )}

      <Select
        label="Pasarela de cobro"
        value={provider}
        onChange={(e) => setProvider(e.target.value as GatewayProvider)}
      >
        <option value="MANUAL">Registro manual (efectivo / transferencia / POS / voucher)</option>
        <option value="MERCADOPAGO">Mercado Pago (generar link de checkout)</option>
      </Select>

      {provider === 'MANUAL' ? (
        <>
          <Select
            label="Origen del pago"
            value={paymentSource}
            onChange={(e) => setPaymentSource(e.target.value as Exclude<PaymentSource, 'GATEWAY'>)}
          >
            {MANUAL_PAYMENT_SOURCE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          {paymentSource === 'MANUAL' && (
            <Select
              label="Método de pago"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
            >
              <option value="bank_transfer">Transferencia bancaria</option>
              <option value="cash">Efectivo</option>
              <option value="pos">Tarjeta presencial (POS)</option>
              <option value="other">Otro medio</option>
            </Select>
          )}
        </>
      ) : (
        <Input
          label="Correo del pagador (opcional)"
          type="email"
          value={payerEmail}
          onChange={(e) => setPayerEmail(e.target.value)}
          placeholder="cliente@ejemplo.cl"
        />
      )}

      <Input
        label="Referencia / comprobante (opcional)"
        maxLength={120}
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        placeholder="Ej: N.º de transferencia 482910 o código de voucher"
      />

      {txId && (
        <div className="alert-banner alert-banner-info" role="status">
          <div className="alert-banner-body stack-xs">
            <div className="text-xs">
              ID Transacción: <code>{txId}</code>
            </div>
            {checkoutUrl && (
              <div className="row-xs row-wrap">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={<Copy size={13} />}
                  onClick={() => void handleCopy(checkoutUrl, 'Link de pago')}
                >
                  Copiar link
                </Button>
                {sanitizeExternalHref(checkoutUrl) && (
                  <a
                    href={sanitizeExternalHref(checkoutUrl) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary btn-sm"
                  >
                    <ExternalLink size={13} />
                    <span>Abrir checkout</span>
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
        {!txId && (
          <Button type="submit" variant="primary" isLoading={saving}>
            {provider === 'MANUAL' ? 'Registrar abono / pago' : 'Generar link de pago'}
          </Button>
        )}
      </div>
    </form>
  );
}

export function RefundPaymentForm({
  onClose,
  onRefunded,
}: {
  onClose: () => void;
  onRefunded: () => void;
}) {
  const { toast } = useToast();
  const [paymentId, setPaymentId] = useState('');
  const [amountMinor, setAmountMinor] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!paymentId.trim() || saving) return;
    setSaving(true);
    try {
      const parsedAmount = amountMinor.trim() ? Math.round(Number(amountMinor)) : undefined;
      await bffClient.refundBillingPayment(
        paymentId.trim(),
        {
          amount: parsedAmount && parsedAmount > 0 ? parsedAmount : undefined,
          reason: reason.trim() || undefined,
        },
        generateIdempotencyKey('ref'),
      );
      onRefunded();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo procesar el reembolso.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Input
        label="ID de transacción de pago (UUID)"
        required
        value={paymentId}
        onChange={(e) => setPaymentId(e.target.value)}
        placeholder="00000000-0000-4000-8000-000000000000"
      />
      <Input
        label="Monto parcial en unidades menores (opcional)"
        type="number"
        min={1}
        value={amountMinor}
        onChange={(e) => setAmountMinor(e.target.value)}
        hint="Déjalo vacío para emitir un reembolso total del saldo remanente."
      />
      <Textarea
        label="Motivo (opcional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Solicitud del cliente..."
      />
      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" variant="danger" isLoading={saving}>
          Procesar reembolso
        </Button>
      </div>
    </form>
  );
}
