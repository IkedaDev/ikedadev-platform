import type {
  BookingStatus,
  Invoice,
  InvoiceStatus,
  PaymentSource,
  PaymentTransactionStatus,
  SubscriptionStatus,
} from '@ikedadev/sdk';

/**
 * Formats integer minor-unit monetary values without float accumulation.
 * Respects `minorUnitDecimals` (e.g. `CLP` -> 0 decimals, `USD` -> 2 decimals).
 */
export function formatMoney(
  amount: number,
  currency = 'CLP',
  minorUnitDecimals = 0,
): string {
  const safeCurrency = (currency || 'CLP').trim().toUpperCase();
  const decimals = Number.isInteger(minorUnitDecimals) && minorUnitDecimals >= 0
    ? Math.min(minorUnitDecimals, 4)
    : 0;
  const safeAmount = Number.isFinite(amount) ? Math.round(amount) : 0;
  const divisor = 10 ** decimals;
  const displayValue = decimals === 0 ? safeAmount : safeAmount / divisor;

  const formatted = new Intl.NumberFormat('es-CL', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(displayValue);

  return `$${formatted} ${safeCurrency}`;
}

export interface CurrencySummaryRow {
  currency: string;
  minorUnitDecimals: number;
  totalPaid: number;
  totalPending: number;
  openCount: number;
  partiallyPaidCount: number;
  paidCount: number;
}

/**
 * Summarizes customer invoices strictly grouped by currency (never sums distinct currencies).
 */
export function summarizeCustomerInvoices(invoices: Invoice[]): CurrencySummaryRow[] {
  const byCurrency = new Map<string, CurrencySummaryRow>();

  for (const inv of invoices) {
    const code = (inv.currency || 'CLP').toUpperCase();
    let row = byCurrency.get(code);
    if (!row) {
      row = {
        currency: code,
        minorUnitDecimals: inv.minor_unit_decimals ?? 0,
        totalPaid: 0,
        totalPending: 0,
        openCount: 0,
        partiallyPaidCount: 0,
        paidCount: 0,
      };
      byCurrency.set(code, row);
    }

    const amountPaid = Math.max(0, inv.amount_paid);
    const amountDue = Math.max(0, inv.total_amount - amountPaid);

    if (inv.status === 'OPEN') {
      row.openCount += 1;
      row.totalPending += amountDue;
    } else if (inv.status === 'PARTIALLY_PAID') {
      row.partiallyPaidCount += 1;
      row.totalPaid += amountPaid;
      row.totalPending += amountDue;
    } else if (inv.status === 'PAID') {
      row.paidCount += 1;
      row.totalPaid += amountPaid;
    } else if (inv.status === 'PARTIALLY_REFUNDED') {
      row.totalPaid += Math.max(0, amountPaid - Math.max(0, inv.amount_refunded));
    }
  }

  return Array.from(byCurrency.values());
}

export interface InvoiceBreakdown {
  netTotal: number;
  discountTotal: number;
  taxTotal: number;
  grossTotal: number;
  amountPaid: number;
  amountDue: number;
  progressPercent: number;
  taxRateSummary: string;
}

/**
 * Computes integer Neto / IVA / Total breakdown and payment progress for an invoice,
 * respecting `tax_included` and `tax_rate_bps` on each line item.
 */
export function computeInvoiceBreakdown(invoice: Invoice): InvoiceBreakdown {
  const grossTotal = Math.max(0, invoice.total_amount);
  const amountPaid = Math.max(0, invoice.amount_paid);
  const amountDue = Math.max(0, grossTotal - amountPaid);
  const taxTotal = Math.max(0, invoice.tax_total);
  const discountTotal = Math.max(0, invoice.discount_total);
  const netTotal = Math.max(0, grossTotal - taxTotal);

  const progressPercent =
    grossTotal > 0 ? Math.min(100, Math.max(0, Math.round((amountPaid / grossTotal) * 100))) : 0;

  const rates = new Set<string>();
  let anyIncluded = false;
  let anyExcluded = false;
  for (const item of invoice.items ?? []) {
    if (item.tax_rate_bps > 0) {
      const pct = (item.tax_rate_bps / 100).toFixed(item.tax_rate_bps % 100 === 0 ? 0 : 2);
      rates.add(`${pct}%`);
      if (item.tax_included) anyIncluded = true;
      else anyExcluded = true;
    }
  }

  let taxRateSummary = 'Exento / 0%';
  if (rates.size > 0) {
    const rateList = Array.from(rates).join(', ');
    if (anyIncluded && !anyExcluded) {
      taxRateSummary = `IVA ${rateList} (incluido en precio)`;
    } else if (!anyIncluded && anyExcluded) {
      taxRateSummary = `IVA ${rateList} (adicional al neto)`;
    } else {
      taxRateSummary = `IVA ${rateList} (mixto)`;
    }
  }

  return {
    netTotal,
    discountTotal,
    taxTotal,
    grossTotal,
    amountPaid,
    amountDue,
    progressPercent,
    taxRateSummary,
  };
}

/**
 * Strictly validates an external gateway checkout URL: requires `https://` only.
 */
export function sanitizeCheckoutUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Returns a reusable `checkout_url` from `invoice.metadata` ONLY when:
 * - Invoice is `OPEN` or `PARTIALLY_PAID` with `amountDue > 0`
 * - `metadata.checkout_url` is a valid `https://` URL
 * - `metadata.checkout_amount` matches the current `amountDue`
 */
export function getReusableInvoiceCheckoutUrl(invoice: Invoice): string | null {
  if (invoice.status !== 'OPEN' && invoice.status !== 'PARTIALLY_PAID') {
    return null;
  }
  const amountDue = Math.max(0, invoice.total_amount - invoice.amount_paid);
  if (amountDue <= 0) return null;

  const meta = invoice.metadata ?? {};
  const checkoutAmount = meta.checkout_amount;
  if (typeof checkoutAmount !== 'number' || Math.round(checkoutAmount) !== amountDue) {
    return null;
  }

  return sanitizeCheckoutUrl(meta.checkout_url);
}

export function getInvoiceStatusMeta(status: InvoiceStatus): { label: string; tone: string } {
  switch (status) {
    case 'PAID':
      return { label: 'Pagada', tone: 'badge-success' };
    case 'PARTIALLY_PAID':
      return { label: 'Pago parcial', tone: 'badge-warning' };
    case 'OPEN':
      return { label: 'Pendiente de pago', tone: 'badge-info' };
    case 'VOID':
      return { label: 'Anulada', tone: 'badge-muted' };
    case 'REFUNDED':
      return { label: 'Reembolsada', tone: 'badge-muted' };
    case 'PARTIALLY_REFUNDED':
      return { label: 'Reembolso parcial', tone: 'badge-warning' };
    case 'UNCOLLECTIBLE':
      return { label: 'Incobrable', tone: 'badge-danger' };
    case 'DRAFT':
    default:
      return { label: 'Borrador', tone: 'badge-muted' };
  }
}

export function getPaymentSourceLabel(source: PaymentSource): string {
  switch (source) {
    case 'GATEWAY':
      return 'Pasarela en línea';
    case 'MANUAL':
      return 'Pago presencial / transferencia';
    case 'VOUCHER':
      return 'Voucher';
    case 'GIFTCARD':
      return 'Gift Card';
    case 'CREDIT':
      return 'Saldo a favor';
    default:
      return source;
  }
}

export function getPaymentStatusLabel(status: PaymentTransactionStatus): string {
  switch (status) {
    case 'APPROVED':
      return 'Aprobado';
    case 'AUTHORIZED':
      return 'Autorizado';
    case 'PENDING':
      return 'Pendiente';
    case 'REJECTED':
      return 'Rechazado';
    case 'CANCELED':
      return 'Cancelado';
    case 'REFUNDED':
      return 'Reembolsado';
    case 'CHARGEBACK':
      return 'Contracargo';
    default:
      return status;
  }
}

export function getBookingStatusMeta(status: BookingStatus): { label: string; tone: string } {
  switch (status) {
    case 'SCHEDULED':
      return { label: 'Confirmada', tone: 'badge-success' };
    case 'COMPLETED':
      return { label: 'Completada', tone: 'badge-success' };
    case 'PENDING':
      return { label: 'Pendiente', tone: 'badge-warning' };
    case 'IN_PROGRESS':
      return { label: 'En atención', tone: 'badge-info' };
    case 'CANCELLED':
      return { label: 'Cancelada', tone: 'badge-muted' };
    case 'NO_SHOW':
      return { label: 'No asistió', tone: 'badge-danger' };
    default:
      return { label: status, tone: 'badge-muted' };
  }
}

export function getSubscriptionStatusMeta(
  status: SubscriptionStatus,
): { label: string; tone: string } {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Activa', tone: 'badge-success' };
    case 'TRIALING':
      return { label: 'Periodo de prueba', tone: 'badge-info' };
    case 'PAST_DUE':
      return { label: 'Pago pendiente', tone: 'badge-warning' };
    case 'PAUSED':
      return { label: 'Pausada', tone: 'badge-muted' };
    case 'CANCELED':
      return { label: 'Cancelada', tone: 'badge-muted' };
    case 'EXPIRED':
      return { label: 'Expirada', tone: 'badge-danger' };
    default:
      return { label: status, tone: 'badge-muted' };
  }
}
