import {
  Calculator,
  Clock,
  Edit3,
  Globe,
  History,
  Plus,
  Tag,
  Trash2,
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
import { usePublishStatus } from '../context/PublishStatusProvider';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
  Criteria,
  Offer,
  OfferType,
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

export function OffersView({ user, health }: OffersViewProps) {
  const { settings } = useTheme();
  const { can } = usePermissions(user);
  const { notifyContentMutated } = usePublishStatus();
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const formDirtyRef = useRef(false);

  const canWrite = can('offers:write');
  const canRedeem = can('offers:redeem');
  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(settings.features, health),
    [settings.features, health],
  );
  const catalogAvailable = effectiveFeatures.catalog && can('catalog:read');
  const crmAvailable = effectiveFeatures.crm && can('crm:read');
  const hasBookingsOrEvents = effectiveFeatures.bookings || effectiveFeatures.events;

  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | OfferType>('ALL');
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  const refreshWebhooksAfterMutation = notifyContentMutated;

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
      </div>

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
    </div>
  );
}
