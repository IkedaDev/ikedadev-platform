import {
  Calculator,
  Clock,
  Edit3,
  Globe,
  History,
  Plus,
  Tag,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { OfferDrawerForm } from '../components/offers/OfferDrawerForm';
import { OfferRedemptionsDrawer } from '../components/offers/OfferRedemptionsDrawer';
import { OfferSimulatorDrawer } from '../components/offers/OfferSimulatorDrawer';
import {
  formatOfferDiscount,
  formatOfferValidityStatus,
  formatScheduleSummary,
} from '../components/offers/offerFormatters';
import { DeployHooksPanel } from '../components/shared/DeployHooksPanel';
import { PendingPublishBanner } from '../components/shared/PendingPublishBanner';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
  Criteria,
  Offer,
  OfferType,
  PublishWebhook,
} from '../types/api';
import {
  Button,
  DataTable,
  Select,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

export interface OffersViewProps {
  user: AuthUser;
  health: BffHealth | null;
}

type OffersTab = 'offers' | 'webhooks';

export function OffersView({ user, health }: OffersViewProps) {
  const { settings } = useTheme();
  const { can } = usePermissions(user);
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const formDirtyRef = useRef(false);
  const webhookRetryTimersRef = useRef<number[]>([]);

  const canWrite = can('offers:write');
  const canRedeem = can('offers:redeem');
  const canReadWebhooks = can('offers:webhooks:read');
  const canWriteWebhooks = can('offers:webhooks:write');
  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(settings.features, health),
    [settings.features, health],
  );
  const catalogAvailable = effectiveFeatures.catalog && can('catalog:read');
  const crmAvailable = effectiveFeatures.crm && can('crm:read');
  const hasBookingsOrEvents = effectiveFeatures.bookings || effectiveFeatures.events;

  const [activeTab, setActiveTab] = useState<OffersTab>('offers');
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | OfferType>('ALL');
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  const clearWebhookRetryTimers = useCallback(() => {
    for (const timerId of webhookRetryTimersRef.current) {
      window.clearTimeout(timerId);
    }
    webhookRetryTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearWebhookRetryTimers();
  }, [clearWebhookRetryTimers]);

  const loadWebhooks = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!canReadWebhooks) return;
      if (!opts?.silent) setWebhooksLoading(true);
      try {
        const data = await bffClient.listOfferWebhooks();
        setWebhooks(data);
      } catch {
        // non-blocking; global toast handles unexpected errors
      } finally {
        if (!opts?.silent) setWebhooksLoading(false);
      }
    },
    [canReadWebhooks],
  );

  const refreshWebhooksAfterMutation = useCallback(() => {
    if (!canReadWebhooks) return;
    clearWebhookRetryTimers();
    void loadWebhooks({ silent: true });
    // Async Rust webhook dispatch runs in tokio::spawn; re-poll shortly to reflect pending count
    const timerId = window.setTimeout(() => {
      void loadWebhooks({ silent: true });
    }, 500);
    webhookRetryTimersRef.current.push(timerId);
  }, [canReadWebhooks, clearWebhookRetryTimers, loadWebhooks]);

  useEffect(() => {
    if (canReadWebhooks) {
      void loadWebhooks();
    } else {
      setWebhooks([]);
      if (activeTab === 'webhooks') {
        setActiveTab('offers');
      }
    }
  }, [canReadWebhooks, loadWebhooks, activeTab]);

  const loadOffers = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      try {
        const andRules: Array<Record<string, unknown>> = [];
        if (typeFilter !== 'ALL') {
          andRules.push({ field: 'offer_type', operator: 'eq', value: typeFilter });
        }
        if (activeFilter !== 'ALL') {
          andRules.push({
            field: 'is_active',
            operator: 'eq',
            value: activeFilter === 'ACTIVE',
          });
        }
        const trimmedSearch = search.trim();
        if (trimmedSearch) {
          andRules.push({
            or: [
              { field: 'name', operator: 'contains', value: trimmedSearch },
              { field: 'code', operator: 'contains', value: trimmedSearch.toUpperCase() },
            ],
          });
        }

        const criteria: Criteria = {
          ...(andRules.length > 0 ? { filter: { and: andRules } } : {}),
          orderBy: [
            { field: 'priority', direction: 'desc' },
            { field: 'created_at', direction: 'desc' },
          ],
          pagination: { page: targetPage, limit: 20 },
        };

        const res = await bffClient.searchOffers(criteria);
        setOffers(res.data);
        setPage(res.pagination.page);
        setTotalPages(Math.max(1, res.pagination.total_pages));
        setTotal(res.pagination.total_items);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error('No se pudieron cargar las ofertas.');
        }
      } finally {
        setLoading(false);
      }
    },
    [page, typeFilter, activeFilter, search, toast],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadOffers(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [typeFilter, activeFilter, search, loadOffers]);

  const openCreateOrEditDrawer = (existing?: Offer) => {
    formDirtyRef.current = false;
    openDrawer({
      title: existing ? `Editar oferta: ${existing.name}` : 'Nueva oferta o cupón',
      subtitle: existing
        ? 'Actualiza descuento, vigencia, alcances y horarios Happy Hour.'
        : 'Crea una promoción automática o un cupón con código.',
      size: 'lg',
      hasUnsavedChanges: () => formDirtyRef.current,
      content: (
        <OfferDrawerForm
          initial={existing ?? null}
          defaultCurrency={settings.locale.currency || 'CLP'}
          defaultTimezone={settings.locale.timezone || 'America/Santiago'}
          catalogAvailable={catalogAvailable}
          hasBookingsOrEvents={hasBookingsOrEvents}
          onDirtyChange={(dirty) => {
            formDirtyRef.current = dirty;
          }}
          onSaved={() => {
            formDirtyRef.current = false;
            closeDrawer(true);
            void loadOffers(existing ? page : 1);
            refreshWebhooksAfterMutation();
          }}
          onCancel={() => closeDrawer()}
        />
      ),
    });
  };

  const openRedemptionsDrawer = (offer: Offer) => {
    openDrawer({
      title: 'Historial de canjes',
      subtitle: offer.name,
      size: 'md',
      content: (
        <OfferRedemptionsDrawer
          offer={offer}
          canRedeem={canRedeem}
          billingActive={effectiveFeatures.billing}
          bookingsActive={effectiveFeatures.bookings}
        />
      ),
    });
  };

  const openSimulatorDrawer = () => {
    openDrawer({
      title: 'Simular descuento',
      subtitle: 'Prueba combinaciones de promociones, cupones y horarios Happy Hour sin afectar cupos.',
      size: 'lg',
      content: (
        <OfferSimulatorDrawer
          defaultCurrency={settings.locale.currency || 'CLP'}
          catalogAvailable={catalogAvailable}
          crmAvailable={crmAvailable}
          hasBookingsOrEvents={hasBookingsOrEvents}
        />
      ),
    });
  };

  const handleDelete = async (offer: Offer) => {
    if (!canWrite || busyRowId) return;
    const ok = await confirm({
      title: 'Eliminar oferta',
      message: `¿Seguro que deseas eliminar "${offer.name}"? El historial de canjes previos se conservará.`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyRowId(offer.id);
    try {
      await bffClient.deleteOffer(offer.id);
      toast.success('Oferta eliminada correctamente.');
      void loadOffers(page);
      if (offer.offer_type === 'PROMOTION' && offer.is_public) {
        refreshWebhooksAfterMutation();
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error('No se pudo eliminar la oferta.');
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const columns: DataTableColumn<Offer>[] = [
    {
      key: 'name',
      header: 'Oferta',
      render: (row) => (
        <div className="stack-xs min-w-0">
          <div className="row-xs row-wrap">
            <span className="font-semibold text-sm">{row.name}</span>
            {row.code && <span className="offer-code-chip">{row.code}</span>}
          </div>
          <div className="row-xs row-wrap">
            <StatusBadge
              label={row.offer_type === 'COUPON' ? 'Cupón' : 'Promoción'}
              tone={row.offer_type === 'COUPON' ? 'blue' : 'emerald'}
            />
            {row.conditions?.schedule && (
              <span className="offer-meta-tag" title="Restricción horaria Happy Hour">
                <Clock size={12} />
                <span>{formatScheduleSummary(row.conditions.schedule)}</span>
              </span>
            )}
            {row.is_public && (
              <span className="offer-meta-tag" title="Visible en sitio web público">
                <Globe size={12} />
                <span>Pública</span>
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'discount',
      header: 'Descuento',
      mobileLabel: 'Descuento',
      render: (row) => (
        <div className="stack-xs">
          <span className="font-semibold text-sm">
            {formatOfferDiscount(
              row.discount_type,
              row.discount_value,
              row.currency,
              row.max_discount_amount,
            )}
          </span>
          <span className="text-xs text-muted">
            Prioridad {row.priority}
            {row.is_stackable ? ' · Acumulable' : ''}
          </span>
        </div>
      ),
    },
    {
      key: 'validity',
      header: 'Vigencia',
      mobileLabel: 'Vigencia',
      hideOnMobile: true,
      render: (row) => (
        <div className="stack-xs text-xs text-muted">
          <span>Desde: {formatDateTime(row.starts_at)}</span>
          <span>{row.ends_at ? `Hasta: ${formatDateTime(row.ends_at)}` : 'Sin fecha límite'}</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      mobileLabel: 'Estado',
      render: (row) => {
        const st = formatOfferValidityStatus(row);
        return <StatusBadge label={st.label} tone={st.tone} />;
      },
    },
    {
      key: 'actions',
      header: 'Acciones',
      align: 'right',
      render: (row) => (
        <div className="row-end row-xs row-wrap">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<History size={14} />}
            onClick={() => openRedemptionsDrawer(row)}
            title="Ver historial de canjes"
            aria-label={`Ver canjes de ${row.name}`}
          />
          {canWrite && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={<Edit3 size={14} />}
                onClick={() => openCreateOrEditDrawer(row)}
                title="Editar oferta"
                aria-label={`Editar ${row.name}`}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={<Trash2 size={14} />}
                isLoading={busyRowId === row.id}
                disabled={Boolean(busyRowId)}
                onClick={() => handleDelete(row)}
                title="Eliminar oferta"
                aria-label={`Eliminar ${row.name}`}
              />
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Ofertas y Cupones</h1>
          <p className="page-subtitle">
            Administra promociones automáticas, códigos promocionales y horarios Happy Hour.
          </p>
        </div>
        {activeTab === 'offers' && (
          <div className="page-actions row-wrap">
            <Button
              type="button"
              variant="secondary"
              icon={<Calculator size={16} />}
              onClick={openSimulatorDrawer}
            >
              Simular descuento
            </Button>
            {canWrite && (
              <Button
                type="button"
                variant="primary"
                icon={<Plus size={16} />}
                onClick={() => openCreateOrEditDrawer()}
              >
                Nueva oferta
              </Button>
            )}
          </div>
        )}
      </div>

      {activeTab !== 'webhooks' && canReadWebhooks && canWriteWebhooks && (
        <PendingPublishBanner
          webhooks={webhooks}
          canPublish={canWriteWebhooks}
          onFlushAll={() => bffClient.flushOfferWebhooks()}
          onFlushed={() => void loadWebhooks()}
          scopeLabel="de ofertas públicas"
        />
      )}

      {canReadWebhooks && (
        <div className="content-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'offers'}
            className={`content-tab ${activeTab === 'offers' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('offers')}
          >
            <Tag size={15} />
            <span>Ofertas y Cupones ({total})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'webhooks'}
            className={`content-tab ${activeTab === 'webhooks' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('webhooks')}
          >
            <Webhook size={15} />
            <span>Deploy Hooks (SSG)</span>
          </button>
        </div>
      )}

      {activeTab === 'offers' && (
        <DataTable
          columns={columns}
          data={offers}
          rowKey={(row) => row.id}
          isLoading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Buscar por nombre o código…"
          page={page}
          totalPages={totalPages}
          total={total}
          onPageChange={(nextPage) => {
            setPage(nextPage);
            void loadOffers(nextPage);
          }}
          emptyIcon={<Tag size={28} />}
          emptyTitle="Sin ofertas configuradas"
          emptyDescription="Crea tu primera promoción automática, cupón de descuento o campaña Happy Hour."
          emptyAction={
            canWrite ? (
              <Button
                type="button"
                variant="primary"
                icon={<Plus size={16} />}
                onClick={() => openCreateOrEditDrawer()}
              >
                Crear primera oferta
              </Button>
            ) : undefined
          }
          toolbar={
            <div className="row-sm row-wrap">
              <Select
                aria-label="Filtrar por tipo"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'ALL' | OfferType)}
              >
                <option value="ALL">Todos los tipos</option>
                <option value="PROMOTION">Promociones</option>
                <option value="COUPON">Cupones</option>
              </Select>
              <Select
                aria-label="Filtrar por estado"
                value={activeFilter}
                onChange={(e) =>
                  setActiveFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')
                }
              >
                <option value="ALL">Todos los estados</option>
                <option value="ACTIVE">Activas</option>
                <option value="INACTIVE">Inactivas</option>
              </Select>
            </div>
          }
        />
      )}

      {activeTab === 'webhooks' && canReadWebhooks && (
        <DeployHooksPanel
          title="Deploy Hooks de Ofertas (SSG)"
          subtitle="Reconstruye tu sitio web automáticamente cuando creas, editas o eliminas promociones públicas. Los cupones privados no disparan despliegues."
          scopeLabel="de ofertas públicas"
          availableEvents={['offer.created', 'offer.updated', 'offer.deleted']}
          webhooks={webhooks}
          loading={webhooksLoading}
          canWrite={canWriteWebhooks}
          onRefresh={() => void loadWebhooks()}
          onCreate={(payload) => bffClient.createOfferWebhook(payload)}
          onUpdate={(id, payload) => bffClient.updateOfferWebhook(id, payload)}
          onDelete={(id) => bffClient.deleteOfferWebhook(id)}
          onTest={(id) => bffClient.testOfferWebhook(id)}
          onFlushAll={() => bffClient.flushOfferWebhooks()}
          onFlushOne={(id) => bffClient.flushOfferWebhook(id)}
        />
      )}
    </div>
  );
}
