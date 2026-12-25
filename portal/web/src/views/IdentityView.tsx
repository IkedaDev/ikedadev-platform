import {
  Copy,
  Eye,
  KeyRound,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { canViewAsUser, usePermissions } from '../auth/permissions';
import { ApiKeyDrawerForm, ApiKeyRevealContent } from '../components/identity/ApiKeyDrawers';
import { ApiKeyScopeBadges } from '../components/identity/ApiKeyScopeSelector';
import { EditUserPermissionsForm, UserDrawerForm } from '../components/identity/UserDrawers';
import { UserPermissionsBadges } from '../components/identity/UserPermissionsSelector';
import { formatRoleLabel } from '../components/identity/userScopeConfig';
import { useTheme } from '../context/ThemeProvider';
import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  AuthUser,
  CreatedApiKey,
  TenantUser,
} from '../types/api';
import {
  Button,
  DataTable,
  Input,
  StatusBadge,
  Tabs,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

type IdentityTab = 'team' | 'integrations';

export interface IdentityViewProps {
  user: AuthUser;
  viewAsActive?: boolean;
  startingViewAsUserId?: string | null;
  onStartViewAs?: (target: TenantUser) => Promise<void> | void;
}

export function IdentityView({
  user,
  viewAsActive = false,
  startingViewAsUserId = null,
  onStartViewAs,
}: IdentityViewProps) {
  const { can, isPlatformAdmin } = usePermissions(user);
  const { settings } = useTheme();
  const canWrite = can('identity:write');
  const { openDrawer, closeDrawer } = useDrawer();
  const { openModal, closeModal, confirm } = useModal();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<IdentityTab>('team');
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeySummary[]>([]);
  const [scopeCatalog, setScopeCatalog] = useState<ApiKeyScopeCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [u, k, catalog] = await Promise.all([
        bffClient.listUsers(),
        canWrite ? bffClient.listApiKeys() : Promise.resolve<ApiKeySummary[]>([]),
        canWrite
          ? bffClient.listApiKeyScopes().catch(() => null)
          : Promise.resolve<ApiKeyScopeCatalog | null>(null),
      ]);
      setUsers(u);
      setApiKeys(k);
      if (catalog) setScopeCatalog(catalog);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No tienes permisos para administrar el equipo y los accesos.',
      );
    } finally {
      setLoading(false);
    }
  }, [canWrite]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const showRevealModal = useCallback(
    (created: CreatedApiKey) => {
      const modalId = openModal({
        title: 'Clave generada — Guárdala ahora',
        subtitle: 'Copia y almacena esta clave en un lugar seguro.',
        size: 'md',
        closeOnBackdrop: false,
        content: <ApiKeyRevealContent createdKey={created} />,
        footer: (
          <Button variant="primary" onClick={() => closeModal(modalId)}>
            Entendido, ya la guardé
          </Button>
        ),
      });
    },
    [openModal, closeModal],
  );

  const showGeneratedPasswordModal = useCallback(
    (created: TenantUser) => {
      if (!created.generated_password) return;
      const pwd = created.generated_password;
      const modalId = openModal({
        title: 'Contraseña temporal generada',
        subtitle: `Comparte esta contraseña con ${created.full_name} (${created.email}). Solo se mostrará esta vez.`,
        size: 'sm',
        closeOnBackdrop: false,
        content: (
          <div className="stack-md">
            <div className="alert-banner alert-banner-warning">
              <div className="alert-banner-body">
                Al iniciar sesión por primera vez, el sistema pedirá al usuario cambiar esta
                contraseña.
              </div>
            </div>
            <div className="input-action-row">
              <code className="code-block">{pwd}</code>
              <Button
                variant="secondary"
                size="sm"
                icon={<Copy size={14} />}
                onClick={() => {
                  void navigator.clipboard.writeText(pwd);
                  toast.success('Contraseña copiada al portapapeles.');
                }}
              >
                Copiar
              </Button>
            </div>
          </div>
        ),
        footer: (
          <Button variant="primary" onClick={() => closeModal(modalId)}>
            Entendido, ya la guardé
          </Button>
        ),
      });
    },
    [openModal, closeModal, toast],
  );

  const openCreateUserDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Agregar miembro al equipo',
      subtitle: 'Invita a una persona y define su rol y permisos granulares.',
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <UserDrawerForm
          tenantFeatures={settings.features}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onSaved={(created) => {
            closeDrawer(true);
            void loadData();
            if (created.generated_password) {
              showGeneratedPasswordModal(created);
            }
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, loadData, showGeneratedPasswordModal, settings.features]);

  const openEditUserPermissionsDrawer = useCallback(
    (target: TenantUser) => {
      dirtyRef.current = false;
      openDrawer({
        title: 'Permisos de miembro',
        subtitle: isPlatformAdmin
          ? 'Ajusta el rol y los permisos granulares de este miembro.'
          : 'Activa o desactiva los módulos y acciones permitidas para este colaborador.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <EditUserPermissionsForm
            target={target}
            callerIsPlatformAdmin={isPlatformAdmin}
            tenantFeatures={settings.features}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadData();
            }}
          />
        ),
      });
    },
    [openDrawer, closeDrawer, loadData, isPlatformAdmin, settings.features],
  );

  const openCreateApiKeyDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Nueva clave de integración',
      subtitle: 'Asigna únicamente los permisos granulares que necesita la aplicación externa.',
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ApiKeyDrawerForm
          catalog={scopeCatalog}
          tenantFeatures={settings.features}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onCreated={(created) => {
            closeDrawer(true);
            void loadData();
            showRevealModal(created);
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, loadData, showRevealModal, scopeCatalog, settings.features]);

  const handleDeleteUser = useCallback(
    async (user: TenantUser) => {
      if (busyRowId === user.id) return;
      const ok = await confirm({
        title: 'Quitar miembro del equipo',
        message: `¿Deshabilitar y eliminar el acceso de "${user.full_name}" (${user.email})?`,
        variant: 'danger',
        confirmLabel: 'Eliminar acceso',
      });
      if (!ok) return;

      setBusyRowId(user.id);
      try {
        await bffClient.deleteUser(user.id);
        toast.success(`Acceso de "${user.full_name}" eliminado.`);
        await loadData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando miembro');
        }
      } finally {
        setBusyRowId((prev) => (prev === user.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData],
  );

  const handleRevokeKey = useCallback(
    async (key: ApiKeySummary) => {
      if (busyRowId === key.id) return;
      const ok = await confirm({
        title: 'Revocar clave de integración',
        message: `¿Revocar la clave "${key.name}"? Las aplicaciones conectadas con esta clave dejarán de tener acceso.`,
        variant: 'danger',
        confirmLabel: 'Revocar',
      });
      if (!ok) return;

      setBusyRowId(key.id);
      try {
        await bffClient.revokeApiKey(key.id);
        toast.success(`Clave "${key.name}" revocada.`);
        await loadData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error revocando clave');
        }
      } finally {
        setBusyRowId((prev) => (prev === key.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData],
  );

  const userColumns = useMemo<DataTableColumn<TenantUser>[]>(
    () => [
      {
        key: 'full_name',
        header: 'Nombre',
        sortable: true,
        sortValue: (u) => u.full_name,
        render: (u) => <span className="font-semibold">{u.full_name}</span>,
      },
      {
        key: 'email',
        header: 'Correo electrónico',
        sortable: true,
        sortValue: (u) => u.email,
        render: (u) => u.email,
      },
      {
        key: 'roles',
        header: 'Rol',
        render: (u) => {
          const roleLabel = formatRoleLabel(u.roles);
          return (
            <StatusBadge
              label={roleLabel}
              tone={roleLabel === 'Colaborador' ? 'gray' : 'blue'}
            />
          );
        },
      },
      {
        key: 'permissions',
        header: 'Permisos',
        hideOnMobile: true,
        render: (u) => <UserPermissionsBadges roles={u.roles} />,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (u) => (
          <StatusBadge
            label={u.is_active ? 'Activo' : 'Inactivo'}
            tone={u.is_active ? 'green' : 'gray'}
          />
        ),
      },
      {
        key: 'actions',
        header: 'Acción',
        align: 'right',
        render: (u) => {
          const isSelf = u.id === user.id;
          const targetIsPlatformAdmin =
            u.roles.includes('platform:admin') || u.roles.includes('*');
          const targetIsTenantAdmin = u.roles.includes('tenant:admin');
          const canEditPermissions =
            canWrite &&
            !isSelf &&
            !targetIsPlatformAdmin &&
            (isPlatformAdmin || !targetIsTenantAdmin);
          const canPreviewUser =
            !viewAsActive && Boolean(onStartViewAs) && canViewAsUser(user, u);

          return (
            <div className="row-xs row-end row-wrap">
              {canPreviewUser && onStartViewAs && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Eye size={13} />}
                  onClick={() => void onStartViewAs(u)}
                  disabled={busyRowId === u.id || Boolean(startingViewAsUserId)}
                  isLoading={startingViewAsUserId === u.id}
                  title={`Ver el portal en modo solo lectura como ${u.full_name}`}
                >
                  Ver como
                </Button>
              )}
              {canEditPermissions && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<SlidersHorizontal size={13} />}
                  onClick={() => openEditUserPermissionsDrawer(u)}
                  disabled={busyRowId === u.id}
                >
                  Permisos
                </Button>
              )}
              <Button
                variant="danger"
                size="sm"
                icon={<Trash2 size={13} />}
                onClick={() => handleDeleteUser(u)}
                disabled={busyRowId === u.id || isSelf || (targetIsPlatformAdmin && !isPlatformAdmin)}
                isLoading={busyRowId === u.id}
                aria-label={`Eliminar miembro ${u.full_name}`}
                title={isSelf ? 'No puedes eliminar tu propia cuenta' : 'Eliminar acceso'}
              />
            </div>
          );
        },
      },
    ],
    [
      busyRowId,
      canWrite,
      handleDeleteUser,
      isPlatformAdmin,
      onStartViewAs,
      openEditUserPermissionsDrawer,
      startingViewAsUserId,
      user,
      viewAsActive,
    ],
  );

  const apiKeyColumns = useMemo<DataTableColumn<ApiKeySummary>[]>(
    () => [
      {
        key: 'name',
        header: 'Nombre',
        sortable: true,
        sortValue: (k) => k.name,
        render: (k) => <span className="font-semibold">{k.name}</span>,
      },
      {
        key: 'prefix',
        header: 'Identificador',
        render: (k) => <code className="text-xs">{k.key_prefix}••••••••</code>,
      },
      {
        key: 'scopes',
        header: 'Permisos',
        hideOnMobile: true,
        render: (k) => <ApiKeyScopeBadges scopes={k.scopes} />,
      },
      {
        key: 'created_at',
        header: 'Creada',
        hideOnMobile: true,
        sortable: true,
        sortValue: (k) => k.created_at,
        render: (k) => <span className="text-xs">{formatDateTime(k.created_at)}</span>,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (k) => {
          const isRevoked = Boolean(k.revoked_at) || !k.is_active;
          return (
            <StatusBadge
              label={isRevoked ? 'Revocada' : 'Activa'}
              tone={isRevoked ? 'red' : 'green'}
            />
          );
        },
      },
      {
        key: 'actions',
        header: 'Acción',
        align: 'right',
        render: (k) => {
          const isRevoked = Boolean(k.revoked_at) || !k.is_active;
          if (isRevoked) return <span className="text-xs text-muted">—</span>;
          return (
            <div className="row-end">
              <Button
                variant="danger"
                size="sm"
                onClick={() => handleRevokeKey(k)}
                disabled={busyRowId === k.id}
                isLoading={busyRowId === k.id}
              >
                Revocar
              </Button>
            </div>
          );
        },
      },
    ],
    [busyRowId, handleRevokeKey],
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Equipo y Accesos</h1>
          <p className="page-subtitle">
            Administra a los miembros de tu equipo y las integraciones conectadas a tu cuenta.
          </p>
        </div>
        <div className="page-actions">
          {activeTab === 'team' ? (
            <Button
              variant="primary"
              icon={<UserPlus size={15} />}
              onClick={openCreateUserDrawer}
            >
              Agregar miembro
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={<KeyRound size={15} />}
              onClick={openCreateApiKeyDrawer}
            >
              Nueva clave
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      <Tabs<'team' | 'integrations'>
        variant="underline"
        ariaLabel="Secciones de equipo y accesos"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          { id: 'team', label: 'Equipo', badge: users.length },
          { id: 'integrations', label: 'Integraciones (Avanzado)', badge: apiKeys.length },
        ]}
      />

      {activeTab === 'team' ? (
        <DataTable<TenantUser>
          columns={userColumns}
          data={users}
          rowKey={(u) => u.id}
          isLoading={loading}
          emptyTitle="Sin miembros registrados"
          emptyDescription="Agrega a los colaboradores de tu negocio para que puedan ingresar al portal."
          emptyIcon={<Users size={22} />}
          emptyAction={
            <Button
              variant="primary"
              size="sm"
              icon={<UserPlus size={14} />}
              onClick={openCreateUserDrawer}
            >
              Agregar miembro
            </Button>
          }
        />
      ) : (
        <div className="stack-sm">
          <div className="alert-banner alert-banner-info">
            <div className="alert-banner-body">
              Las claves de integración permiten conectar tu sitio web o sistemas externos con tu
              cuenta. Solo se muestran una vez al crearlas.
            </div>
          </div>

          <DataTable<ApiKeySummary>
            columns={apiKeyColumns}
            data={apiKeys}
            rowKey={(k) => k.id}
            isLoading={loading}
            emptyTitle="Sin integraciones configuradas"
            emptyDescription="Crea una clave cuando necesites conectar una aplicación externa."
            emptyIcon={<ShieldCheck size={22} />}
            emptyAction={
              <Button
                variant="primary"
                size="sm"
                icon={<KeyRound size={14} />}
                onClick={openCreateApiKeyDrawer}
              >
                Nueva clave
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
