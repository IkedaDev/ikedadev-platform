import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Mail,
  PauseCircle,
  Receipt,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { PlatformBillingTab } from '../components/platform/PlatformBillingTab';
import type {
  InvoiceStatus,
  PlatformBillingInvoiceItem,
  PlatformBillingOverview,
  PlatformBillingOverviewItem,
  PlatformSubscriptionStatus,
  PlatformTenant,
} from '../types/api';
import {
  Button,
  DataTable,
  StatCard,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

type OverviewTab = 'subscriptions' | 'invoices';
type SubFilter = 'ALL' | 'ACTIVE' | 'EXPIRING_SOON' | 'PAST_DUE' | 'SUSPENDED' | 'UNASSIGNED';

const SUB_STATUS_META: Record<PlatformSubscriptionStatus, { label: string; tone: StatusTone }> = {
  TRIALING: { label: 'Prueba', tone: 'blue' },
  ACTIVE: { label: 'Activa', tone: 'emerald' },
  PAST_DUE: { label: 'En mora', tone: 'amber' },
  SUSPENDED: { label: 'Suspendida', tone: 'red' },
  CANCELED: { label: 'Cancelada', tone: 'gray' },
};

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

export function PlatformBillingView() {
  const { openDrawer } = useDrawer();
  const { toast } = useToast();
  const drawerDirtyRef = useRef(false);

  const [overview, setOverview] = useState<PlatformBillingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<OverviewTab>('subscriptions');
  const [statusFilter, setStatusFilter] = useState<SubFilter>('ALL');
  const [search, setSearch] = useState('');
  const [notifyingExpiring, setNotifyingExpiring] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await bffClient.getPlatformBillingOverview();
      setOverview(data);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la facturación SaaS de la plataforma.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const handleNotifyExpiring = async () => {
    if (notifyingExpiring) return;
    setNotifyingExpiring(true);
    try {
      const res = await bffClient.notifyExpiringPlatformSubscriptions({ days_ahead: 7 });
      if (res.matched === 0) {
        toast.info('No hay suscripciones próximas a vencer en los próximos 7 días.');
      } else {
        toast.success(
          `Se procesaron ${res.notified} aviso(s) de próximo vencimiento (idempotente por día).`,
        );
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudieron enviar los avisos de próximo vencimiento.',
        );
      }
    } finally {
      setNotifyingExpiring(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const openTenantBillingDrawer = useCallback(
    (item: PlatformBillingOverviewItem) => {
      drawerDirtyRef.current = false;
      const tenantStub: PlatformTenant = {
        id: item.tenant_id,
        name: item.tenant_name,
        slug: item.tenant_slug,
        status: item.tenant_status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        config: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
      openDrawer({
        title: `Suscripción y Cobro — ${item.tenant_name}`,
        subtitle: `Gestiona el plan SaaS, genera cobros y revisa el historial de ${item.tenant_slug}.`,
        size: 'lg',
        hasUnsavedChanges: () => drawerDirtyRef.current,
        content: (
          <PlatformBillingTab
            tenant={tenantStub}
            onDirtyChange={(dirty) => {
              drawerDirtyRef.current = dirty;
            }}
          />
        ),
      });
    },
    [openDrawer],
  );

  const filteredItems = useMemo(() => {
    const items = overview?.items ?? [];
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (q) {
        const matchesName = item.tenant_name.toLowerCase().includes(q);
        const matchesSlug = item.tenant_slug.toLowerCase().includes(q);
        const matchesPlan = item.subscription?.plan_name.toLowerCase().includes(q) ?? false;
        if (!matchesName && !matchesSlug && !matchesPlan) return false;
      }
      switch (statusFilter) {
        case 'ALL':
          return true;
        case 'ACTIVE':
          return item.subscription?.status === 'ACTIVE';
        case 'EXPIRING_SOON':
          return item.is_expiring_soon;
        case 'PAST_DUE':
          return item.subscription?.status === 'PAST_DUE';
        case 'SUSPENDED':
          return item.subscription?.status === 'SUSPENDED';
        case 'UNASSIGNED':
          return !item.subscription;
      }
    });
  }, [overview?.items, search, statusFilter]);

  const subColumns: DataTableColumn<PlatformBillingOverviewItem>[] = [
    {
      key: 'tenant',
      header: 'Negocio',
      render: (item) => (
        <div className="stack-xs">
          <strong className="text-sm">{item.tenant_name}</strong>
          <code className="text-xs text-muted">{item.tenant_slug}</code>
        </div>
      ),
    },
    {
      key: 'plan',
      header: 'Plan SaaS',
      render: (item) =>
        item.subscription ? (
          <div className="stack-xs">
            <span className="text-sm font-medium">{item.subscription.plan_name}</span>
            <span className="text-xs text-muted">
              {formatMinorMoney(
                item.subscription.amount,
                item.subscription.currency,
                item.subscription.minor_unit_decimals,
              )}{' '}
              · {item.subscription.billing_interval}
            </span>
          </div>
        ) : (
          <span className="text-xs text-muted">Sin suscripción asignada</span>
        ),
    },
    {
      key: 'status',
      header: 'Estado de pago',
      render: (item) => {
        if (!item.subscription) {
          return <StatusBadge label="Sin plan" tone="gray" />;
        }
        const meta = SUB_STATUS_META[item.subscription.status];
        return (
          <div className="row-xs row-wrap">
            <StatusBadge label={meta.label} tone={meta.tone} />
            <StatusBadge
              label={
                item.subscription.billing_mode === 'AUTO_RECURRING'
                  ? 'Débito automático'
                  : 'Por factura'
              }
              tone={item.subscription.billing_mode === 'AUTO_RECURRING' ? 'blue' : 'gray'}
            />
            {item.is_expiring_soon && <StatusBadge label="Por vencer" tone="amber" />}
          </div>
        );
      },
    },
    {
      key: 'period_end',
      header: 'Vigencia hasta',
      render: (item) =>
        item.subscription ? (
          <span className="text-xs">{formatDateTime(item.subscription.current_period_end)}</span>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      align: 'right',
      render: (item) => (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={<CreditCard size={13} />}
          onClick={() => openTenantBillingDrawer(item)}
        >
          {item.subscription ? 'Cobrar / Gestionar' : 'Asignar plan'}
        </Button>
      ),
    },
  ];

  const invoiceColumns: DataTableColumn<PlatformBillingInvoiceItem>[] = [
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
      key: 'tenant',
      header: 'Negocio',
      render: (inv) => (
        <div className="stack-xs">
          <span className="text-sm">{inv.target_tenant_name ?? 'Negocio'}</span>
          {inv.target_tenant_slug && (
            <code className="text-xs text-muted">{inv.target_tenant_slug}</code>
          )}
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
  ];

  const summary = overview?.summary;

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Facturación SaaS de Plataforma</h1>
          <p className="page-subtitle">
            Estado de pago consolidado de todos los negocios e historial exclusivo de cobros SaaS.
          </p>
        </div>
        <div className="row-xs row-wrap">
          <Button
            type="button"
            variant="primary"
            icon={<Mail size={15} />}
            isLoading={notifyingExpiring}
            onClick={() => void handleNotifyExpiring()}
          >
            Avisar próximos vencimientos
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon={<RefreshCw size={15} />}
            isLoading={loading}
            onClick={() => void loadOverview()}
          >
            Actualizar
          </Button>
        </div>
      </div>

      <div className="kpi-grid">
        <StatCard
          label="Suscripciones activas"
          value={summary?.active ?? 0}
          icon={<CheckCircle2 size={18} />}
          helper={
            summary?.auto_recurring
              ? `De ${summary.total_tenants} negocios · ${summary.auto_recurring} con débito automático`
              : `De ${summary?.total_tenants ?? 0} negocios`
          }
          isLoading={loading && !overview}
        />
        <StatCard
          label="Por vencer (7 días)"
          value={summary?.expiring_soon ?? 0}
          icon={<Clock size={18} />}
          helper="Próximas a renovación"
          isLoading={loading && !overview}
        />
        <StatCard
          label="En mora"
          value={summary?.past_due ?? 0}
          icon={<AlertTriangle size={18} />}
          helper="Requieren cobro o seguimiento"
          isLoading={loading && !overview}
        />
        <StatCard
          label="Suspendidas"
          value={summary?.suspended ?? 0}
          icon={<PauseCircle size={18} />}
          helper="Web pausada (sin borrado de datos)"
          isLoading={loading && !overview}
        />
      </div>

      <div className="platform-tabs" role="tablist" aria-label="Vistas de facturación SaaS">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'subscriptions'}
          className={`platform-tab-btn ${tab === 'subscriptions' ? 'is-active' : ''}`}
          onClick={() => setTab('subscriptions')}
        >
          <Building2 size={14} />
          <span>Estado por Negocio ({overview?.items.length ?? 0})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'invoices'}
          className={`platform-tab-btn ${tab === 'invoices' ? 'is-active' : ''}`}
          onClick={() => setTab('invoices')}
        >
          <Receipt size={14} />
          <span>Facturas SaaS ({overview?.invoices.length ?? 0})</span>
        </button>
      </div>

      {tab === 'subscriptions' && (
        <DataTable
          columns={subColumns}
          data={filteredItems}
          rowKey={(item) => item.tenant_id}
          isLoading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Buscar negocio, slug o plan..."
          emptyTitle="Sin negocios para este filtro"
          emptyDescription="Ajusta los filtros de estado o busca otro negocio."
          emptyIcon={<Building2 size={28} />}
          toolbar={
            <div className="row-xs row-wrap" role="group" aria-label="Filtrar por estado SaaS">
              {(
                [
                  { id: 'ALL', label: 'Todos' },
                  { id: 'ACTIVE', label: 'Activas' },
                  { id: 'EXPIRING_SOON', label: 'Por vencer' },
                  { id: 'PAST_DUE', label: 'En mora' },
                  { id: 'SUSPENDED', label: 'Suspendidas' },
                  { id: 'UNASSIGNED', label: 'Sin plan' },
                ] as Array<{ id: SubFilter; label: string }>
              ).map((opt) => (
                <Button
                  key={opt.id}
                  type="button"
                  size="sm"
                  variant={statusFilter === opt.id ? 'primary' : 'secondary'}
                  onClick={() => setStatusFilter(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          }
        />
      )}

      {tab === 'invoices' && (
        <DataTable
          columns={invoiceColumns}
          data={overview?.invoices ?? []}
          rowKey={(inv) => inv.id}
          isLoading={loading}
          emptyTitle="Sin facturas SaaS emitidas"
          emptyDescription="Cuando generes un cobro SaaS o un negocio renueve su plan, la factura aparecerá aquí."
          emptyIcon={<Receipt size={28} />}
        />
      )}
    </div>
  );
}
