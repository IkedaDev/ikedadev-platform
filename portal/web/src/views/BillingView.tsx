import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CreditCard,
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
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import {
  CheckoutInvoiceForm,
  CreateInvoiceForm,
  RefundPaymentForm,
} from '../components/billing/InvoiceDrawers';
import { PaymentGatewaysPanel } from '../components/billing/PaymentGatewaysPanel';
import { CreateSubscriptionForm, PlanForm } from '../components/billing/SubscriptionDrawers';
import {
  INTERVAL_LABELS,
  formatMinorMoney,
  invoiceStatusMeta,
  subscriptionStatusMeta,
} from '../components/billing/billingHelpers';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  Client,
  CustomerSubscription,
  Invoice,
  SubscriptionLifecycleEvent,
  SubscriptionPlan,
} from '../types/api';
import {
  Button,
  DataTable,
  Select,
  StatCard,
  StatusBadge,
  Tabs,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

type BillingTab = 'invoices' | 'plans' | 'subscriptions' | 'gateways';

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
