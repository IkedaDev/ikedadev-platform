import { AlertTriangle, CheckCircle2, Clock, Layers } from 'lucide-react';
import type { BillingSummary } from '../../types/api';
import { Select, Skeleton, StatCard } from '../../ui';
import { formatMinorMoney, getRecentMonthOptions } from './billingHelpers';

export interface BillingSummarySectionProps {
  summary: BillingSummary | null;
  loading: boolean;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
}

const MONTH_OPTIONS = getRecentMonthOptions(12);

export function BillingSummarySection({
  summary,
  loading,
  selectedMonth,
  onMonthChange,
}: BillingSummarySectionProps) {
  return (
    <div className="stack-md">
      <div className="row-between row-wrap gap-sm">
        <div className="stack-xs">
          <h2 className="section-title">Resumen financiero por moneda</h2>
          <p className="text-xs text-muted">
            Totales separados estrictamente por divisa para el periodo seleccionado.
          </p>
        </div>
        <div className="billing-month-control">
          <Select
            label="Periodo"
            value={selectedMonth}
            onChange={(e) => onMonthChange(e.target.value)}
          >
            {MONTH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {loading && !summary ? (
        <div className="kpi-grid">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : !summary || summary.currencies.length === 0 ? (
        <div className="billing-currency-block">
          <p className="text-sm text-muted">
            Sin movimientos financieros registrados para el periodo seleccionado ({selectedMonth}).
          </p>
        </div>
      ) : (
        <div className="stack-md">
          {summary.currencies.map((row) => (
            <div key={row.currency} className="billing-currency-block">
              <div className="billing-currency-header">
                <span className="billing-currency-badge">{row.currency}</span>
                <span className="text-xs text-muted">
                  {row.paid_invoices_count} pagadas · {row.partially_paid_invoices_count} abono
                  parcial · {row.open_invoices_count} abiertas
                </span>
              </div>
              <div className="kpi-grid">
                <StatCard
                  label={`Recaudado (${summary.period})`}
                  value={formatMinorMoney(
                    row.collected_in_period,
                    row.currency,
                    row.minor_unit_decimals,
                  )}
                  icon={<CheckCircle2 size={18} />}
                />
                <StatCard
                  label="Pendiente por cobrar"
                  value={formatMinorMoney(row.pending_amount, row.currency, row.minor_unit_decimals)}
                  helper={`${row.open_invoices_count + row.partially_paid_invoices_count} facturas con saldo`}
                  icon={<Clock size={18} />}
                />
                <StatCard
                  label="Vencido"
                  value={formatMinorMoney(row.overdue_amount, row.currency, row.minor_unit_decimals)}
                  helper={`${row.overdue_invoices_count} vencidas`}
                  icon={<AlertTriangle size={18} />}
                />
                <StatCard
                  label="Suscripciones activas"
                  value={String(row.active_subscriptions_count)}
                  helper={
                    row.past_due_subscriptions_count > 0
                      ? `${row.past_due_subscriptions_count} en mora`
                      : 'Al día'
                  }
                  icon={<Layers size={18} />}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
