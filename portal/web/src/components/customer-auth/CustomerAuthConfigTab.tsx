import { AlertTriangle, Plus, RotateCcw, Save, Shield, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { CustomerAuthConfig } from '../../types/api';
import { Button, Checkbox, Input, StatusBadge, useToast } from '../../ui';

export interface CustomerAuthConfigTabProps {
  config: CustomerAuthConfig;
  canWrite: boolean;
  activeSocialProvidersCount: number;
  onSaved: (updated: CustomerAuthConfig) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function validateOriginInput(raw: string): { ok: true; origin: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Ingresa un origen antes de agregarlo.' };
  }
  if (trimmed.includes('*')) {
    return { ok: false, error: 'No se permiten comodines (*) en los orígenes.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL inválida. Usa formato https://mi-sitio.com.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'El origen no puede contener credenciales embebidas.' };
  }
  if (parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    return {
      ok: false,
      error: 'Ingresa solo el origen base sin rutas ni parámetros (ej: https://mi-sitio.com).',
    };
  }
  if (parsed.protocol === 'https:') {
    return { ok: true, origin: parsed.origin };
  }
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return { ok: true, origin: parsed.origin };
  }
  return {
    ok: false,
    error: 'Solo se permiten orígenes https:// (o http://localhost en desarrollo).',
  };
}

export function CustomerAuthConfigTab({
  config,
  canWrite,
  activeSocialProvidersCount,
  onSaved,
  onDirtyChange,
}: CustomerAuthConfigTabProps) {
  const { toast } = useToast();

  const [allowSelfRegistration, setAllowSelfRegistration] = useState(config.allow_self_registration);
  const [passwordEnabled, setPasswordEnabled] = useState(config.password_enabled);
  const [otpEnabled, setOtpEnabled] = useState(config.otp_enabled);
  const [requireEmailVerification, setRequireEmailVerification] = useState(
    config.require_email_verification,
  );
  const [origins, setOrigins] = useState<string[]>(config.allowed_redirect_origins);
  const [newOrigin, setNewOrigin] = useState('');
  const [originError, setOriginError] = useState<string | null>(null);
  const [accessTtlSeconds, setAccessTtlSeconds] = useState(String(config.access_token_ttl_seconds));
  const [refreshTtlDays, setRefreshTtlDays] = useState(String(config.refresh_token_ttl_days));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAllowSelfRegistration(config.allow_self_registration);
    setPasswordEnabled(config.password_enabled);
    setOtpEnabled(config.otp_enabled);
    setRequireEmailVerification(config.require_email_verification);
    setOrigins(config.allowed_redirect_origins);
    setAccessTtlSeconds(String(config.access_token_ttl_seconds));
    setRefreshTtlDays(String(config.refresh_token_ttl_days));
    setOriginError(null);
  }, [config]);

  const hasUnsavedChanges = useMemo(() => {
    if (allowSelfRegistration !== config.allow_self_registration) return true;
    if (passwordEnabled !== config.password_enabled) return true;
    if (otpEnabled !== config.otp_enabled) return true;
    if (requireEmailVerification !== config.require_email_verification) return true;
    if (Number(accessTtlSeconds) !== config.access_token_ttl_seconds) return true;
    if (Number(refreshTtlDays) !== config.refresh_token_ttl_days) return true;
    if (origins.length !== config.allowed_redirect_origins.length) return true;
    return origins.some((o, i) => o !== config.allowed_redirect_origins[i]);
  }, [
    allowSelfRegistration,
    passwordEnabled,
    otpEnabled,
    requireEmailVerification,
    accessTtlSeconds,
    refreshTtlDays,
    origins,
    config,
  ]);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);

  const noLoginMethodsActive =
    !passwordEnabled && !otpEnabled && activeSocialProvidersCount === 0;

  const accessTtlNum = Number(accessTtlSeconds);
  const refreshTtlNum = Number(refreshTtlDays);
  const accessTtlInvalid =
    !Number.isInteger(accessTtlNum) || accessTtlNum < 60 || accessTtlNum > 86_400;
  const refreshTtlInvalid =
    !Number.isInteger(refreshTtlNum) || refreshTtlNum < 1 || refreshTtlNum > 365;

  const handleAddOrigin = () => {
    if (!canWrite) return;
    const check = validateOriginInput(newOrigin);
    if (!check.ok) {
      setOriginError(check.error);
      return;
    }
    if (origins.includes(check.origin)) {
      setOriginError('Este origen ya está en la lista.');
      return;
    }
    if (origins.length >= 25) {
      setOriginError('Puedes configurar como máximo 25 orígenes permitidos.');
      return;
    }
    setOrigins((prev) => [...prev, check.origin]);
    setNewOrigin('');
    setOriginError(null);
  };

  const handleRemoveOrigin = (originToRemove: string) => {
    if (!canWrite) return;
    setOrigins((prev) => prev.filter((o) => o !== originToRemove));
  };

  const handleReset = () => {
    setAllowSelfRegistration(config.allow_self_registration);
    setPasswordEnabled(config.password_enabled);
    setOtpEnabled(config.otp_enabled);
    setRequireEmailVerification(config.require_email_verification);
    setOrigins(config.allowed_redirect_origins);
    setAccessTtlSeconds(String(config.access_token_ttl_seconds));
    setRefreshTtlDays(String(config.refresh_token_ttl_days));
    setNewOrigin('');
    setOriginError(null);
  };

  const handleSave = async () => {
    if (!canWrite || saving) return;
    if (accessTtlInvalid || refreshTtlInvalid) {
      toast.error('Revisa los valores de duración de sesión antes de guardar.');
      return;
    }
    setSaving(true);
    try {
      const updated = await bffClient.upsertCustomerAuthConfig({
        allow_self_registration: allowSelfRegistration,
        password_enabled: passwordEnabled,
        otp_enabled: otpEnabled,
        require_email_verification: requireEmailVerification,
        allowed_redirect_origins: origins,
        access_token_ttl_seconds: accessTtlNum,
        refresh_token_ttl_days: refreshTtlNum,
      });
      onSaved(updated);
      toast.success('Configuración de acceso de clientes guardada correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo guardar la configuración.',
        );
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-lg">
      {noLoginMethodsActive && (
        <div className="customer-auth-warning-banner" role="alert">
          <AlertTriangle size={18} className="customer-auth-warning-icon" aria-hidden="true" />
          <div className="stack-2xs min-w-0">
            <strong className="text-sm">Sin métodos de inicio de sesión activos</strong>
            <span className="text-xs">
              Desactivaste tanto <strong>Email y contraseña</strong> como{' '}
              <strong>Código OTP</strong> y no tienes ningún proveedor de Login Social activo. Tus
              clientes no podrán iniciar sesión hasta habilitar al menos un método.
            </span>
          </div>
        </div>
      )}

      {/* Métodos de acceso */}
      <div className="card">
        <div className="card-header">
          <div className="stack-2xs">
            <h3 className="card-title row-xs">
              <Shield size={17} />
              Métodos de acceso y registro
            </h3>
            <p className="text-xs text-muted">
              Define cómo pueden registrarse e iniciar sesión los clientes finales en tu sitio web.
            </p>
          </div>
          {hasUnsavedChanges && <StatusBadge label="Cambios sin guardar" tone="amber" />}
        </div>

        <div className="customer-auth-toggle-grid">
          <Checkbox
            wrapperClassName="platform-toggle-card"
            checked={allowSelfRegistration}
            disabled={!canWrite || saving}
            onChange={(e) => setAllowSelfRegistration(e.target.checked)}
          >
            <div className="stack-2xs">
              <span className="text-sm font-semibold">Permitir autorregistro</span>
              <span className="text-xs text-muted">
                Los visitantes pueden crear su propia cuenta desde el formulario público o al usar
                login social por primera vez.
              </span>
            </div>
          </Checkbox>

          <Checkbox
            wrapperClassName="platform-toggle-card"
            checked={passwordEnabled}
            disabled={!canWrite || saving}
            onChange={(e) => setPasswordEnabled(e.target.checked)}
          >
            <div className="stack-2xs">
              <span className="text-sm font-semibold">Email y contraseña</span>
              <span className="text-xs text-muted">
                Inicio de sesión tradicional con correo electrónico y contraseña protegida con
                Argon2id.
              </span>
            </div>
          </Checkbox>

          <Checkbox
            wrapperClassName="platform-toggle-card"
            checked={otpEnabled}
            disabled={!canWrite || saving}
            onChange={(e) => setOtpEnabled(e.target.checked)}
          >
            <div className="stack-2xs">
              <span className="text-sm font-semibold">Código OTP por correo</span>
              <span className="text-xs text-muted">
                Permite acceso sin contraseña enviando un código temporal de un solo uso al correo
                del cliente.
              </span>
            </div>
          </Checkbox>

          <Checkbox
            wrapperClassName="platform-toggle-card"
            checked={requireEmailVerification}
            disabled={!canWrite || saving}
            onChange={(e) => setRequireEmailVerification(e.target.checked)}
          >
            <div className="stack-2xs">
              <span className="text-sm font-semibold">Exigir verificación de email</span>
              <span className="text-xs text-muted">
                Bloquea el inicio de sesión con contraseña hasta que el cliente verifique su correo
                electrónico.
              </span>
            </div>
          </Checkbox>
        </div>
      </div>

      {/* Orígenes permitidos */}
      <div className="card">
        <div className="card-header">
          <div className="stack-2xs">
            <h3 className="card-title">Orígenes permitidos para redirección OAuth</h3>
            <p className="text-xs text-muted">
              Lista blanca estricta de dominios desde donde tu web puede iniciar flujos de Google o
              Facebook (solo esquema y dominio, sin rutas ni comodines).
            </p>
          </div>
          <StatusBadge label={`${origins.length}/25`} tone={origins.length > 0 ? 'blue' : 'gray'} />
        </div>

        <div className="stack-md">
          {canWrite && (
            <div className="input-action-row">
              <Input
                label="Agregar origen"
                placeholder="https://tienda.tu-dominio.com"
                value={newOrigin}
                error={originError ?? undefined}
                disabled={saving}
                onChange={(e) => {
                  setNewOrigin(e.target.value);
                  if (originError) setOriginError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddOrigin();
                  }
                }}
              />
              <Button
                type="button"
                variant="secondary"
                icon={<Plus size={15} />}
                onClick={handleAddOrigin}
                disabled={saving || !newOrigin.trim()}
              >
                Agregar
              </Button>
            </div>
          )}

          {origins.length === 0 ? (
            <p className="text-xs text-muted">
              Aún no hay orígenes configurados. Agrega al menos el dominio principal de tu sitio
              web antes de habilitar Login Social.
            </p>
          ) : (
            <div className="customer-auth-origins-list">
              {origins.map((origin) => (
                <div key={origin} className="customer-auth-origin-chip">
                  <code className="text-xs">{origin}</code>
                  {canWrite && (
                    <button
                      type="button"
                      className="customer-auth-origin-remove"
                      onClick={() => handleRemoveOrigin(origin)}
                      disabled={saving}
                      aria-label={`Eliminar origen ${origin}`}
                      title="Eliminar origen"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Duración de sesiones */}
      <div className="card">
        <div className="card-header">
          <div className="stack-2xs">
            <h3 className="card-title">Duración de sesiones (TTLs)</h3>
            <p className="text-xs text-muted">
              Controla cuánto tiempo permanecen activos los tokens de acceso y refresco de tus
              clientes.
            </p>
          </div>
        </div>

        <div className="form-grid-2">
          <Input
            label="Token de acceso (segundos)"
            type="number"
            min={60}
            max={86400}
            value={accessTtlSeconds}
            disabled={!canWrite || saving}
            error={
              accessTtlInvalid ? 'Debe ser un entero entre 60 y 86.400 segundos (24 h).' : undefined
            }
            hint="Recomendado: 900 segundos (15 minutos)."
            onChange={(e) => setAccessTtlSeconds(e.target.value)}
          />
          <Input
            label="Token de refresco (días)"
            type="number"
            min={1}
            max={365}
            value={refreshTtlDays}
            disabled={!canWrite || saving}
            error={refreshTtlInvalid ? 'Debe ser un entero entre 1 y 365 días.' : undefined}
            hint="Recomendado: 30 días. Rota automáticamente en cada uso."
            onChange={(e) => setRefreshTtlDays(e.target.value)}
          />
        </div>
      </div>

      {canWrite && (
        <div className="row-end row-wrap">
          <Button
            type="button"
            variant="secondary"
            icon={<RotateCcw size={15} />}
            disabled={!hasUnsavedChanges || saving}
            onClick={handleReset}
          >
            Descartar cambios
          </Button>
          <Button
            type="button"
            variant="primary"
            icon={<Save size={15} />}
            isLoading={saving}
            disabled={!hasUnsavedChanges || accessTtlInvalid || refreshTtlInvalid}
            onClick={() => void handleSave()}
          >
            Guardar configuración
          </Button>
        </div>
      )}
    </div>
  );
}
