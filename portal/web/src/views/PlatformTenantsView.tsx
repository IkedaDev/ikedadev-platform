import {
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  CreditCard,
  PauseCircle,
  PlayCircle,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { isPlatformAdminRoles } from '../auth/permissions';
import { useTheme } from '../context/ThemeProvider';
import { PaymentGatewaysPanel } from '../components/billing/PaymentGatewaysPanel';
import { OnboardTenantDrawer } from '../components/platform/OnboardTenantDrawer';
import { OnboardingCredentialsModal } from '../components/platform/OnboardingCredentialsModal';
import {
  MODULE_OPTIONS,
  getTenantBranding,
  getTenantFeatures,
  getTenantLocale,
} from '../components/platform/platformHelpers';
import { PlatformTenantDetailView } from './PlatformTenantDetailView';
import type {
  AuthUser,
  PlatformTenant,
  PlatformTenantsSummary,
} from '../types/api';
import {
  Button,
  DataTable,
  StatCard,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

type StatusFilter = '' | 'ACTIVE' | 'SUSPENDED';

export interface PlatformTenantsViewProps {
  user: AuthUser;
  switchingTenant?: boolean;
  onOperateTenant?: (tenant: PlatformTenant) => void;
  onActiveTenantUpdated?: () => void;
  onManageDirtyChange?: (dirty: boolean) => void;
}

const EMPTY_SUMMARY: PlatformTenantsSummary = {
  total: 0,
  active: 0,
  suspended: 0,
  recent_30d: 0,
};

export function PlatformTenantsView({
  user,
  switchingTenant = false,
  onOperateTenant,
  onActiveTenantUpdated,
  onManageDirtyChange,
}: PlatformTenantsViewProps) {
  const { reloadSettings } = useTheme();
  const { openDrawer, closeDrawer } = useDrawer();
  const { openModal, closeModal, confirm } = useModal();
  const { toast } = useToast();
  const drawerDirtyRef = useRef(false);
  const manageDirtyRef = useRef(false);
  const [selectedTenant, setSelectedTenant] = useState<PlatformTenant | null>(null);
  const isPlatformHomeContext =
    isPlatformAdminRoles(user.roles) && !user.impersonating_tenant;

  const [tenants, setTenants] = useState<PlatformTenant[]>([]);
  const [summary, setSummary] = useState<PlatformTenantsSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadTenants = useCallback(async () => {
    setLoading(true);
    try {
      const res = await bffClient.listPlatformTenants({
        search: debouncedSearch || undefined,
        status: statusFilter,
        page,
        limit: 20,
      });
      setTenants(res.data);
      setSummary(res.summary);
      setTotalPages(Math.max(1, res.pagination.total_pages));
      setTotalItems(res.pagination.total_items);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar los negocios.');
      }
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, statusFilter, page, toast]);

  useEffect(() => {
    void loadTenants();
  }, [loadTenants]);

  const openPlatformGatewaysDrawer = useCallback(() => {
    if (!isPlatformHomeContext) return;
    drawerDirtyRef.current = false;
    openDrawer({
      title: 'Pasarelas de Plataforma',
      subtitle:
        'Configura las credenciales del colector SaaS (ej. Mercado Pago) para cobrar suscripciones a los negocios.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <PaymentGatewaysPanel
          mode="platform"
          canManage
          onDirtyChange={(dirty) => {
            drawerDirtyRef.current = dirty;
          }}
        />
      ),
    });
  }, [isPlatformHomeContext, openDrawer]);

  const openOnboardDrawer = useCallback(() => {
    drawerDirtyRef.current = false;
    openDrawer({
      title: 'Nuevo negocio',
      subtitle: 'Alta rápida de tenant, módulos, branding y credenciales iniciales.',
      size: 'lg',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <OnboardTenantDrawer
          onDirtyChange={(dirty) => {
            drawerDirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer()}
          onCreated={(result, suppliedPassword) => {
            drawerDirtyRef.current = false;
            closeDrawer(true);
            void loadTenants();
            openModal({
              title: 'Credenciales del nuevo negocio',
              size: 'md',
              closeOnBackdrop: false,
              content: (
                <OnboardingCredentialsModal
                  result={result}
                  suppliedPassword={suppliedPassword}
                  onClose={() => closeModal()}
                />
              ),
            });
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, loadTenants, openModal, closeModal]);

  useEffect(() => {
    return () => {
      manageDirtyRef.current = false;
      onManageDirtyChange?.(false);
    };
  }, [onManageDirtyChange]);

  const handleManageDirty = useCallback(
    (dirty: boolean) => {
      manageDirtyRef.current = dirty;
      onManageDirtyChange?.(dirty);
    },
    [onManageDirtyChange],
  );

  const openManageView = useCallback(
    (tenant: PlatformTenant) => {
      handleManageDirty(false);
      setSelectedTenant(tenant);
    },
    [handleManageDirty],
  );

  const handleBackFromManage = useCallback(async () => {
    if (manageDirtyRef.current) {
      const ok = await confirm({
        title: 'Cambios sin guardar',
        message:
          'Tienes cambios sin guardar en la gestión de este negocio. ¿Deseas volver al listado y descartarlos?',
        variant: 'danger',
        confirmLabel: 'Descartar cambios',
        cancelLabel: 'Seguir editando',
      });
      if (!ok) return;
    }
    handleManageDirty(false);
    setSelectedTenant(null);
  }, [confirm, handleManageDirty]);

  const handleToggleStatus = useCallback(
    async (tenant: PlatformTenant) => {
      const isActive = tenant.status === 'ACTIVE';
      const nextStatus = isActive ? 'SUSPENDED' : 'ACTIVE';
      const ok = await confirm({
        title: isActive ? `Suspender "${tenant.name}"` : `Reactivar "${tenant.name}"`,
        message: isActive
          ? 'Los usuarios y API Keys de este negocio perderán acceso temporalmente. ¿Deseas suspenderlo?'
          : 'El negocio volverá a operar normalmente de inmediato. ¿Deseas reactivarlo?',
        variant: isActive ? 'danger' : 'primary',
        confirmLabel: isActive ? 'Suspender' : 'Reactivar',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;

      setBusyRowId(tenant.id);
      try {
        await bffClient.updatePlatformTenant(tenant.id, { status: nextStatus });
        toast.success(
          nextStatus === 'SUSPENDED'
            ? `"${tenant.name}" fue suspendido.`
            : `"${tenant.name}" fue reactivado.`,
        );
        await loadTenants();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo actualizar el estado.');
        }
      } finally {
        setBusyRowId(null);
      }
    },
    [confirm, toast, loadTenants],
  );

  const handleDeleteTenant = useCallback(
    async (tenant: PlatformTenant) => {
      const ok = await confirm({
        title: `Eliminar negocio "${tenant.name}"`,
        message:
          'Se aplicará una baja lógica (soft delete) y el negocio quedará suspendido de forma permanente en el listado. ¿Deseas continuar?',
        variant: 'danger',
        confirmLabel: 'Eliminar negocio',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;

      setBusyRowId(tenant.id);
      try {
        await bffClient.deletePlatformTenant(tenant.id);
        toast.success(`Negocio "${tenant.name}" eliminado correctamente.`);
        await loadTenants();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el negocio.');
        }
      } finally {
        setBusyRowId(null);
      }
    },
    [confirm, toast, loadTenants],
  );

  const columns = useMemo<DataTableColumn<PlatformTenant>[]>(
    () => [
      {
        key: 'name',
        header: 'Negocio',
        sortable: true,
        sortValue: (t) => t.name.toLowerCase(),
        render: (t) => {
          const branding = getTenantBranding(t);
          const homeTenantId = user.home_tenant_id ?? user.tenant_id;
          const isHome =
            Boolean(homeTenantId) && t.id.toLowerCase() === homeTenantId?.toLowerCase();
          const isCurrent =
            Boolean(user.tenant_id) && t.id.toLowerCase() === user.tenant_id?.toLowerCase();
          return (
            <div className="platform-tenant-cell">
              <svg className="platform-swatch" viewBox="0 0 12 12" aria-hidden="true">
                <circle cx="6" cy="6" r="6" fill={branding.primaryColor} />
              </svg>
              <div className="min-w-0">
                <div className="row-xs row-wrap">
                  <button
                    type="button"
                    className="platform-tenant-link"
                    onClick={() => openManageView(t)}
                  >
                    {branding.displayName || t.name}
                  </button>
                  {isHome && <StatusBadge label="Tu negocio" tone="blue" />}
                  {isCurrent && !isHome && <StatusBadge label="Operando aquí" tone="amber" />}
                </div>
                <code className="platform-slug-code">{t.slug}</code>
              </div>
            </div>
          );
        },
      },
      {
        key: 'status',
        header: 'Estado',
        sortable: true,
        sortValue: (t) => t.status,
        render: (t) => (
          <StatusBadge
            label={t.status === 'ACTIVE' ? 'Activo' : 'Suspendido'}
            tone={t.status === 'ACTIVE' ? 'emerald' : 'red'}
          />
        ),
      },
      {
        key: 'modules',
        header: 'Módulos activos',
        render: (t) => {
          const feats = getTenantFeatures(t);
          const enabled = MODULE_OPTIONS.filter((m) => feats[m.key]);
          return (
            <div className="platform-module-chips">
              {enabled.length === 0 ? (
                <span className="text-xs text-muted">Sin módulos</span>
              ) : (
                enabled.map((m) => (
                  <span key={m.key} className="platform-module-chip">
                    {m.shortLabel}
                  </span>
                ))
              )}
            </div>
          );
        },
      },
      {
        key: 'locale',
        header: 'Moneda / Zona',
        hideOnMobile: true,
        render: (t) => {
          const locale = getTenantLocale(t);
          return (
            <div className="stack-xs">
              <span className="text-sm">{locale.currency}</span>
              <span className="text-xs text-muted">{locale.timezone}</span>
            </div>
          );
        },
      },
      {
        key: 'created_at',
        header: 'Creación',
        hideOnMobile: true,
        sortable: true,
        sortValue: (t) => t.created_at,
        render: (t) => <span className="text-sm text-muted">{formatDateTime(t.created_at)}</span>,
      },
      {
        key: 'actions',
        header: 'Acciones',
        align: 'right',
        render: (t) => {
          const homeTenantId = user.home_tenant_id ?? user.tenant_id;
          const isOwn =
            (Boolean(homeTenantId) && t.id.toLowerCase() === homeTenantId?.toLowerCase()) ||
            (Boolean(user.tenant_id) && t.id.toLowerCase() === user.tenant_id?.toLowerCase());
          const isCurrent =
            Boolean(user.tenant_id) && t.id.toLowerCase() === user.tenant_id?.toLowerCase();
          const isBusy = busyRowId === t.id;
          const isActive = t.status === 'ACTIVE';

          return (
            <div className="table-actions-cell">
              {onOperateTenant && isActive && !isCurrent && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<ArrowRightLeft size={14} />}
                  disabled={switchingTenant || busyRowId !== null}
                  isLoading={switchingTenant}
                  onClick={() => onOperateTenant(t)}
                  title={`Operar dentro de ${t.name}`}
                >
                  Operar
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Settings2 size={14} />}
                disabled={busyRowId !== null}
                onClick={() => openManageView(t)}
              >
                Gestionar
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={isActive ? <PauseCircle size={15} /> : <PlayCircle size={15} />}
                disabled={isOwn || busyRowId !== null}
                isLoading={isBusy}
                onClick={() => void handleToggleStatus(t)}
                title={
                  isOwn
                    ? 'No puedes suspender tu negocio activo'
                    : isActive
                      ? 'Suspender negocio'
                      : 'Reactivar negocio'
                }
                aria-label={isActive ? `Suspender ${t.name}` : `Reactivar ${t.name}`}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="table-action-danger"
                icon={<Trash2 size={15} />}
                disabled={isOwn || busyRowId !== null}
                isLoading={isBusy}
                onClick={() => void handleDeleteTenant(t)}
                title={isOwn ? 'No puedes eliminar tu negocio activo' : 'Eliminar negocio'}
                aria-label={`Eliminar ${t.name}`}
              />
            </div>
          );
        },
      },
    ],
    [
      user.tenant_id,
      user.home_tenant_id,
      busyRowId,
      switchingTenant,
      onOperateTenant,
      openManageView,
      handleToggleStatus,
      handleDeleteTenant,
    ],
  );

  if (selectedTenant) {
    return (
      <PlatformTenantDetailView
        key={selectedTenant.id}
        tenant={selectedTenant}
        currentUserTenantId={user.tenant_id}
        homeTenantId={user.home_tenant_id ?? user.tenant_id}
        switchingTenant={switchingTenant}
        onOperateTenant={onOperateTenant}
        onDirtyChange={handleManageDirty}
        onTenantUpdated={(updated) => {
          setSelectedTenant(updated);
          setTenants((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
          void loadTenants();
          if (user.tenant_id && updated.id.toLowerCase() === user.tenant_id.toLowerCase()) {
            void reloadSettings({ allowUnauthenticated: false });
            onActiveTenantUpdated?.();
          }
        }}
        onBack={() => {
          void handleBackFromManage();
        }}
      />
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Negocios de la Plataforma</h1>
          <p className="page-subtitle">
            Administra el alta, módulos, branding, usuarios y llaves de todos los tenants.
          </p>
        </div>
        <div className="row-xs row-wrap">
          {isPlatformHomeContext && (
            <Button
              variant="secondary"
              icon={<CreditCard size={15} />}
              onClick={openPlatformGatewaysDrawer}
            >
              Pasarelas de Plataforma
            </Button>
          )}
          <Button variant="primary" icon={<Plus size={16} />} onClick={openOnboardDrawer}>
            Nuevo negocio
          </Button>
        </div>
      </div>

      {/* Global KPI Cards */}
      <div className="kpi-grid">
        <StatCard
          label="Total de negocios"
          value={summary.total}
          icon={<Building2 size={18} />}
          helper="Registrados en la plataforma"
          isLoading={loading && tenants.length === 0}
        />
        <StatCard
          label="Activos"
          value={summary.active}
          icon={<CheckCircle2 size={18} />}
          helper="Operando normalmente"
          isLoading={loading && tenants.length === 0}
        />
        <StatCard
          label="Suspendidos"
          value={summary.suspended}
          icon={<PauseCircle size={18} />}
          helper="Acceso temporalmente bloqueado"
          isLoading={loading && tenants.length === 0}
        />
        <StatCard
          label="Nuevos (30 días)"
          value={summary.recent_30d}
          icon={<Sparkles size={18} />}
          helper="Altas recientes"
          isLoading={loading && tenants.length === 0}
        />
      </div>

      {/* Main DataTable */}
      <DataTable
        columns={columns}
        data={tenants}
        rowKey={(t) => t.id}
        isLoading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Buscar por nombre o slug..."
        page={page}
        totalPages={totalPages}
        total={totalItems}
        onPageChange={setPage}
        emptyTitle="No se encontraron negocios"
        emptyDescription="Crea tu primer negocio o ajusta los filtros de búsqueda."
        emptyIcon={<Building2 size={32} />}
        emptyAction={
          <Button variant="primary" icon={<Plus size={15} />} onClick={openOnboardDrawer}>
            Nuevo negocio
          </Button>
        }
        toolbar={
          <div className="row-xs row-wrap" role="group" aria-label="Filtrar por estado">
            {(
              [
                { id: '', label: 'Todos' },
                { id: 'ACTIVE', label: 'Activos' },
                { id: 'SUSPENDED', label: 'Suspendidos' },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((opt) => (
              <Button
                key={opt.id || 'all'}
                type="button"
                size="sm"
                variant={statusFilter === opt.id ? 'primary' : 'secondary'}
                onClick={() => {
                  setStatusFilter(opt.id);
                  setPage(1);
                }}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        }
      />
    </div>
  );
}
