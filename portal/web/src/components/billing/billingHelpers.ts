import type {
  BillingInterval,
  Client,
  Invoice,
  InvoiceStatus,
  PaymentSource,
  PaymentTransaction,
  SubscriptionStatus,
} from '../../types/api';
import type { StatusTone } from '../../ui';
import { sanitizeExternalHref } from '../../utils/url';

export const CURRENCY_OPTIONS = [
  { value: 'CLP', label: 'CLP — Peso chileno', decimals: 0 },
  { value: 'USD', label: 'USD — Dólar estadounidense', decimals: 2 },
  { value: 'ARS', label: 'ARS — Peso argentino', decimals: 2 },
  { value: 'EUR', label: 'EUR — Euro', decimals: 2 },
  { value: 'MXN', label: 'MXN — Peso mexicano', decimals: 2 },
];

export const INTERVAL_LABELS: Record<BillingInterval, string> = {
  DAY: 'Diario',
  WEEK: 'Semanal',
  MONTH: 'Mensual',
  YEAR: 'Anual',
};

export const MANUAL_PAYMENT_SOURCE_OPTIONS: ReadonlyArray<{
  value: Exclude<PaymentSource, 'GATEWAY'>;
  label: string;
}> = [
  { value: 'MANUAL', label: 'Pago manual (transferencia / efectivo / POS)' },
  { value: 'VOUCHER', label: 'Voucher' },
  { value: 'GIFTCARD', label: 'Giftcard' },
  { value: 'CREDIT', label: 'Saldo a favor / Crédito' },
];

export const RECEIPT_LEGAL_NOTICE =
  'Comprobante interno de pago — no válido como documento tributario';

export function formatMinorMoney(
  amount: number,
  currency: string,
  minorUnitDecimals: number,
): string {
  const divisor = 10 ** Math.max(0, minorUnitDecimals);
  const major = amount / divisor;
  try {
    return new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: minorUnitDecimals,
      maximumFractionDigits: minorUnitDecimals,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(minorUnitDecimals)}`;
  }
}

export function currencyDecimals(code: string): number {
  return CURRENCY_OPTIONS.find((c) => c.value === code.toUpperCase())?.decimals ?? 2;
}

export function getInvoiceAmountDue(invoice: Pick<Invoice, 'total_amount' | 'amount_paid'>): number {
  return Math.max(0, invoice.total_amount - invoice.amount_paid);
}

export function invoiceStatusMeta(status: InvoiceStatus): { label: string; tone: StatusTone } {
  switch (status) {
    case 'PAID':
      return { label: 'Pagada', tone: 'emerald' };
    case 'PARTIALLY_PAID':
      return { label: 'Abono parcial', tone: 'amber' };
    case 'OPEN':
      return { label: 'Abierta', tone: 'blue' };
    case 'DRAFT':
      return { label: 'Borrador', tone: 'gray' };
    case 'VOID':
      return { label: 'Anulada', tone: 'gray' };
    case 'UNCOLLECTIBLE':
      return { label: 'Incobrable', tone: 'red' };
    case 'REFUNDED':
      return { label: 'Reembolsada', tone: 'amber' };
    case 'PARTIALLY_REFUNDED':
      return { label: 'Reembolso parcial', tone: 'amber' };
  }
}

export function subscriptionStatusMeta(
  status: SubscriptionStatus,
): { label: string; tone: StatusTone } {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Activa', tone: 'emerald' };
    case 'TRIALING':
      return { label: 'Prueba', tone: 'blue' };
    case 'PAST_DUE':
      return { label: 'En mora', tone: 'amber' };
    case 'PAUSED':
      return { label: 'Pausada', tone: 'gray' };
    case 'CANCELED':
      return { label: 'Cancelada', tone: 'red' };
    case 'EXPIRED':
      return { label: 'Expirada', tone: 'red' };
  }
}

export function paymentSourceLabel(tx: PaymentTransaction): string {
  const src = tx.payment_source ?? (tx.gateway_provider === 'MANUAL' ? 'MANUAL' : 'GATEWAY');
  switch (src) {
    case 'VOUCHER':
      return 'Voucher';
    case 'GIFTCARD':
      return 'Giftcard';
    case 'CREDIT':
      return 'Saldo a favor';
    case 'MANUAL':
      switch (tx.payment_method_type?.toLowerCase()) {
        case 'cash':
          return 'Efectivo';
        case 'pos':
        case 'card_pos':
          return 'Tarjeta presencial (POS)';
        case 'bank_transfer':
        case 'transfer':
          return 'Transferencia bancaria';
        default:
          return 'Pago manual';
      }
    case 'GATEWAY':
    default:
      return tx.gateway_provider === 'MERCADOPAGO' ? 'Mercado Pago' : tx.gateway_provider;
  }
}

export function resolveInvoiceTaxLabel(invoice: Invoice): string {
  const taxedItems = invoice.items.filter((i) => i.tax_rate_bps > 0);
  if (taxedItems.length === 0) {
    return 'IVA / Impuestos';
  }
  const uniqueRates = Array.from(new Set(taxedItems.map((i) => i.tax_rate_bps)));
  const allIncluded = taxedItems.every((i) => i.tax_included);
  if (uniqueRates.length === 1) {
    const pct = (uniqueRates[0] / 100).toFixed(uniqueRates[0] % 100 === 0 ? 0 : 2);
    return allIncluded ? `IVA (${pct}% incluido)` : `IVA (${pct}%)`;
  }
  return allIncluded ? 'IVA / Impuestos (incluido)' : 'IVA / Impuestos';
}

/**
 * Returns the invoice's cached `checkout_url` only if it is a safe external URL
 * and its `checkout_amount` (when present) matches the current remaining `amount_due`.
 */
export function getActiveCheckoutUrl(invoice: Invoice): string | null {
  const meta = invoice.metadata;
  if (!meta || typeof meta !== 'object') return null;
  const rawUrl = typeof meta.checkout_url === 'string' ? meta.checkout_url : null;
  const safeUrl = sanitizeExternalHref(rawUrl);
  if (!safeUrl) return null;

  const rawCheckoutAmount = meta.checkout_amount;
  if (typeof rawCheckoutAmount === 'number' && Number.isFinite(rawCheckoutAmount)) {
    const due = getInvoiceAmountDue(invoice);
    if (rawCheckoutAmount !== due) {
      return null;
    }
  }
  return safeUrl;
}

/**
 * Builds a sanitized `https://wa.me/...` link to send a payment reminder/link via WhatsApp.
 */
export function buildWhatsAppInvoiceHref(
  invoice: Invoice,
  client: Pick<Client, 'full_name' | 'phone'> | null | undefined,
  businessName: string,
): string | null {
  const amountDue = getInvoiceAmountDue(invoice);
  const formattedDue = formatMinorMoney(amountDue, invoice.currency, invoice.minor_unit_decimals);
  const concept = invoice.items[0]?.description_snapshot?.trim() || invoice.invoice_number;
  const activeCheckoutUrl = getActiveCheckoutUrl(invoice);
  const greeting = client?.full_name ? `Hola ${client.full_name},` : 'Hola,';

  const parts = [
    `${greeting} te escribimos desde ${businessName || 'nuestro negocio'}.`,
    `Tienes un saldo pendiente de ${formattedDue} correspondiente a "${concept}" (${invoice.invoice_number}).`,
  ];
  if (activeCheckoutUrl) {
    parts.push(`Puedes realizar el pago en línea aquí: ${activeCheckoutUrl}`);
  }
  parts.push('¡Muchas gracias!');

  const digits = (client?.phone ?? '').replace(/\D/g, '');
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
  const rawHref = `${base}?text=${encodeURIComponent(parts.join('\n'))}`;
  return sanitizeExternalHref(rawHref);
}

export function getCurrentYearMonth(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getRecentMonthOptions(count = 12): Array<{ value: string; label: string }> {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric' });
  const options: Array<{ value: string; label: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const rawLabel = formatter.format(d);
    const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    options.push({ value, label });
  }
  return options;
}

export function generateIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
