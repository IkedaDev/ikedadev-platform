import { KeyRound, RefreshCw, Shield, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { CustomerAuthAccountsTab } from '../components/customer-auth/CustomerAuthAccountsTab';
import { CustomerAuthConfigTab } from '../components/customer-auth/CustomerAuthConfigTab';
import { CustomerAuthProvidersTab } from '../components/customer-auth/CustomerAuthProvidersTab';
import { useTheme } from '../context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
  CustomerAuthConfig,
  CustomerOAuthProviderAdminView,
} from '../types/api';
import { Button, Skeleton, Tabs, useModal, useToast, type TabItem } from '../ui';

export type CustomerAuthTabId = 'config' | 'providers' | 'accounts';

export interface CustomerAuthViewProps {
  user: AuthUser;
  health?: BffHealth | null;
  onDirtyChange?: (dirty: boolean) => void;
}

export function CustomerAuthView({ user, health, onDirtyChange }: CustomerAuthViewProps) {
  const { settings } = useTheme();
  const { can } = usePermissions(user);
  const { confirm } = useModal();
  const { toast } = useToast();

  const effectiveFeatures = resolveEffectiveFeatures(settings.features, health);
  const canWrite = can('customer_auth:write');
  const [activeTab, setActiveTab] = useState<CustomerAuthTabId>('config');
  const [config, setConfig] = useState<CustomerAuthConfig | null>(null);
  const [providers, setProviders] = useState<CustomerOAuthProviderAdminView[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const configDirtyRef = useRef(false);

  const handleConfigDirtyChange = useCallback(
    (dirty: boolean) => {
      configDirtyRef.current = dirty;
      onDirtyChange?.(dirty);
    },
    [onDirtyChange],
  );

  useEffect(() => {
    return () => {
      configDirtyRef.current = false;
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void Promise.all([
      bffClient.getCustomerAuthConfig(controller.signal),
      bffClient.listCustomerAuthProviders(controller.signal),
    ])
      .then(([cfg, provs]) => {
        setConfig(cfg);
        setProviders(provs);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error
              ? err.message
              : 'No se pudo cargar la configuración de acceso de clientes.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [reloadNonce, toast]);

  const activeSocialProvidersCount = useMemo(
    () => providers.filter((p) => p.is_enabled && p.has_client_secret).length,
    [providers],
  );

  const tabs: TabItem<CustomerAuthTabId>[] = useMemo(
    () => [
      {
        id: 'config',
        label: 'Métodos y Seguridad',
        icon: <Shield size={15} />,
      },
      {
        id: 'providers',
        label: 'Login Social',
        icon: <KeyRound size={15} />,
        badge: activeSocialProvidersCount > 0 ? activeSocialProvidersCount : undefined,
      },
      {
        id: 'accounts',
        label: 'Cuentas de Clientes',
        icon: <Users size={15} />,
      },
    ],
    [activeSocialProvidersCount],
  );

  const handleTabChange = async (next: CustomerAuthTabId) => {
    if (next === activeTab) return;
    if (activeTab === 'config' && configDirtyRef.current) {
      const ok = await confirm({
        title: 'Cambios sin guardar',
        message:
          'Tienes cambios sin guardar en Métodos y Seguridad. ¿Deseas cambiar de pestaña y descartarlos?',
        variant: 'danger',
        confirmLabel: 'Descartar cambios',
        cancelLabel: 'Seguir editando',
      });
      if (!ok) return;
      handleConfigDirtyChange(false);
    }
    setActiveTab(next);
  };

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="stack-2xs">
          <h2 className="page-title">Acceso de Clientes (B2C)</h2>
          <p className="text-sm text-muted">
            Configura el registro, inicio de sesión, proveedores sociales y cuentas de los clientes
            finales de tu sitio web.
          </p>
        </div>
        <div className="row-sm row-wrap">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            Recargar
          </Button>
        </div>
      </div>

      <Tabs
        items={tabs}
        value={activeTab}
        onChange={(next) => void handleTabChange(next)}
        ariaLabel="Secciones de Acceso de Clientes"
      />

      {loading && activeTab !== 'accounts' ? (
        <div className="card stack-md">
          <Skeleton variant="line-lg" />
          <Skeleton variant="line" />
          <Skeleton variant="line-sm" />
        </div>
      ) : (
        <>
          {activeTab === 'config' && config && (
            <CustomerAuthConfigTab
              config={config}
              canWrite={canWrite}
              activeSocialProvidersCount={activeSocialProvidersCount}
              onSaved={(updated) => setConfig(updated)}
              onDirtyChange={handleConfigDirtyChange}
            />
          )}

          {activeTab === 'providers' && (
            <CustomerAuthProvidersTab
              providers={providers}
              allowedOrigins={config?.allowed_redirect_origins ?? []}
              canWrite={canWrite}
              onChanged={(next) => setProviders(next)}
            />
          )}

          {activeTab === 'accounts' && (
            <CustomerAuthAccountsTab
              canWrite={canWrite}
              effectiveFeatures={effectiveFeatures}
              can={can}
              allowedOrigins={config?.allowed_redirect_origins ?? []}
              passwordEnabled={config?.password_enabled ?? true}
            />
          )}
        </>
      )}
    </div>
  );
}

export default CustomerAuthView;
