import { Check, Copy, ExternalLink, KeyRound, Lock, Save } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CustomerOAuthProviderAdminView,
  CustomerOAuthProviderKey,
  UpsertCustomerOAuthProviderCommand,
} from '../../types/api';
import { Button, Checkbox, Input, StatusBadge, useToast } from '../../ui';
import { sanitizeExternalHref } from '../../utils/url';

export interface OAuthProviderMeta {
  key: CustomerOAuthProviderKey;
  label: string;
  description: string;
  consoleName: string;
  consoleUrl: string;
  defaultScopes: string[];
}

export const OAUTH_PROVIDER_CATALOG: OAuthProviderMeta[] = [
  {
    key: 'google',
    label: 'Google',
    description: 'Permite a tus clientes iniciar sesión en 1 clic con su cuenta de Google (OIDC + PKCE).',
    consoleName: 'Google Cloud Console',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  {
    key: 'facebook',
    label: 'Facebook',
    description: 'Permite a tus clientes acceder con su cuenta de Meta / Facebook (OAuth 2.0 + PKCE).',
    consoleName: 'Meta for Developers',
    consoleUrl: 'https://developers.facebook.com/apps/',
    defaultScopes: ['email', 'public_profile'],
  },
];

export interface OAuthProviderDrawerProps {
  meta: OAuthProviderMeta;
  existing: CustomerOAuthProviderAdminView | null;
  allowedOrigins: string[];
  onSaved: (saved: CustomerOAuthProviderAdminView) => void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function OAuthProviderDrawer({
  meta,
  existing,
  allowedOrigins,
  onSaved,
  onClose,
  onDirtyChange,
}: OAuthProviderDrawerProps) {
  const { toast } = useToast();

  const [isEnabled, setIsEnabled] = useState(existing ? existing.is_enabled : true);
  const [clientId, setClientId] = useState(existing?.client_id ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [scopesText, setScopesText] = useState(
    existing?.scopes?.length ? existing.scopes.join(', ') : meta.defaultScopes.join(', '),
  );
  const [saving, setSaving] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const hasExistingSecret = Boolean(existing?.has_client_secret);

  // Clear clientSecret in memory on unmount
  useEffect(() => {
    return () => {
      setClientSecret('');
    };
  }, []);

  const hasUnsavedChanges = useMemo(() => {
    if (!existing) {
      return clientId.trim().length > 0 || clientSecret.trim().length > 0;
    }
    const existingScopes = existing.scopes.join(', ');
    return (
      isEnabled !== existing.is_enabled ||
      clientId.trim() !== existing.client_id ||
      clientSecret.trim().length > 0 ||
      scopesText.trim() !== existingScopes
    );
  }, [existing, isEnabled, clientId, clientSecret, scopesText]);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
    return () => onDirtyChange?.(false);
  }, [hasUnsavedChanges, onDirtyChange]);

  const callbackUrls = useMemo(
    () => allowedOrigins.map((origin) => `${origin.replace(/\/+$/, '')}/auth/callback/${meta.key}`),
    [allowedOrigins, meta.key],
  );

  const safeConsoleUrl = sanitizeExternalHref(meta.consoleUrl);

  const handleCopyCallback = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      toast.success('URL de callback copiada al portapapeles.');
      window.setTimeout(() => {
        setCopiedUrl((current) => (current === url ? null : current));
      }, 2000);
    } catch {
      toast.error('No se pudo copiar al portapapeles.');
    }
  };

  const handleCloseClean = () => {
    setClientSecret('');
    onDirtyChange?.(false);
    onClose();
  };

  const handleSubmit = async () => {
    if (saving) return;
    const trimmedClientId = clientId.trim();
    const trimmedSecret = clientSecret.trim();

    if (!trimmedClientId) {
      toast.error('Ingresa el Client ID del proveedor.');
      return;
    }
    if (!hasExistingSecret && !trimmedSecret) {
      toast.error('El Client Secret es obligatorio la primera vez que configuras este proveedor.');
      return;
    }

    const parsedScopes = scopesText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: UpsertCustomerOAuthProviderCommand = {
      is_enabled: isEnabled,
      client_id: trimmedClientId,
      scopes: parsedScopes,
      ...(trimmedSecret ? { client_secret: trimmedSecret } : {}),
    };

    setSaving(true);
    try {
      const saved = await bffClient.upsertCustomerAuthProvider(meta.key, payload);
      setClientSecret('');
      onDirtyChange?.(false);
      toast.success(`Proveedor ${meta.label} guardado correctamente.`);
      onSaved(saved);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : `No se pudo guardar la configuración de ${meta.label}.`,
        );
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="stack-xs">
        <div className="row-between row-wrap">
          <span className="text-sm text-muted">{meta.description}</span>
          {hasExistingSecret && <StatusBadge label="Secreto configurado" tone="green" />}
        </div>
      </div>

      <Checkbox
        wrapperClassName="platform-toggle-card"
        checked={isEnabled}
        disabled={saving}
        onChange={(e) => setIsEnabled(e.target.checked)}
      >
        <div className="stack-2xs">
          <span className="text-sm font-semibold">Habilitar acceso con {meta.label}</span>
          <span className="text-xs text-muted">
            Muestra el botón de inicio de sesión con {meta.label} en tu sitio web.
          </span>
        </div>
      </Checkbox>

      <div className="stack-md">
        <Input
          label="Client ID"
          placeholder={`ID de cliente de ${meta.label}`}
          value={clientId}
          disabled={saving}
          onChange={(e) => setClientId(e.target.value)}
        />

        <Input
          label={
            hasExistingSecret
              ? 'Rotar Client Secret (opcional)'
              : 'Client Secret (obligatorio)'
          }
          type="password"
          autoComplete="new-password"
          placeholder={
            hasExistingSecret
              ? 'Déjalo vacío para mantener el secreto actual'
              : `Secreto de cliente de ${meta.label}`
          }
          hint={
            hasExistingSecret
              ? 'Por seguridad nunca mostramos el secreto guardado. Solo escribe uno nuevo si deseas rotarlo.'
              : 'Se almacena cifrado con AES-256-GCM en el servidor.'
          }
          value={clientSecret}
          disabled={saving}
          onChange={(e) => setClientSecret(e.target.value)}
        />

        <Input
          label="Scopes OAuth (opcional)"
          placeholder={meta.defaultScopes.join(', ')}
          hint={`Separados por coma o espacio. Por defecto: ${meta.defaultScopes.join(', ')}.`}
          value={scopesText}
          disabled={saving}
          onChange={(e) => setScopesText(e.target.value)}
        />
      </div>

      {/* Guía de URL de callback */}
      <div className="customer-auth-callback-box">
        <div className="row-between row-wrap">
          <span className="text-sm font-semibold row-xs">
            <KeyRound size={15} />
            URLs de callback para {meta.consoleName}
          </span>
          {safeConsoleUrl && (
            <a
              href={safeConsoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="customer-auth-external-link text-xs row-xs"
            >
              Abrir consola
              <ExternalLink size={12} />
            </a>
          )}
        </div>
        <p className="text-xs text-muted">
          Registra estas URLs como <strong>Authorized Redirect URI</strong> en {meta.consoleName}.
          Se derivan automáticamente de tus orígenes permitidos en <em>Métodos y Seguridad</em>.
        </p>

        {callbackUrls.length === 0 ? (
          <p className="text-xs text-muted">
            Aún no tienes orígenes configurados. Agrega tu dominio en la pestaña{' '}
            <strong>Métodos y Seguridad</strong> para ver las URLs exactas de callback.
          </p>
        ) : (
          <div className="stack-xs">
            {callbackUrls.map((url) => (
              <div key={url} className="customer-auth-callback-row">
                <code className="customer-auth-callback-code">{url}</code>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={copiedUrl === url ? <Check size={13} /> : <Copy size={13} />}
                  onClick={() => void handleCopyCallback(url)}
                  title="Copiar URL de callback"
                  aria-label={`Copiar ${url}`}
                >
                  {copiedUrl === url ? 'Copiada' : 'Copiar'}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="row-between row-wrap">
        <span className="text-xs text-muted row-xs">
          <Lock size={13} />
          Cifrado AES-256-GCM en reposo
        </span>
        <div className="row-sm row-wrap">
          <Button type="button" variant="secondary" onClick={handleCloseClean} disabled={saving}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="primary"
            icon={<Save size={15} />}
            isLoading={saving}
            onClick={() => void handleSubmit()}
          >
            Guardar proveedor
          </Button>
        </div>
      </div>
    </div>
  );
}
