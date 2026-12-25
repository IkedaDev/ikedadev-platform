import { KeyRound, Lock, Settings2, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderKey,
} from '../../types/api';
import { Button, StatusBadge, useDrawer, useModal, useToast } from '../../ui';
import {
  OAUTH_PROVIDER_CATALOG,
  OAuthProviderDrawer,
  type OAuthProviderMeta,
} from './OAuthProviderDrawer';

export interface CustomerAuthProvidersTabProps {
  providers: CustomerOAuthProviderAdminView[];
  allowedOrigins: string[];
  canWrite: boolean;
  onChanged: (next: CustomerOAuthProviderAdminView[]) => void;
}

export function CustomerAuthProvidersTab({
  providers,
  allowedOrigins,
  canWrite,
  onChanged,
}: CustomerAuthProvidersTabProps) {
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const [busyProvider, setBusyProvider] = useState<CustomerOAuthProviderKey | null>(null);
  const drawerDirtyRef = useRef(false);

  const byKey = new Map(providers.map((p) => [p.provider.toLowerCase(), p]));

  const handleOpenConfigure = (meta: OAuthProviderMeta) => {
    if (!canWrite) return;
    const existing = byKey.get(meta.key) ?? null;
    drawerDirtyRef.current = false;
    openDrawer({
      title: `Configurar ${meta.label}`,
      subtitle: 'Credenciales OAuth 2.0 / OIDC del negocio',
      size: 'md',
      hasUnsavedChanges: () => drawerDirtyRef.current,
      content: (
        <OAuthProviderDrawer
          meta={meta}
          existing={existing}
          allowedOrigins={allowedOrigins}
          onDirtyChange={(dirty) => {
            drawerDirtyRef.current = dirty;
          }}
          onClose={() => {
            drawerDirtyRef.current = false;
            closeDrawer(true);
          }}
          onSaved={(saved) => {
            drawerDirtyRef.current = false;
            const exists = providers.some((p) => p.provider.toLowerCase() === meta.key);
            const next = exists
              ? providers.map((p) => (p.provider.toLowerCase() === meta.key ? saved : p))
              : [...providers, saved];
            onChanged(next);
            closeDrawer(true);
          }}
        />
      ),
    });
  };

  const handleDeleteProvider = async (meta: OAuthProviderMeta) => {
    if (!canWrite || busyProvider) return;
    const ok = await confirm({
      title: `Eliminar configuración de ${meta.label}`,
      message: `Se eliminarán las credenciales OAuth de ${meta.label} para este negocio. Los clientes ya registrados podrán seguir ingresando con otros métodos habilitados.`,
      variant: 'danger',
      confirmLabel: 'Eliminar proveedor',
    });
    if (!ok) return;

    setBusyProvider(meta.key);
    try {
      await bffClient.deleteCustomerAuthProvider(meta.key);
      onChanged(providers.filter((p) => p.provider.toLowerCase() !== meta.key));
      toast.success(`Proveedor ${meta.label} eliminado correctamente.`);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : `No se pudo eliminar ${meta.label}.`,
        );
      }
    } finally {
      setBusyProvider(null);
    }
  };

  return (
    <div className="stack-lg">
      <div className="customer-auth-providers-grid">
        {OAUTH_PROVIDER_CATALOG.map((meta) => {
          const configured = byKey.get(meta.key) ?? null;
          const isBusy = busyProvider === meta.key;

          const statusLabel = !configured
            ? 'Sin configurar'
            : configured.is_enabled
              ? 'Activo'
              : 'Inactivo';
          const statusTone = !configured ? 'gray' : configured.is_enabled ? 'green' : 'amber';

          return (
            <div key={meta.key} className="card customer-auth-provider-card">
              <div className="stack-md">
                <div className="row-between row-wrap">
                  <div className="row-xs">
                    <KeyRound size={18} />
                    <h3 className="card-title">{meta.label}</h3>
                  </div>
                  <StatusBadge label={statusLabel} tone={statusTone} />
                </div>

                <p className="text-xs text-muted">{meta.description}</p>

                {configured ? (
                  <div className="stack-xs customer-auth-provider-meta">
                    <div className="row-between row-wrap">
                      <span className="text-xs text-muted">Client ID</span>
                      <code className="scope-code-pill" title={configured.client_id}>
                        {configured.client_id.length > 28
                          ? `${configured.client_id.slice(0, 28)}…`
                          : configured.client_id}
                      </code>
                    </div>
                    <div className="row-between row-wrap">
                      <span className="text-xs text-muted">Client Secret</span>
                      <StatusBadge
                        label={configured.has_client_secret ? 'Secreto configurado' : 'Sin secreto'}
                        tone={configured.has_client_secret ? 'emerald' : 'red'}
                      />
                    </div>
                    <div className="row-between row-wrap">
                      <span className="text-xs text-muted">Scopes</span>
                      <span className="text-xs font-semibold">
                        {configured.scopes.length > 0
                          ? configured.scopes.join(', ')
                          : meta.defaultScopes.join(', ')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="row-xs text-xs text-muted">
                    <Lock size={13} />
                    <span>Conecta tus propias credenciales de {meta.consoleName}.</span>
                  </div>
                )}

                {canWrite && (
                  <div className="row-between row-wrap">
                    <Button
                      type="button"
                      variant={configured ? 'secondary' : 'primary'}
                      size="sm"
                      icon={<Settings2 size={14} />}
                      disabled={busyProvider !== null}
                      onClick={() => handleOpenConfigure(meta)}
                    >
                      {configured ? 'Editar credenciales' : `Configurar ${meta.label}`}
                    </Button>

                    {configured && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 size={14} />}
                        isLoading={isBusy}
                        disabled={busyProvider !== null && !isBusy}
                        onClick={() => void handleDeleteProvider(meta)}
                        aria-label={`Eliminar ${meta.label}`}
                      >
                        Eliminar
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
