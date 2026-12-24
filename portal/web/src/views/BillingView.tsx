import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Layers,
  PauseCircle,
  PlayCircle,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { PaymentGatewaysPanel } from '../components/billing/PaymentGatewaysPanel';
import { useTheme } from '../context/ThemeProvider';
import { sanitizeExternalHref } from '../utils/url';
import type {
  AuthUser,
  BillingInterval,
  Client,
  CustomerSubscription,
  GatewayProvider,
  Invoice,
  InvoiceStatus,
  SubscriptionLifecycleEvent,
  SubscriptionPlan,
  SubscriptionStatus,
} from '../types/api';
import {
  Button,
  Checkbox,
  DataTable,
  Input,
  Select,
  StatCard,
  StatusBadge,
  Tabs,
  Textarea,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

type BillingTab = 'invoices' | 'plans' | 'subscriptions' | 'gateways';

const CURRENCY_OPTIONS = [
  { value: 'CLP', label: 'CLP — Peso chileno', decimals: 0 },
  { value: 'USD', label: 'USD — Dólar estadounidense', decimals: 2 },
  { value: 'ARS', label: 'ARS — Peso argentino', decimals: 2 },
  { value: 'EUR', label: 'EUR — Euro', decimals: 2 },
  { value: 'MXN', label: 'MXN — Peso mexicano', decimals: 2 },
];

const INTERVAL_LABELS: Record<BillingInterval, string> = {
  DAY: 'Diario',
  WEEK: 'Semanal',
  MONTH: 'Mensual',
  YEAR: 'Anual',
};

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

function currencyDecimals(code: string): number {
  return CURRENCY_OPTIONS.find((c) => c.value === code.toUpperCase())?.decimals ?? 2;
}

function invoiceStatusMeta(status: InvoiceStatus): { label: string; tone: StatusTone } {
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

function subscriptionStatusMeta(status: SubscriptionStatus): { label: string; tone: StatusTone } {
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

function generateIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

export interface BillingViewProps {
  user: AuthUser;
}

export function BillingView({ user }: BillingViewProps) {
  const perms = usePermissions(user);
  const canWrite = perms.can('billing:write');
  const canRefund = perms.can('billing:refund');
  const canManageGateways = perms.can('billing:gateways:write');
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const { settings } = useTheme();
  const canReadCrm = perms.can('crm:read');
  const crmEnabled = settings.features.crm !== false && canReadCrm;

  const [tab, setTab] = useState<BillingTab>('invoices');
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [subscriptions, setSubscriptions] = useState<CustomerSubscription[]>([]);
  const [expiringEvents, setExpiringEvents] = useState<SubscriptionLifecycleEvent[]>([]);
  const [clients, setClients] = useState<Client[]>([]);

  const [loading, setLoading] = useState(true);
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<string>('');
  const [subStatusFilter, setSubStatusFilter] = useState<string>('');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [processingDue, setProcessingDue] = useState(false);

  const loadBase = useCallback(async () => {
    try {
      const [planList, expList, clientList] = await Promise.all([
        bffClient.listBillingPlans(),
        bffClient.listExpiringSubscriptions(7).catch(() => []),
        crmEnabled
          ? bffClient
              .searchClients({ pagination: { page: 1, limit: 100 } })
              .then((r) => r.data)
              .catch(() => [])
          : Promise.resolve([] as Client[]),
      ]);
      setPlans(planList);
      setExpiringEvents(expList);
      setClients(clientList);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar los datos base.');
      }
    }
  }, [crmEnabled, toast]);

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    try {
      const invRes = await bffClient.listBillingInvoices({
        status: invoiceStatusFilter || undefined,
        limit: 50,
      });
      setInvoices(invRes.data);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las facturas.');
      }
    } finally {
      setLoading(false);
    }
  }, [invoiceStatusFilter, toast]);

  const loadSubscriptions = useCallback(async () => {
    setLoading(true);
    try {
      const subRes = await bffClient.listBillingSubscriptions({
        status: subStatusFilter || undefined,
        limit: 50,
      });
      setSubscriptions(subRes.data);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudieron cargar las suscripciones.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [subStatusFilter, toast]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadBase(), loadInvoices(), loadSubscriptions()]);
  }, [loadBase, loadInvoices, loadSubscriptions]);

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    void loadSubscriptions();
  }, [loadSubscriptions]);

  const planById = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const stats = useMemo(() => {
    const openInvoices = invoices.filter((i) => i.status === 'OPEN').length;
    const paidInvoices = invoices.filter((i) => i.status === 'PAID').length;
    const activeSubs = subscriptions.filter(
      (s) => s.status === 'ACTIVE' || s.status === 'TRIALING',
    ).length;
    const pastDueSubs = subscriptions.filter((s) => s.status === 'PAST_DUE').length;
    return { openInvoices, paidInvoices, activeSubs, pastDueSubs };
  }, [invoices, subscriptions]);

  // ---------------------------------------------------------------------------
  // Drawer: Create Invoice
  // ---------------------------------------------------------------------------
  const openCreateInvoiceDrawer = () => {
    openDrawer({
      title: 'Nuevo cobro / factura',
      subtitle: 'Emite un cobro multi-moneda con snapshot inmutable de ítems.',
      size: 'md',
      content: (
        <CreateInvoiceForm
          clients={clients}
          onClose={() => closeDrawer(true)}
          onCreated={() => {
            closeDrawer(true);
            toast.success('Factura creada correctamente.');
            void loadAll();
          }}
        />
      ),
    });
  };

  // ---------------------------------------------------------------------------
  // Drawer: Checkout Invoice (Mercado Pago / Manual)
  // ---------------------------------------------------------------------------
  const openCheckoutDrawer = (invoice: Invoice) => {
    openDrawer({
      title: `Cobrar ${invoice.invoice_number}`,
      subtitle: `Total: ${formatMinorMoney(invoice.total_amount, invoice.currency, invoice.minor_unit_decimals)}`,
      size: 'sm',
      content: (
        <CheckoutInvoiceForm
          invoice={invoice}
          onClose={() => closeDrawer(true)}
          onCompleted={() => {
            void loadAll();
          }}
        />
      ),
    });
  };

  // ---------------------------------------------------------------------------
  // Drawer: Refund Payment
  // ---------------------------------------------------------------------------
  const openRefundDrawer = () => {
    openDrawer({
      title: 'Emitir reembolso',
      subtitle: 'Reembolso total o parcial por ID de transacción de pago aprobada.',
      size: 'sm',
      content: (
        <RefundPaymentForm
          onClose={() => closeDrawer(true)}
          onRefunded={() => {
            closeDrawer(true);
            toast.success('Reembolso procesado correctamente.');
            void loadAll();
          }}
        />
      ),
    });
  };

  const handleVoidInvoice = async (invoice: Invoice) => {
    const ok = await confirm({
      title: `Anular factura ${invoice.invoice_number}`,
      message: 'La factura pasará a estado Anulada y ya no podrá cobrarse. ¿Deseas continuar?',
      variant: 'danger',
      confirmLabel: 'Anular factura',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    setBusyRowId(invoice.id);
    try {
      await bffClient.voidBillingInvoice(invoice.id);
      toast.success(`Factura ${invoice.invoice_number} anulada.`);
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo anular la factura.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Drawer: Create / Edit Plan
  // ---------------------------------------------------------------------------
  const openPlanDrawer = (plan: SubscriptionPlan | null) => {
    openDrawer({
      title: plan ? `Editar plan "${plan.name}"` : 'Nuevo plan recurrente',
      subtitle: 'Define membresías o ciclos recurrentes (ej. mensual, anual) con días de gracia.',
      size: 'md',
      content: (
        <PlanForm
          initialPlan={plan}
          onClose={() => closeDrawer(true)}
          onSaved={() => {
            closeDrawer(true);
            toast.success(plan ? 'Plan actualizado.' : 'Plan creado correctamente.');
            void loadAll();
          }}
        />
      ),
    });
  };

  const handleDeletePlan = async (plan: SubscriptionPlan) => {
    const ok = await confirm({
      title: `Eliminar plan "${plan.name}"`,
      message: 'El plan se archivará y no podrá asignarse a nuevas suscripciones.',
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    setBusyRowId(plan.id);
    try {
      await bffClient.deleteBillingPlan(plan.id);
      toast.success('Plan eliminado.');
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el plan.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Drawer: Create Subscription & Lifecycle Actions
  // ---------------------------------------------------------------------------
  const openCreateSubscriptionDrawer = () => {
    openDrawer({
      title: 'Nueva suscripción de cliente',
      subtitle: 'Asocia un cliente a un plan recurrente activo.',
      size: 'sm',
      content: (
        <CreateSubscriptionForm
          plans={plans.filter((p) => p.is_active)}
          clients={clients}
          onClose={() => closeDrawer(true)}
          onCreated={() => {
            closeDrawer(true);
            toast.success('Suscripción creada correctamente.');
            void loadAll();
          }}
        />
      ),
    });
  };

  const handlePauseSub = async (sub: CustomerSubscription) => {
    setBusyRowId(sub.id);
    try {
      await bffClient.pauseBillingSubscription(sub.id);
      toast.success(`Suscripción ${sub.subscription_code} pausada.`);
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo pausar la suscripción.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleResumeSub = async (sub: CustomerSubscription) => {
    setBusyRowId(sub.id);
    try {
      await bffClient.resumeBillingSubscription(sub.id);
      toast.success(`Suscripción ${sub.subscription_code} reanudada.`);
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo reanudar la suscripción.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleCancelSub = async (sub: CustomerSubscription) => {
    const ok = await confirm({
      title: `Cancelar suscripción ${sub.subscription_code}`,
      message:
        'La suscripción pasará a estado Cancelada sin eliminar el historial de cobros del cliente. ¿Deseas continuar?',
      variant: 'danger',
      confirmLabel: 'Cancelar suscripción',
      cancelLabel: 'Volver',
    });
    if (!ok) return;
    setBusyRowId(sub.id);
    try {
      await bffClient.cancelBillingSubscription(sub.id, { cancel_at_period_end: false });
      toast.success(`Suscripción ${sub.subscription_code} cancelada.`);
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cancelar la suscripción.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleProcessDue = async () => {
    setProcessingDue(true);
    try {
      const res = await bffClient.processDueBillingSubscriptions();
      toast.success(
        `Evaluadas: ${res.evaluated} · A mora: ${res.moved_to_past_due} · Expiradas: ${res.moved_to_expired} · Canceladas: ${res.moved_to_canceled}`,
        { title: 'Vencimientos procesados' },
      );
      void loadAll();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron evaluar vencimientos.');
      }
    } finally {
      setProcessingDue(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Columns
  // ---------------------------------------------------------------------------
  const invoiceColumns: DataTableColumn<Invoice>[] = [
    {
      key: 'invoice_number',
      header: 'Factura',
      render: (inv) => (
        <div className="stack-xs">
          <strong>{inv.invoice_number}</strong>
          <span className="text-xs text-muted">
            {inv.client_id ? clientById.get(inv.client_id)?.full_name ?? inv.client_id.slice(0, 8) : 'Cobro directo'}
          </span>
        </div>
      ),
    },
    {
      key: 'total',
      header: 'Total',
      render: (inv) => (
        <strong>{formatMinorMoney(inv.total_amount, inv.currency, inv.minor_unit_decimals)}</strong>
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
      key: 'created_at',
      header: 'Emisión',
      render: (inv) => <span className="text-sm text-muted">{formatDateTime(inv.created_at)}</span>,
    },
    {
      key: 'actions',
      header: 'Acciones',
      render: (inv) => (
        <div className="row-xs row-wrap">
          {canWrite && inv.status === 'OPEN' && (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<CreditCard size={13} />}
                onClick={() => openCheckoutDrawer(inv)}
              >
                Cobrar
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Ban size={13} />}
                isLoading={busyRowId === inv.id}
                disabled={busyRowId !== null}
                onClick={() => void handleVoidInvoice(inv)}
                title="Anular factura"
                aria-label={`Anular ${inv.invoice_number}`}
              />
            </>
          )}
        </div>
      ),
    },
  ];

  const planColumns: DataTableColumn<SubscriptionPlan>[] = [
    {
      key: 'name',
      header: 'Plan',
      render: (p) => (
        <div className="stack-xs">
          <strong>{p.name}</strong>
          <code className="platform-slug-code">{p.code}</code>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Precio',
      render: (p) => (
        <span>
          <strong>{formatMinorMoney(p.amount, p.currency, p.minor_unit_decimals)}</strong>{' '}
          <span className="text-xs text-muted">
            / {p.interval_count > 1 ? `${p.interval_count} ` : ''}
            {INTERVAL_LABELS[p.billing_interval]}
          </span>
        </span>
      ),
    },
    {
      key: 'rules',
      header: 'Prueba / Gracia',
      render: (p) => (
        <span className="text-sm text-muted">
          {p.trial_days}d prueba · {p.grace_period_days}d gracia
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      render: (p) => (
        <StatusBadge label={p.is_active ? 'Activo' : 'Inactivo'} tone={p.is_active ? 'emerald' : 'gray'} />
      ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      render: (p) =>
        canWrite ? (
          <div className="row-xs row-wrap">
            <Button size="sm" variant="secondary" onClick={() => openPlanDrawer(p)}>
              Editar
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 size={13} />}
              isLoading={busyRowId === p.id}
              disabled={busyRowId !== null}
              onClick={() => void handleDeletePlan(p)}
              aria-label={`Eliminar ${p.name}`}
              title="Eliminar plan"
            />
          </div>
        ) : null,
    },
  ];

  const subscriptionColumns: DataTableColumn<CustomerSubscription>[] = [
    {
      key: 'code',
      header: 'Suscripción',
      render: (s) => (
        <div className="stack-xs">
          <strong>{s.subscription_code}</strong>
          <span className="text-xs text-muted">
            {clientById.get(s.client_id)?.full_name ?? s.client_id.slice(0, 8)} ·{' '}
            {planById.get(s.plan_id)?.name ?? s.plan_id.slice(0, 8)}
          </span>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Monto',
      render: (s) => (
        <strong>
          {formatMinorMoney(
            Math.max(0, s.amount_snapshot - s.discount_amount_snapshot),
            s.currency,
            s.minor_unit_decimals,
          )}
        </strong>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      render: (s) => {
        const meta = subscriptionStatusMeta(s.status);
        return <StatusBadge label={meta.label} tone={meta.tone} />;
      },
    },
    {
      key: 'period_end',
      header: 'Vencimiento',
      render: (s) => (
        <div className="stack-xs">
          <span className="text-sm">{formatDateTime(s.current_period_end)}</span>
          {s.grace_period_ends_at && (
            <span className="text-xs text-muted">
              Gracia: {formatDateTime(s.grace_period_ends_at)}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      render: (s) =>
        canWrite ? (
          <div className="row-xs row-wrap">
            {s.status === 'ACTIVE' && (
              <Button
                size="sm"
                variant="secondary"
                icon={<PauseCircle size={13} />}
                isLoading={busyRowId === s.id}
                disabled={busyRowId !== null}
                onClick={() => void handlePauseSub(s)}
              >
                Pausar
              </Button>
            )}
            {(s.status === 'PAUSED' || s.status === 'PAST_DUE') && (
              <Button
                size="sm"
                variant="primary"
                icon={<PlayCircle size={13} />}
                isLoading={busyRowId === s.id}
                disabled={busyRowId !== null}
                onClick={() => void handleResumeSub(s)}
              >
                Reanudar
              </Button>
            )}
            {s.status !== 'CANCELED' && s.status !== 'EXPIRED' && (
              <Button
                size="sm"
                variant="ghost"
                icon={<XCircle size={13} />}
                isLoading={busyRowId === s.id}
                disabled={busyRowId !== null}
                onClick={() => void handleCancelSub(s)}
                title="Cancelar suscripción"
                aria-label={`Cancelar ${s.subscription_code}`}
              />
            )}
          </div>
        ) : null,
    },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Cobros y Suscripciones</h1>
          <p className="page-subtitle">
            Administra facturas multi-moneda, enlaces de pago, planes recurrentes y suscripciones de tus clientes.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="secondary"
            icon={<RefreshCw size={14} />}
            onClick={() => void loadAll()}
            disabled={loading}
          >
            Actualizar
          </Button>
          {canRefund && tab === 'invoices' && (
            <Button variant="secondary" icon={<RotateCcw size={14} />} onClick={openRefundDrawer}>
              Reembolsar pago
            </Button>
          )}
          {canWrite && tab === 'invoices' && (
            <Button variant="primary" icon={<Plus size={14} />} onClick={openCreateInvoiceDrawer}>
              Nuevo cobro
            </Button>
          )}
          {canWrite && tab === 'plans' && (
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => openPlanDrawer(null)}>
              Nuevo plan
            </Button>
          )}
          {canWrite && tab === 'subscriptions' && (
            <>
              <Button
                variant="secondary"
                icon={<RefreshCw size={14} />}
                isLoading={processingDue}
                onClick={() => void handleProcessDue()}
              >
                Evaluar vencimientos
              </Button>
              <Button
                variant="primary"
                icon={<Plus size={14} />}
                onClick={openCreateSubscriptionDrawer}
              >
                Nueva suscripción
              </Button>
            </>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="kpi-grid">
        <StatCard
          label="Facturas abiertas"
          value={String(stats.openInvoices)}
          icon={<Receipt size={18} />}
        />
        <StatCard
          label="Facturas pagadas"
          value={String(stats.paidInvoices)}
          icon={<CheckCircle2 size={18} />}
        />
        <StatCard
          label="Suscripciones activas"
          value={String(stats.activeSubs)}
          icon={<Layers size={18} />}
        />
        <StatCard
          label="En mora / por vencer (7d)"
          value={`${stats.pastDueSubs} / ${expiringEvents.length}`}
          icon={<AlertTriangle size={18} />}
        />
      </div>

      {/* Tabs */}
      <Tabs<BillingTab>
        variant="underline"
        ariaLabel="Secciones de cobros"
        value={tab}
        onChange={setTab}
        items={[
          {
            id: 'invoices',
            label: 'Facturas y Cobros',
            icon: <Receipt size={15} />,
            badge: invoices.length,
          },
          {
            id: 'plans',
            label: 'Planes',
            icon: <Layers size={15} />,
            badge: plans.length,
          },
          {
            id: 'subscriptions',
            label: 'Suscripciones',
            icon: <CreditCard size={15} />,
            badge: subscriptions.length,
          },
          {
            id: 'gateways',
            label: 'Pasarelas de Pago',
            icon: <Settings2 size={15} />,
          },
        ]}
      />

      {/* TAB 1: Invoices */}
      {tab === 'invoices' && (
        <div className="stack-md">
          <div className="row-between row-wrap gap-sm">
            <Select
              label="Filtrar por estado"
              value={invoiceStatusFilter}
              onChange={(e) => setInvoiceStatusFilter(e.target.value)}
            >
              <option value="">Todos los estados</option>
              <option value="OPEN">Abierta</option>
              <option value="PAID">Pagada</option>
              <option value="DRAFT">Borrador</option>
              <option value="VOID">Anulada</option>
              <option value="REFUNDED">Reembolsada</option>
              <option value="PARTIALLY_REFUNDED">Reembolso parcial</option>
            </Select>
          </div>

          <DataTable
            columns={invoiceColumns}
            data={invoices}
            rowKey={(i) => i.id}
            isLoading={loading}
            emptyTitle="Sin facturas registradas"
            emptyDescription="Crea tu primer cobro multi-moneda y genera un enlace de pago o registra un pago manual."
            emptyAction={
              canWrite ? (
                <Button variant="primary" icon={<Plus size={14} />} onClick={openCreateInvoiceDrawer}>
                  Crear cobro
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {/* TAB 2: Plans */}
      {tab === 'plans' && (
        <DataTable
          columns={planColumns}
          data={plans}
          rowKey={(p) => p.id}
          isLoading={loading}
          emptyTitle="Sin planes recurrentes"
          emptyDescription="Crea planes de membresía o suscripción mensual/anual para cobrar de forma recurrente."
          emptyAction={
            canWrite ? (
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => openPlanDrawer(null)}>
                Crear plan
              </Button>
            ) : undefined
          }
        />
      )}

      {/* TAB 3: Subscriptions */}
      {tab === 'subscriptions' && (
        <div className="stack-md">
          <div className="row-between row-wrap gap-sm">
            <Select
              label="Filtrar por estado"
              value={subStatusFilter}
              onChange={(e) => setSubStatusFilter(e.target.value)}
            >
              <option value="">Todos los estados</option>
              <option value="TRIALING">En prueba</option>
              <option value="ACTIVE">Activa</option>
              <option value="PAST_DUE">En mora</option>
              <option value="PAUSED">Pausada</option>
              <option value="CANCELED">Cancelada</option>
              <option value="EXPIRED">Expirada</option>
            </Select>
          </div>

          <DataTable
            columns={subscriptionColumns}
            data={subscriptions}
            rowKey={(s) => s.id}
            isLoading={loading}
            emptyTitle="Sin suscripciones de clientes"
            emptyDescription="Asigna un plan recurrente a uno de tus clientes para comenzar a gestionar renovaciones y periodos de gracia."
            emptyAction={
              canWrite ? (
                <Button
                  variant="primary"
                  icon={<Plus size={14} />}
                  onClick={openCreateSubscriptionDrawer}
                >
                  Nueva suscripción
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {/* TAB 4: Payment Gateways */}
      {tab === 'gateways' && (
        <div className="card">
          <PaymentGatewaysPanel mode="tenant" canManage={canManageGateways} />
        </div>
      )}
    </div>
  );
}

// =============================================================================
// Sub-forms (Drawers)
// =============================================================================

function CreateInvoiceForm({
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

function CheckoutInvoiceForm({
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

function RefundPaymentForm({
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

function PlanForm({
  initialPlan,
  onClose,
  onSaved,
}: {
  initialPlan: SubscriptionPlan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [code, setCode] = useState(initialPlan?.code ?? '');
  const [name, setName] = useState(initialPlan?.name ?? '');
  const [description, setDescription] = useState(initialPlan?.description ?? '');
  const [currency, setCurrency] = useState(initialPlan?.currency ?? 'CLP');
  const [amountMajor, setAmountMajor] = useState(() => {
    if (!initialPlan) return '';
    return String(initialPlan.amount / 10 ** Math.max(0, initialPlan.minor_unit_decimals));
  });
  const [interval, setInterval] = useState<BillingInterval>(initialPlan?.billing_interval ?? 'MONTH');
  const [trialDays, setTrialDays] = useState(String(initialPlan?.trial_days ?? 0));
  const [graceDays, setGraceDays] = useState(String(initialPlan?.grace_period_days ?? 3));
  const [isActive, setIsActive] = useState(initialPlan?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || (!initialPlan && !code.trim()) || saving) return;
    const decimals = currencyDecimals(currency);
    const parsed = Number(amountMajor);
    if (!Number.isFinite(parsed) || parsed < 0) {
      toast.error('Ingresa un precio válido.');
      return;
    }
    const amountMinor = Math.round(parsed * 10 ** decimals);

    setSaving(true);
    try {
      if (initialPlan) {
        await bffClient.updateBillingPlan(initialPlan.id, {
          name: name.trim(),
          description: description.trim() || undefined,
          currency,
          amount: amountMinor,
          trial_days: Math.max(0, Math.round(Number(trialDays) || 0)),
          grace_period_days: Math.max(0, Math.round(Number(graceDays) || 0)),
          is_active: isActive,
        });
      } else {
        await bffClient.createBillingPlan({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          description: description.trim() || undefined,
          billing_interval: interval,
          interval_count: 1,
          currency,
          amount: amountMinor,
          trial_days: Math.max(0, Math.round(Number(trialDays) || 0)),
          grace_period_days: Math.max(0, Math.round(Number(graceDays) || 0)),
          is_active: isActive,
        });
      }
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar el plan.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      {!initialPlan && (
        <Input
          label="Código único"
          required
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="GYM-PRO-MENSUAL"
        />
      )}
      <Input
        label="Nombre del plan"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Membresía Full Mensual"
      />
      <div className="form-grid-2">
        <Select label="Moneda" value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {CURRENCY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
        <Input
          label={`Monto (${currency})`}
          type="number"
          min={0}
          step={currencyDecimals(currency) === 0 ? 1 : 0.01}
          required
          value={amountMajor}
          onChange={(e) => setAmountMajor(e.target.value)}
        />
      </div>
      {!initialPlan && (
        <Select
          label="Frecuencia de cobro"
          value={interval}
          onChange={(e) => setInterval(e.target.value as BillingInterval)}
        >
          <option value="DAY">Diario</option>
          <option value="WEEK">Semanal</option>
          <option value="MONTH">Mensual</option>
          <option value="YEAR">Anual</option>
        </Select>
      )}
      <div className="form-grid-2">
        <Input
          label="Días de prueba"
          type="number"
          min={0}
          max={365}
          value={trialDays}
          onChange={(e) => setTrialDays(e.target.value)}
        />
        <Input
          label="Días de gracia ante mora"
          type="number"
          min={0}
          max={90}
          value={graceDays}
          onChange={(e) => setGraceDays(e.target.value)}
        />
      </div>
      <Textarea
        label="Descripción (opcional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)}>
        Plan activo y disponible para nuevas suscripciones
      </Checkbox>
      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          {initialPlan ? 'Guardar cambios' : 'Crear plan'}
        </Button>
      </div>
    </form>
  );
}

function CreateSubscriptionForm({
  plans,
  clients,
  onClose,
  onCreated,
}: {
  plans: SubscriptionPlan[];
  clients: Client[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [provider, setProvider] = useState<GatewayProvider>('MANUAL');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!planId || !clientId || saving) {
      toast.error('Selecciona un plan activo y un cliente.');
      return;
    }
    setSaving(true);
    try {
      await bffClient.createBillingSubscription(
        {
          plan_id: planId,
          client_id: clientId,
          gateway_provider: provider,
        },
        generateIdempotencyKey('sub'),
      );
      onCreated();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear la suscripción.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Select label="Plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
        {plans.length === 0 && <option value="">Sin planes activos</option>}
        {plans.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({formatMinorMoney(p.amount, p.currency, p.minor_unit_decimals)})
          </option>
        ))}
      </Select>

      <Select label="Cliente" value={clientId} onChange={(e) => setClientId(e.target.value)}>
        {clients.length === 0 && <option value="">Sin clientes disponibles</option>}
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.full_name} {c.email ? `(${c.email})` : ''}
          </option>
        ))}
      </Select>

      <Select
        label="Pasarela"
        value={provider}
        onChange={(e) => setProvider(e.target.value as GatewayProvider)}
      >
        <option value="MANUAL">Cobro manual</option>
        <option value="MERCADOPAGO">Mercado Pago</option>
      </Select>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={!planId || !clientId || saving}
        >
          Crear suscripción
        </Button>
      </div>
    </form>
  );
}
