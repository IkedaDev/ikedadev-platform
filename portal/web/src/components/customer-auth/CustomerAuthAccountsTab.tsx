import {
  KeyRound,
  Link2,
  Link2Off,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { EffectiveFeatures, Permission } from '../../auth/permissions';
import type { CustomerAccountView } from '../../types/api';
import {
  Button,
  DataTable,
  Input,
  Select,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../../ui';
import { CreateCustomerAccountDrawer } from './CreateCustomerAccountDrawer';
import { resolveCustomerAuthUiCapabilities } from './customerAuthVisibility';

export interface CustomerAuthAccountsTabProps {
  canWrite: boolean;
  effectiveFeatures: Pick<EffectiveFeatures, 'customer_auth' | 'notifications' | 'crm'>;
  can: (permission: Permission) => boolean;
  allowedOrigins: readonly string[];
  passwordEnabled: boolean;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatProviderBadge(provider: string): string {
  switch (provider.toLowerCase()) {
    case 'google':
      return 'Google';
    case 'facebook':
      return 'Facebook';
    default:
      return provider;
  }
}

interface LinkCrmFormProps {
  account: CustomerAccountView;
  onSuccess: (updated: CustomerAccountView) => void;
  onCancel: () => void;
}

function LinkCrmClientModalForm({ account, onSuccess, onCancel }: LinkCrmFormProps) {
  const { toast } = useToast();
  const [crmId, setCrmId] = useState(account.crm_client_id ?? '');
  const [saving, setSaving] = useState(false);

  const trimmed = crmId.trim();
  const isInvalid = trimmed.length > 0 && !UUID_REGEX.test(trimmed);

  const handleSubmit = async () => {
    if (saving || isInvalid) return;
    setSaving(true);
    try {
      const updated = await bffClient.updateCustomerAuthAccount(account.id, {
        crm_client_id: trimmed.length > 0 ? trimmed : null,
      });
      toast.success(
        trimmed.length > 0
          ? 'Cuenta vinculada correctamente a la ficha de CRM.'
          : 'Vínculo con la ficha de CRM eliminado.',
      );
      onSuccess(updated);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo actualizar el vínculo con CRM.',
        );
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-md">
      <p className="text-sm text-muted">
        Asocia la cuenta B2C <strong>{account.email}</strong> con el UUID de un cliente en tu CRM
        (déjalo vacío para desvincular).
      </p>
      <Input
        label="UUID de ficha en CRM"
        placeholder="Ej: 11111111-1111-4111-8111-111111111111"
        value={crmId}
        error={isInvalid ? 'Ingresa un UUID válido o deja el campo vacío para desvincular.' : undefined}
        disabled={saving}
        onChange={(e) => setCrmId(e.target.value)}
      />
      <div className="row-end row-wrap">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant="primary"
          isLoading={saving}
          disabled={isInvalid}
          onClick={() => void handleSubmit()}
        >
          {trimmed.length > 0 ? 'Guardar vínculo' : 'Desvincular CRM'}
        </Button>
      </div>
    </div>
  );
}

export function CustomerAuthAccountsTab({
  canWrite,
  effectiveFeatures,
  can,
  allowedOrigins,
  passwordEnabled,
}: CustomerAuthAccountsTabProps) {
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm, openModal, closeModal } = useModal();
  const { toast } = useToast();

  const caps = useMemo(
    () =>
      resolveCustomerAuthUiCapabilities({
        effectiveFeatures,
        can,
        allowedOrigins,
        passwordEnabled,
      }),
    [effectiveFeatures, can, allowedOrigins, passwordEnabled],
  );
  const canCreate = canWrite && caps.canCreateCustomerAccount;

  const [accounts, setAccounts] = useState<CustomerAccountView[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void bffClient
      .listCustomerAuthAccounts(
        {
          q: debouncedSearch || undefined,
          is_active:
            statusFilter === 'all' ? undefined : statusFilter === 'active' ? true : false,
          page,
          limit: 20,
        },
        controller.signal,
      )
      .then((res) => {
        setAccounts(res.data ?? []);
        setTotalPages(Math.max(1, res.pagination?.total_pages ?? 1));
        setTotalItems(res.pagination?.total_items ?? res.data?.length ?? 0);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudieron cargar las cuentas de clientes.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [debouncedSearch, statusFilter, page, reloadNonce, toast]);

  const handleToggleActive = useCallback(
    async (account: CustomerAccountView) => {
      if (!canWrite || busyRowId) return;
      const nextActive = !account.is_active;
      const ok = await confirm({
        title: nextActive ? 'Reactivar cuenta de cliente' : 'Suspender cuenta de cliente',
        message: nextActive
          ? `¿Deseas reactivar la cuenta de ${account.email}? Podrá iniciar sesión nuevamente.`
          : `¿Deseas suspender la cuenta de ${account.email}? No podrá iniciar sesión hasta que la reactives.`,
        variant: nextActive ? 'primary' : 'danger',
        confirmLabel: nextActive ? 'Reactivar' : 'Suspender',
      });
      if (!ok) return;

      setBusyRowId(account.id);
      try {
        const updated = await bffClient.updateCustomerAuthAccount(account.id, {
          is_active: nextActive,
        });
        setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        toast.success(
          nextActive ? 'Cuenta reactivada correctamente.' : 'Cuenta suspendida correctamente.',
        );
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudo actualizar el estado de la cuenta.',
          );
        }
      } finally {
        setBusyRowId(null);
      }
    },
    [canWrite, busyRowId, confirm, toast],
  );

  const handleRevokeSessions = useCallback(
    async (account: CustomerAccountView) => {
      if (!canWrite || busyRowId) return;
      const ok = await confirm({
        title: 'Revocar sesiones activas',
        message: `Se cerrarán todas las sesiones abiertas de ${account.email} en todos sus dispositivos. ¿Continuar?`,
        variant: 'danger',
        confirmLabel: 'Revocar sesiones',
      });
      if (!ok) return;

      setBusyRowId(account.id);
      try {
        const res = await bffClient.revokeCustomerAuthAccountSessions(account.id);
        toast.success(
          res.revoked_sessions > 0
            ? `Se revocaron ${res.revoked_sessions} sesión(es) activa(s).`
            : 'No había sesiones activas por revocar.',
        );
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudieron revocar las sesiones.',
          );
        }
      } finally {
        setBusyRowId(null);
      }
    },
    [canWrite, busyRowId, confirm, toast],
  );

  const handleDeleteAccount = useCallback(
    async (account: CustomerAccountView) => {
      if (!canWrite || busyRowId) return;
      const ok = await confirm({
        title: 'Eliminar cuenta de cliente',
        message: `¿Seguro que deseas eliminar la cuenta de ${account.email}? Se revocarán todas sus sesiones activas y dejará de poder acceder.`,
        variant: 'danger',
        confirmLabel: 'Eliminar cuenta',
      });
      if (!ok) return;

      setBusyRowId(account.id);
      try {
        await bffClient.deleteCustomerAuthAccount(account.id);
        setAccounts((prev) => prev.filter((a) => a.id !== account.id));
        setTotalItems((prev) => Math.max(0, prev - 1));
        toast.success('Cuenta de cliente eliminada correctamente.');
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudo eliminar la cuenta de cliente.',
          );
        }
      } finally {
        setBusyRowId(null);
      }
    },
    [canWrite, busyRowId, confirm, toast],
  );

  const handleOpenCreateAccount = useCallback(() => {
    if (!canCreate) return;
    openDrawer({
      title: 'Crear acceso de cliente',
      subtitle: 'Habilita una cuenta B2C sin inventar contraseñas manuales.',
      size: 'md',
      content: (
        <CreateCustomerAccountDrawer
          mode="create"
          effectiveFeatures={effectiveFeatures}
          can={can}
          allowedOrigins={allowedOrigins}
          passwordEnabled={passwordEnabled}
          onCreated={() => setReloadNonce((n) => n + 1)}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  }, [canCreate, openDrawer, closeDrawer, effectiveFeatures, can, allowedOrigins, passwordEnabled]);

  const handleOpenActivation = useCallback(
    (account: CustomerAccountView) => {
      if (!canCreate || !account.is_active || busyRowId) return;
      openDrawer({
        title: 'Generar / Enviar activación',
        subtitle: account.email,
        size: 'md',
        content: (
          <CreateCustomerAccountDrawer
            mode="activation"
            existingAccount={account}
            effectiveFeatures={effectiveFeatures}
            can={can}
            allowedOrigins={allowedOrigins}
            passwordEnabled={passwordEnabled}
            onClose={() => closeDrawer(true)}
          />
        ),
      });
    },
    [
      canCreate,
      busyRowId,
      openDrawer,
      closeDrawer,
      effectiveFeatures,
      can,
      allowedOrigins,
      passwordEnabled,
    ],
  );

  const handleOpenLinkCrm = useCallback(
    (account: CustomerAccountView) => {
      if (!canWrite) return;
      openModal({
        title: 'Vincular ficha de CRM',
        size: 'sm',
        content: (
          <LinkCrmClientModalForm
            account={account}
            onCancel={() => closeModal()}
            onSuccess={(updated) => {
              setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
              closeModal();
            }}
          />
        ),
      });
    },
    [canWrite, openModal, closeModal],
  );

  const columns: DataTableColumn<CustomerAccountView>[] = [
    {
      key: 'customer',
      header: 'Cliente',
      mobileLabel: 'Cliente',
      render: (row) => (
        <div className="stack-2xs min-w-0">
          <span className="font-semibold text-sm">{row.full_name || 'Sin nombre'}</span>
          <span className="text-xs text-muted">{row.email}</span>
          {row.email_verified_at && (
            <div>
              <StatusBadge label="Email verificado" tone="blue" />
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Estado',
      mobileLabel: 'Estado',
      render: (row) => (
        <StatusBadge
          label={row.is_active ? 'Activa' : 'Suspendida'}
          tone={row.is_active ? 'green' : 'red'}
        />
      ),
    },
    {
      key: 'providers',
      header: 'Métodos vinculados',
      mobileLabel: 'Métodos',
      render: (row) => {
        const providerNames = Array.from(new Set(row.identities.map((i) => i.provider)));
        return (
          <div className="row-xs row-wrap">
            {row.has_password && <StatusBadge label="Contraseña" tone="gray" />}
            {providerNames.map((p) => (
              <StatusBadge key={p} label={formatProviderBadge(p)} tone="blue" />
            ))}
            {!row.has_password && providerNames.length === 0 && (
              <StatusBadge label="Solo OTP" tone="amber" />
            )}
          </div>
        );
      },
    },
    {
      key: 'crm',
      header: 'Ficha CRM',
      mobileLabel: 'CRM',
      render: (row) => (
        <div className="row-xs row-wrap">
          {row.crm_client_id ? (
            <code className="scope-code-pill" title={row.crm_client_id}>
              {row.crm_client_id.slice(0, 8)}…
            </code>
          ) : (
            <span className="text-xs text-muted">Sin vincular</span>
          )}
          {canWrite && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={row.crm_client_id ? <Link2Off size={13} /> : <Link2 size={13} />}
              disabled={busyRowId === row.id}
              onClick={() => handleOpenLinkCrm(row)}
              title={row.crm_client_id ? 'Editar o desvincular CRM' : 'Vincular ficha CRM'}
              aria-label={row.crm_client_id ? 'Editar o desvincular CRM' : 'Vincular ficha CRM'}
            />
          )}
        </div>
      ),
    },
    {
      key: 'last_login',
      header: 'Último acceso',
      mobileLabel: 'Último acceso',
      render: (row) => (
        <span className="text-xs text-muted">
          {row.last_login_at ? formatDateTime(row.last_login_at) : 'Nunca'}
        </span>
      ),
    },
  ];

  if (canWrite) {
    columns.push({
      key: 'actions',
      header: 'Acciones',
      mobileLabel: 'Acciones',
      align: 'right',
      render: (row) => {
        const isBusy = busyRowId === row.id;
        return (
          <div className="row-xs row-wrap row-end">
            {canCreate && row.is_active && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<KeyRound size={13} />}
                disabled={busyRowId !== null}
                onClick={() => handleOpenActivation(row)}
                title="Generar o enviar enlace de activación"
              >
                Activación
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={row.is_active ? <ShieldOff size={13} /> : <ShieldCheck size={13} />}
              isLoading={isBusy}
              disabled={busyRowId !== null && !isBusy}
              onClick={() => void handleToggleActive(row)}
            >
              {row.is_active ? 'Suspender' : 'Activar'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<LogOut size={13} />}
              disabled={busyRowId !== null}
              onClick={() => void handleRevokeSessions(row)}
              title="Revocar sesiones activas"
              aria-label={`Revocar sesiones de ${row.email}`}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<Trash2 size={13} />}
              disabled={busyRowId !== null}
              onClick={() => void handleDeleteAccount(row)}
              title="Eliminar cuenta"
              aria-label={`Eliminar cuenta de ${row.email}`}
            />
          </div>
        );
      },
    });
  }

  return (
    <div className="stack-md">
      <DataTable
        columns={columns}
        data={accounts}
        rowKey={(row) => row.id}
        isLoading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Buscar por correo o nombre..."
        page={page}
        totalPages={totalPages}
        total={totalItems}
        onPageChange={setPage}
        emptyIcon={<Users size={28} />}
        emptyTitle="Sin cuentas de clientes"
        emptyDescription={
          debouncedSearch || statusFilter !== 'all'
            ? 'No se encontraron cuentas con los filtros seleccionados.'
            : 'Cuando tus clientes se registren o inicien sesión desde tu sitio web aparecerán aquí.'
        }
        toolbar={
          <div className="row-sm row-wrap">
            <Select
              aria-label="Filtrar por estado"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
                setPage(1);
              }}
            >
              <option value="all">Todos los estados</option>
              <option value="active">Solo activas</option>
              <option value="suspended">Solo suspendidas</option>
            </Select>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RefreshCw size={14} />}
              disabled={loading}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              Actualizar
            </Button>
            {canCreate && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={handleOpenCreateAccount}
              >
                Crear acceso de cliente
              </Button>
            )}
          </div>
        }
      />
    </div>
  );
}
