import type { BillingInterval, InvoiceStatus, SubscriptionStatus } from '../../types/api';
import type { StatusTone } from '../../ui';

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

export function invoiceStatusMeta(status: InvoiceStatus): { label: string; tone: StatusTone } {
  switch (status) {
    case 'PAID':
      return { label: 'Pagada', tone: 'emerald' };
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

export function generateIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
