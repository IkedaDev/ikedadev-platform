import {
  AlertTriangle,
  CalendarClock,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Receipt,
  RefreshCw,
  Repeat,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { sanitizeExternalHref } from '../utils/url';
import type {
  AuthUser,
  BillingInterval,
  Invoice,
  InvoiceStatus,
  MyPlanResponse,
  PlatformRecurringSetupResult,
  PlatformSubscriptionCheckoutResult,
  PlatformSubscriptionStatus,
} from '../types/api';
import {
  Button,
  DataTable,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useModal,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

const SUB_STATUS_META: Record<PlatformSubscriptionStatus, { label: string; tone: StatusTone }> = {
  TRIALING: { label: 'Periodo de prueba', tone: 'blue' },
  ACTIVE: { label: 'Activa', tone: 'emerald' },
  PAST_DUE: { label: 'Pago pendiente (en mora)', tone: 'amber' },
  SUSPENDED: { label: 'Suspendida por impago', tone: 'red' },
  CANCELED: { label: 'Cancelada', tone: 'gray' },
};

const INTERVAL_LABELS: Record<BillingInterval, string> = {
  DAY: 'Diario',
  WEEK: 'Semanal',
  MONTH: 'Mensual',
  YEAR: 'Anual',
};

function invoiceStatusMeta(status: InvoiceStatus): { label: string; tone: StatusTone } {
  switch (status) {
    case 'PAID':
      return { label: 'Pagada', tone: 'emerald' };
    case 'PARTIALLY_PAID':
      return { label: 'Abono parcial', tone: 'amber' };
    case 'OPEN':
      return { label: 'Pendiente', tone: 'blue' };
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

function formatMinorMoney(amount: number, currency: string, minorUnitDecimals: number): string {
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

function safeCheckoutUrl(metadata: Record<string, unknown> | undefined): string | null {
  const raw = typeof metadata?.checkout_url === 'string' ? metadata.checkout_url.trim() : '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export interface MyPlanViewProps {
  user: AuthUser;
}

export function MyPlanView({ user }: MyPlanViewProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [data, setData] = useState<MyPlanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedGatewayKey, setSelectedGatewayKey] = useState('');
  const [payerEmail, setPayerEmail] = useState(user.email || '');
  const [paying, setPaying] = useState(false);
  const [settingUpRecurring, setSettingUpRecurring] = useState(false);
  const [cancelingRecurring, setCancelingRecurring] = useState(false);
  const [checkoutResult, setCheckoutResult] = useState<PlatformSubscriptionCheckoutResult | null>(
    null,
  );
  const [recurringResult, setRecurringResult] = useState<PlatformRecurringSetupResult | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedRecurringUrl, setCopiedRecurringUrl] = useState(false);

  const loadPlan = useCallback(async () => {
    setLoading(true);
    try {
      const res = await bffClient.getMyPlan();
      setData(res);
      if (res.gateways.length > 0) {
        const preferred = res.gateways.find((g) => g.is_default) ?? res.gateways[0];
        setSelectedGatewayKey(`${preferred.provider}:${preferred.environment ?? 'ANY'}`);
      } else {
        setSelectedGatewayKey('');
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo cargar la información de tu plan.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadPlan();
  }, [loadPlan]);

  const subscription = data?.subscription ?? null;
  const gateways = data?.gateways ?? [];
  const invoices = data?.invoices ?? [];
  const selectedGateway = gateways.find(
    (g) => `${g.provider}:${g.environment ?? 'ANY'}` === selectedGatewayKey,
  );

  const isExpiringSoon = (() => {
    if (!subscription) return false;
    if (subscription.status !== 'ACTIVE' && subscription.status !== 'TRIALING') return false;
    const endMs = Date.parse(subscription.current_period_end);
    const diff = endMs - Date.now();
    return Number.isFinite(diff) && diff >= 0 && diff <= 7 * 24 * 60 * 60 * 1000;
  })();

  const handleRenewCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (!subscription || !selectedGateway || paying) return;

    setPaying(true);
    setCopiedUrl(false);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `my-plan-${crypto.randomUUID()}`
          : `my-plan-${Date.now()}`;

      const result = await bffClient.checkoutMyPlan(
        {
          provider: selectedGateway.provider,
          ...(selectedGateway.environment ? { environment: selectedGateway.environment } : {}),
          ...(payerEmail.trim() ? { payer_email: payerEmail.trim() } : {}),
        },
        idempotencyKey,
      );

      setCheckoutResult(result);
      toast.success(
        'Enlace de pago generado. Completa el pago en la pasarela para extender tu vigencia automáticamente.',
      );
      await loadPlan();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo iniciar el pago.');
      }
    } finally {
      setPaying(false);
    }
  };

  const handleCopyUrl = async (url: string, isRecurring = false) => {
    try {
      await navigator.clipboard.writeText(url);
      if (isRecurring) {
        setCopiedRecurringUrl(true);
      } else {
        setCopiedUrl(true);
      }
      toast.success('Enlace copiado al portapapeles.');
    } catch {
      toast.error('No se pudo copiar automáticamente.');
    }
  };

  const handleSetupRecurring = async () => {
    if (!subscription || !selectedGateway || !selectedGateway.supports_auto_recurring || settingUpRecurring) {
      return;
    }
    setSettingUpRecurring(true);
    setCopiedRecurringUrl(false);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `my-plan-rec-${crypto.randomUUID()}`
          : `my-plan-rec-${Date.now()}`;

      const result = await bffClient.setupMyPlanRecurring(
        {
          provider: selectedGateway.provider,
          ...(selectedGateway.environment ? { environment: selectedGateway.environment } : {}),
          ...(payerEmail.trim() ? { payer_email: payerEmail.trim() } : {}),
        },
        idempotencyKey,
      );

      setRecurringResult(result);
      toast.success(
        'Autorización de débito automático generada. Completa el proceso en la pasarela para activar el cobro automático.',
      );
      await loadPlan();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo iniciar la suscripción recurrente.',
        );
      }
    } finally {
      setSettingUpRecurring(false);
    }
  };

  const handleCancelRecurring = async () => {
    if (!subscription || cancelingRecurring) return;
    const ok = await confirm({
      title: 'Cancelar débito automático',
      message:
        'Se cancelará el cobro automático en la pasarela y tu plan volverá a modalidad por factura manual. Los días ya pagados de tu periodo vigente se conservan intactos.',
      variant: 'danger',
      confirmLabel: 'Cancelar débito automático',
      cancelLabel: 'Mantener activo',
    });
    if (!ok) return;

    setCancelingRecurring(true);
    try {
      await bffClient.cancelMyPlanRecurring();
      setRecurringResult(null);
      toast.success(
        'Débito automático cancelado. Tu plan continúa activo hasta el fin del periodo pagado.',
      );
      await loadPlan();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo cancelar el débito automático.',
        );
      }
    } finally {
      setCancelingRecurring(false);
    }
  };

  const invoiceColumns: DataTableColumn<Invoice>[] = [
    {
      key: 'invoice_number',
      header: 'Factura',
      render: (inv) => (
        <div className="stack-xs">
          <strong className="text-sm">{inv.invoice_number}</strong>
          <span className="text-xs text-muted">{formatDateTime(inv.created_at)}</span>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Monto',
      render: (inv) => (
        <strong className="text-sm">
          {formatMinorMoney(inv.total_amount, inv.currency, inv.minor_unit_decimals)}
        </strong>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      render: (inv) => {
        const meta = invoiceStatusMeta(inv.status);
        return <StatusBadge label={meta.label} tone={meta.tone} />;
      },
    },
    {
      key: 'paid_at',
      header: 'Fecha de pago',
      render: (inv) => (
        <span className="text-xs text-muted">
          {inv.paid_at ? formatDateTime(inv.paid_at) : 'Pendiente'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Acción',
      render: (inv) => {
        if (inv.status !== 'OPEN') {
          return <span className="text-xs text-muted">—</span>;
        }
        const url = sanitizeExternalHref(safeCheckoutUrl(inv.metadata));
        if (!url) {
          return <span className="text-xs text-muted">Sin enlace directo</span>;
        }
        return (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm"
          >
            <ExternalLink size={14} />
            Pagar ahora
          </a>
        );
      },
    },
  ];

  if (loading && !data) {
    return (
      <div className="stack-md">
        <Skeleton variant="line-lg" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Mi Plan y Suscripción</h1>
          <p className="page-subtitle">
            Consulta la vigencia de tu servicio, renueva en línea y revisa tu historial de pagos.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          icon={<RefreshCw size={15} />}
          isLoading={loading}
          onClick={() => void loadPlan()}
        >
          Actualizar
        </Button>
      </div>

      {!subscription ? (
        <EmptyState
          icon={<CreditCard size={28} />}
          title="Aún no tienes un plan SaaS asignado"
          description="Contacta al administrador de plataforma para activar tu suscripción."
        />
      ) : (
        <>
          {(subscription.status === 'PAST_DUE' ||
            subscription.status === 'SUSPENDED' ||
            isExpiringSoon) && (
            <div
              className={`alert-banner ${
                subscription.status === 'SUSPENDED'
                  ? 'alert-banner-danger'
                  : 'alert-banner-warning'
              }`}
              role="alert"
            >
              <AlertTriangle size={16} />
              <div className="alert-banner-body text-sm">
                {subscription.status === 'SUSPENDED'
                  ? 'Tu suscripción está suspendida por impago. Tus datos siguen intactos; al completar el pago tu servicio y sitio web se reactivarán automáticamente.'
                  : subscription.status === 'PAST_DUE'
                    ? 'Tu suscripción tiene un pago pendiente. Completa tu renovación para evitar la suspensión del servicio.'
                    : `Tu periodo actual vence el ${formatDateTime(subscription.current_period_end)}. Si pagas adelantado, los días vigentes se conservarán intactos.`}
              </div>
            </div>
          )}

          {/* Plan summary card */}
          <div className="card stack-md">
            <div className="row-between row-wrap gap-sm">
              <div className="stack-xs">
                <div className="row-xs row-wrap">
                  <CreditCard size={18} />
                  <h2 className="card-title">{subscription.plan_name}</h2>
                  <code className="platform-slug-code">{subscription.plan_code}</code>
                </div>
                <span className="text-sm text-muted">
                  Ciclo {INTERVAL_LABELS[subscription.billing_interval]} ·{' '}
                  {formatMinorMoney(
                    subscription.amount,
                    subscription.currency,
                    subscription.minor_unit_decimals,
                  )}
                </span>
              </div>
              <div className="row-xs row-wrap">
                <StatusBadge
                  label={
                    subscription.billing_mode === 'AUTO_RECURRING'
                      ? 'Débito automático'
                      : 'Cobro por factura'
                  }
                  tone={subscription.billing_mode === 'AUTO_RECURRING' ? 'blue' : 'gray'}
                />
                <StatusBadge
                  label={SUB_STATUS_META[subscription.status].label}
                  tone={SUB_STATUS_META[subscription.status].tone}
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="stack-xs">
                <span className="text-xs text-muted">Vencimiento del periodo actual</span>
                <div className="row-xs">
                  <CalendarClock size={14} />
                  <strong className="text-sm">
                    {formatDateTime(subscription.current_period_end)}
                  </strong>
                </div>
              </div>
              {subscription.grace_period_ends_at && (
                <div className="stack-xs">
                  <span className="text-xs text-muted">Fin periodo de gracia</span>
                  <strong className="text-sm">
                    {formatDateTime(subscription.grace_period_ends_at)}
                  </strong>
                </div>
              )}
            </div>
          </div>

          {/* Active auto-recurring management card */}
          {subscription.billing_mode === 'AUTO_RECURRING' && subscription.status !== 'CANCELED' && (
            <div className="card stack-sm">
              <div className="row-between row-wrap gap-sm">
                <div className="stack-xs">
                  <div className="row-xs">
                    <Repeat size={16} />
                    <h3 className="card-title">Débito automático activo</h3>
                  </div>
                  <p className="text-xs text-muted">
                    Tu suscripción se renovará automáticamente al cierre de cada ciclo mediante{' '}
                    <strong>{subscription.gateway_provider}</strong>. Si lo cancelas, conservarás
                    todos los días ya pagados y podrás renovar por factura cuando lo necesites.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  icon={<XCircle size={14} />}
                  isLoading={cancelingRecurring}
                  onClick={() => void handleCancelRecurring()}
                >
                  Cancelar débito automático
                </Button>
              </div>
            </div>
          )}

          {/* Self-service online renewal */}
          {subscription.status !== 'CANCELED' && (
            <form className="card stack-md" onSubmit={handleRenewCheckout}>
              <div className="row-between row-wrap gap-sm">
                <div className="row-xs">
                  <Receipt size={16} />
                  <h3 className="card-title">Pagar o renovar suscripción</h3>
                </div>
                <StatusBadge
                  label={formatMinorMoney(
                    subscription.amount,
                    subscription.currency,
                    subscription.minor_unit_decimals,
                  )}
                  tone="blue"
                />
              </div>

              {gateways.length === 0 ? (
                <div className="alert-banner alert-banner-info" role="note">
                  <div className="alert-banner-body text-xs">
                    Aún no hay una pasarela online habilitada para {subscription.currency}. Contacta
                    al administrador de plataforma para coordinar el pago.
                  </div>
                </div>
              ) : (
                <>
                  <div className="form-grid-2">
                    <Select
                      label="Pasarela de pago"
                      value={selectedGatewayKey}
                      disabled={paying}
                      onChange={(e) => setSelectedGatewayKey(e.target.value)}
                    >
                      {gateways.map((gw) => {
                        const key = `${gw.provider}:${gw.environment ?? 'ANY'}`;
                        return (
                          <option key={key} value={key}>
                            {gw.display_name}
                          </option>
                        );
                      })}
                    </Select>

                    <Input
                      label="Correo de comprobante (opcional)"
                      type="email"
                      value={payerEmail}
                      disabled={paying}
                      onChange={(e) => setPayerEmail(e.target.value)}
                      placeholder="admin@minegocio.cl"
                    />
                  </div>

                  <div className="row-end row-wrap gap-sm">
                    {subscription.billing_mode !== 'AUTO_RECURRING' &&
                      selectedGateway?.supports_auto_recurring && (
                        <Button
                          type="button"
                          variant="secondary"
                          icon={<Repeat size={15} />}
                          isLoading={settingUpRecurring}
                          disabled={paying || settingUpRecurring}
                          onClick={() => void handleSetupRecurring()}
                        >
                          Activar débito automático
                        </Button>
                      )}
                    <Button
                      type="submit"
                      variant="primary"
                      isLoading={paying}
                      disabled={paying || settingUpRecurring}
                    >
                      Pagar / Renovar este periodo
                    </Button>
                  </div>
                </>
              )}

              {recurringResult?.checkout_url && (
                <div className="platform-credential-row">
                  <div className="min-w-0">
                    <div className="text-xs text-muted">
                      Autorización de débito automático — Enlace listo para confirmar en pasarela
                    </div>
                    <code className="platform-code-value">{recurringResult.checkout_url}</code>
                  </div>
                  <div className="row-xs row-wrap">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={copiedRecurringUrl ? <Check size={14} /> : <Copy size={14} />}
                      onClick={() => void handleCopyUrl(recurringResult.checkout_url ?? '', true)}
                    >
                      {copiedRecurringUrl ? 'Copiado' : 'Copiar'}
                    </Button>
                    {sanitizeExternalHref(recurringResult.checkout_url) && (
                      <a
                        href={sanitizeExternalHref(recurringResult.checkout_url) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-primary btn-sm"
                      >
                        <ExternalLink size={14} />
                        <span>Autorizar débito</span>
                      </a>
                    )}
                  </div>
                </div>
              )}

              {checkoutResult?.transaction.checkout_url && (
                <div className="platform-credential-row">
                  <div className="min-w-0">
                    <div className="text-xs text-muted">
                      Factura {checkoutResult.invoice.invoice_number} — Enlace listo para pagar
                    </div>
                    <code className="platform-code-value">
                      {checkoutResult.transaction.checkout_url}
                    </code>
                  </div>
                  <div className="row-xs row-wrap">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                      onClick={() =>
                        void handleCopyUrl(checkoutResult.transaction.checkout_url ?? '')
                      }
                    >
                      {copiedUrl ? 'Copiado' : 'Copiar'}
                    </Button>
                    {sanitizeExternalHref(checkoutResult.transaction.checkout_url) && (
                      <a
                        href={
                          sanitizeExternalHref(checkoutResult.transaction.checkout_url) ?? undefined
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-primary btn-sm"
                      >
                        <ExternalLink size={14} />
                        <span>Ir a pagar</span>
                      </a>
                    )}
                  </div>
                </div>
              )}
            </form>
          )}

          {/* Tenant's own SaaS invoice history */}
          <div className="stack-sm">
            <h3 className="platform-section-title">Historial de pagos del plan</h3>
            <DataTable
              columns={invoiceColumns}
              data={invoices}
              rowKey={(inv) => inv.id}
              isLoading={loading}
              emptyTitle="Sin facturas registradas"
              emptyDescription="Aquí aparecerán tus comprobantes cada vez que renueves tu suscripción."
              emptyIcon={<Receipt size={26} />}
            />
          </div>
        </>
      )}
    </div>
  );
}
