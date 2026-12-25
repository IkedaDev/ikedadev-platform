import { Copy, ExternalLink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Client, GatewayProvider, Invoice } from '../../types/api';
import { Button, Input, Select, Textarea, useToast } from '../../ui';
import { sanitizeExternalHref } from '../../utils/url';
import { CURRENCY_OPTIONS, currencyDecimals, generateIdempotencyKey } from './billingHelpers';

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
  onClose,
  onCompleted,
}: {
  invoice: Invoice;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const { toast } = useToast();
  const [provider, setProvider] = useState<GatewayProvider>('MANUAL');
  const [paymentMethod, setPaymentMethod] = useState('bank_transfer');
  const [payerEmail, setPayerEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [txId, setTxId] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const tx = await bffClient.checkoutBillingInvoice(
        invoice.id,
        {
          provider,
          payer_email: payerEmail.trim() || undefined,
          payment_method_type: provider === 'MANUAL' ? paymentMethod : undefined,
        },
        generateIdempotencyKey(`chk-${invoice.id.slice(0, 8)}`),
      );
      setTxId(tx.id);
      if (tx.checkout_url) {
        setCheckoutUrl(tx.checkout_url);
        toast.success('Enlace de pago generado.');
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

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Select
        label="Pasarela de cobro"
        value={provider}
        onChange={(e) => setProvider(e.target.value as GatewayProvider)}
      >
        <option value="MANUAL">Registro manual (efectivo / transferencia / POS)</option>
        <option value="MERCADOPAGO">Mercado Pago (generar link de checkout)</option>
      </Select>

      {provider === 'MANUAL' ? (
        <Select
          label="Método de pago"
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value)}
        >
          <option value="bank_transfer">Transferencia bancaria</option>
          <option value="cash">Efectivo</option>
          <option value="pos">Tarjeta presencial (POS)</option>
        </Select>
      ) : (
        <Input
          label="Correo del pagador (opcional)"
          type="email"
          value={payerEmail}
          onChange={(e) => setPayerEmail(e.target.value)}
          placeholder="cliente@ejemplo.cl"
        />
      )}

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
            {provider === 'MANUAL' ? 'Registrar pago' : 'Generar link de pago'}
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
