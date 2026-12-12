import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { useTheme } from '../context/ThemeProvider';
import type { BffHealth } from '../types/api';
import { BrandLogo, Button, Input } from '../ui';

export interface ResetPasswordViewProps {
  initialToken: string;
  health: BffHealth | null;
  onBackToLogin: () => void;
  onRequestNewLink: () => void;
}

const MAX_PASSWORD_UTF8_BYTES = 128;

function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function ResetPasswordView({
  initialToken,
  health,
  onBackToLogin,
  onRequestNewLink,
}: ResetPasswordViewProps) {
  const { settings } = useTheme();
  const { branding } = settings;
  const displayName = branding.displayName?.trim() || 'Kropy';

  // Capture token in React state BEFORE stripping it from the browser URL
  const [token, setToken] = useState(() => initialToken.trim());
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenInvalid, setTokenInvalid] = useState(() => !initialToken.trim());
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    try {
      if (window.location.search.includes('token=')) {
        window.history.replaceState({}, '', '/reset-password');
      }
    } catch {
      // ignore history errors
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || completed) return;

    if (!token) {
      setTokenInvalid(true);
      setError('El enlace de recuperación está incompleto o es inválido.');
      return;
    }

    if (newPassword.length < 8) {
      setError('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }

    if (getUtf8ByteLength(newPassword) > MAX_PASSWORD_UTF8_BYTES) {
      setError('La nueva contraseña no puede superar los 128 bytes.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Las contraseñas no coinciden. Verifica ambos campos.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      await bffClient.resetPassword({
        token,
        new_password: newPassword,
      });
      // Purge sensitive state immediately upon completion
      setToken('');
      setNewPassword('');
      setConfirmPassword('');
      setCompleted(true);
    } catch (err) {
      if (err instanceof BffApiError) {
        if (err.status === 401 || err.code === 'INVALID_RESET_TOKEN') {
          setToken('');
          setTokenInvalid(true);
          setError('Este enlace de recuperación es inválido, ya fue utilizado o expiró.');
          return;
        }
        if (err.status === 429) {
          const payload = err.details as { retry_after_secs?: number } | undefined;
          const secs = payload?.retry_after_secs;
          setError(
            secs
              ? `Demasiados intentos. Vuelve a intentarlo en ${secs} segundos.`
              : 'Demasiados intentos. Vuelve a intentarlo más tarde.',
          );
          return;
        }
        setError(err.message || 'No se pudo restablecer la contraseña.');
      } else {
        setError('No se pudo conectar con el servidor. Verifica tu conexión.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const healthClass = !health ? 'offline' : health.status === 'healthy' ? 'ok' : 'degraded';
  const healthLabel = !health
    ? 'Sin conexión'
    : health.status === 'healthy'
      ? 'Sistema operativo'
      : 'Servicio con intermitencias';

  return (
    <div className="login-shell">
      <div className="login-card">
        <div className="login-brand">
          <BrandLogo logoUrl={branding.logoUrl} name={displayName} className="login-logo" />
          <div className="stack-xs">
            <h1 className="page-title">Restablecer contraseña</h1>
            <p className="page-subtitle">
              {completed
                ? 'Tu contraseña ha sido actualizada'
                : tokenInvalid
                  ? 'El enlace no es válido o ha expirado'
                  : 'Crea una nueva contraseña segura para tu cuenta'}
            </p>
          </div>
        </div>

        {completed ? (
          <div className="stack-md">
            <div className="alert-banner alert-banner-success" role="status">
              <CheckCircle2 size={18} />
              <div className="alert-banner-body">
                Tu contraseña se actualizó correctamente y se cerraron las sesiones anteriores. Ya
                puedes iniciar sesión con tu nueva contraseña.
              </div>
            </div>

            <Button
              type="button"
              variant="primary"
              size="lg"
              block
              icon={<ArrowLeft size={16} />}
              onClick={onBackToLogin}
            >
              Ir al inicio de sesión
            </Button>
          </div>
        ) : tokenInvalid ? (
          <div className="stack-md">
            <div className="alert-banner alert-banner-danger" role="alert">
              <AlertTriangle size={18} />
              <div className="alert-banner-body">
                {error ??
                  'No encontramos un enlace de recuperación válido. Puede que el enlace haya expirado o ya haya sido utilizado.'}
              </div>
            </div>

            <div className="stack-sm">
              <Button
                type="button"
                variant="primary"
                size="lg"
                block
                icon={<Mail size={16} />}
                onClick={onRequestNewLink}
              >
                Solicitar un nuevo enlace
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                block
                icon={<ArrowLeft size={15} />}
                onClick={onBackToLogin}
              >
                Volver al inicio de sesión
              </Button>
            </div>
          </div>
        ) : (
          <form className="login-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            {error && (
              <div className="alert-banner alert-banner-danger" role="alert">
                <AlertTriangle size={17} />
                <div className="alert-banner-body">{error}</div>
              </div>
            )}

            <Input
              label="Nueva contraseña"
              type={showPasswords ? 'text' : 'password'}
              placeholder="Mínimo 8 caracteres"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              disabled={submitting}
              required
            />

            <Input
              label="Confirmar nueva contraseña"
              type={showPasswords ? 'text' : 'password'}
              placeholder="Repite tu nueva contraseña"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              disabled={submitting}
              required
            />

            <div className="login-actions-row">
              <button
                type="button"
                className="login-slug-toggle"
                onClick={() => setShowPasswords((prev) => !prev)}
                disabled={submitting}
              >
                <span className="row-xs">
                  {showPasswords ? <EyeOff size={14} /> : <Eye size={14} />}
                  <span>{showPasswords ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}</span>
                </span>
              </button>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              block
              isLoading={submitting}
              icon={<KeyRound size={17} />}
            >
              Guardar nueva contraseña
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              block
              disabled={submitting}
              icon={<ArrowLeft size={15} />}
              onClick={onBackToLogin}
            >
              Volver al inicio de sesión
            </Button>
          </form>
        )}

        <div className="row-between text-xs text-muted">
          <span className="row-sm">
            <ShieldCheck size={14} />
            <span>Estado del servicio</span>
          </span>
          <span className="row-sm">
            <span className={`health-dot ${healthClass}`} />
            <span>{healthLabel}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
