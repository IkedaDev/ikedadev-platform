import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ChevronRight,
  KeyRound,
  LogIn,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { useTheme } from '../context/ThemeProvider';
import type { AuthUser, BffHealth, TenantSelectionOption } from '../types/api';
import { BrandLogo, Button, Input } from '../ui';
import {
  createDebouncedBrandingLookup,
  extractTenantSlugFromSearch,
  type DebouncedBrandingLookup,
} from '../utils/branding';

interface LoginViewProps {
  health: BffHealth | null;
  authError: string | null;
  initialMode?: 'login' | 'forgot';
  onLoginSuccess: (user: AuthUser) => void;
}

function getInitialTenantSlug(): string {
  if (typeof window === 'undefined') return '';
  return extractTenantSlugFromSearch(window.location.search);
}

export function LoginView({
  health,
  authError,
  initialMode = 'login',
  onLoginSuccess,
}: LoginViewProps) {
  const { settings, applyPreview, resetToKropy } = useTheme();
  const { branding } = settings;
  const displayName = branding.displayName?.trim() || 'Kropy';

  const [initialSlug] = useState(() => getInitialTenantSlug());
  const [mode, setMode] = useState<'login' | 'forgot'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenantSlug, setTenantSlug] = useState(initialSlug);
  const [showSlugField, setShowSlugField] = useState(Boolean(initialSlug));
  const [isCustomBranding, setIsCustomBranding] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgotSuccess, setForgotSuccess] = useState<string | null>(null);
  const [tenantChoices, setTenantChoices] = useState<TenantSelectionOption[] | null>(null);

  const brandingLookupRef = useRef<DebouncedBrandingLookup | null>(null);
  const skipFirstSlugEffectRef = useRef(true);

  useEffect(() => {
    const lookup = createDebouncedBrandingLookup({
      delayMs: 400,
      fetchBranding: (slug, signal) => bffClient.getPublicBranding(slug, { signal }),
      onBranding: (nextBranding) => {
        applyPreview(nextBranding);
        setIsCustomBranding(true);
      },
      onReset: () => {
        resetToKropy();
        setIsCustomBranding(false);
      },
    });
    brandingLookupRef.current = lookup;

    if (initialSlug) {
      lookup.trigger(initialSlug, { immediate: true });
    }

    return () => {
      lookup.cancel();
      brandingLookupRef.current = null;
      applyPreview(null);
    };
  }, [initialSlug, applyPreview, resetToKropy]);

  useEffect(() => {
    if (skipFirstSlugEffectRef.current) {
      skipFirstSlugEffectRef.current = false;
      return;
    }
    brandingLookupRef.current?.trigger(tenantSlug);
  }, [tenantSlug]);

  const submitLogin = async (slugOverride?: string) => {
    if (submitting) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Ingresa un correo electrónico válido.');
      return;
    }
    if (!password) {
      setError('Ingresa tu contraseña.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const effectiveSlug = (slugOverride ?? tenantSlug).trim();
      const res = await bffClient.login({
        email: trimmedEmail,
        password,
        ...(effectiveSlug ? { tenant_slug: effectiveSlug } : {}),
      });
      if (res.authenticated && res.user) {
        setTenantChoices(null);
        onLoginSuccess(res.user);
      } else {
        setError('No se pudo iniciar sesión. Intenta nuevamente.');
      }
    } catch (err) {
      if (err instanceof BffApiError) {
        if (err.status === 409 && err.code === 'TENANT_SELECTION_REQUIRED') {
          const payload = err.details as { tenants?: TenantSelectionOption[] } | undefined;
          const choices = Array.isArray(payload?.tenants) ? payload.tenants : [];
          if (choices.length > 0) {
            setTenantChoices(choices);
            setError(null);
            return;
          }
        }
        if (err.status === 429) {
          const payload = err.details as { retry_after_secs?: number } | undefined;
          const secs = payload?.retry_after_secs;
          setError(
            secs
              ? `Demasiados intentos fallidos. Vuelve a intentarlo en ${secs} segundos.`
              : 'Demasiados intentos fallidos. Intenta nuevamente más tarde.',
          );
          return;
        }
        if (err.status === 401) {
          setError('Correo o contraseña incorrectos.');
          return;
        }
        setError(err.message || 'No se pudo completar el inicio de sesión.');
      } else {
        setError('No se pudo conectar con el servidor. Verifica tu conexión.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitLogin();
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Ingresa un correo electrónico válido.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const effectiveSlug = tenantSlug.trim();
      const res = await bffClient.forgotPassword({
        email: trimmedEmail,
        ...(effectiveSlug ? { tenant_slug: effectiveSlug } : {}),
      });
      setForgotSuccess(
        res.message ||
          'Si el correo está registrado en una cuenta activa, recibirás un enlace para restablecer tu contraseña.',
      );
    } catch (err) {
      if (err instanceof BffApiError) {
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
        setError(err.message || 'No se pudo procesar la solicitud.');
      } else {
        setError('No se pudo conectar con el servidor. Verifica tu conexión.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const activeError = error ?? (mode === 'login' ? authError : null);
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
          <BrandLogo
            logoUrl={branding.logoUrl}
            name={displayName}
            className="login-logo"
            strictHttps
          />
          <div className="stack-xs">
            <h1 className="page-title">
              {mode === 'forgot' ? 'Recuperar contraseña' : displayName}
            </h1>
            <p className="page-subtitle">
              {mode === 'forgot'
                ? 'Te enviaremos un enlace de un solo uso a tu correo'
                : isCustomBranding
                  ? `Accede al portal de ${displayName}`
                  : 'Bienvenido a tu portal de gestión'}
            </p>
          </div>
        </div>

        {activeError && (
          <div className="alert-banner alert-banner-danger" role="alert">
            <AlertTriangle size={17} />
            <div className="alert-banner-body">{activeError}</div>
          </div>
        )}

        {mode === 'forgot' ? (
          forgotSuccess ? (
            <div className="stack-md">
              <div className="alert-banner alert-banner-success" role="status">
                <CheckCircle2 size={18} />
                <div className="alert-banner-body">{forgotSuccess}</div>
              </div>
              <Button
                type="button"
                variant="primary"
                size="lg"
                block
                icon={<ArrowLeft size={16} />}
                onClick={() => {
                  setForgotSuccess(null);
                  setError(null);
                  setMode('login');
                }}
              >
                Volver al inicio de sesión
              </Button>
            </div>
          ) : (
            <form className="login-form" onSubmit={(e) => void handleForgotSubmit(e)} noValidate>
              <Input
                label="Correo electrónico"
                type="email"
                placeholder="nombre@empresa.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
                required
              />

              {showSlugField ? (
                <Input
                  label="Organización (opcional)"
                  type="text"
                  placeholder="ej. mi-negocio"
                  value={tenantSlug}
                  onChange={(e) => setTenantSlug(e.target.value)}
                  disabled={submitting}
                />
              ) : (
                <button
                  type="button"
                  className="login-slug-toggle"
                  onClick={() => setShowSlugField(true)}
                >
                  ¿Tienes un código de organización?
                </button>
              )}

              <Button
                type="submit"
                variant="primary"
                size="lg"
                block
                isLoading={submitting}
                icon={<Mail size={17} />}
              >
                Enviar enlace de recuperación
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                block
                disabled={submitting}
                icon={<ArrowLeft size={15} />}
                onClick={() => {
                  setError(null);
                  setForgotSuccess(null);
                  setMode('login');
                }}
              >
                Volver al inicio de sesión
              </Button>
            </form>
          )
        ) : tenantChoices ? (
          <div className="stack-md">
            <div className="stack-xs">
              <p className="font-semibold text-sm">Selecciona tu negocio</p>
              <p className="text-xs text-muted">
                Tu correo tiene acceso a más de una organización. Elige con cuál deseas ingresar:
              </p>
            </div>
            <div className="login-tenant-list">
              {tenantChoices.map((option) => (
                <button
                  key={option.slug}
                  type="button"
                  className="login-tenant-btn"
                  disabled={submitting}
                  onClick={() => {
                    setTenantSlug(option.slug);
                    void submitLogin(option.slug);
                  }}
                >
                  <span className="row-sm">
                    <Building2 size={16} />
                    <span>{option.name}</span>
                  </span>
                  <ChevronRight size={16} className="text-muted" />
                </button>
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => setTenantChoices(null)}
            >
              Volver al formulario
            </Button>
          </div>
        ) : (
          <form className="login-form" onSubmit={handleSubmit} noValidate>
            <Input
              label="Correo electrónico"
              type="email"
              placeholder="nombre@empresa.com"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              required
            />

            <Input
              label="Contraseña"
              type="password"
              placeholder="Tu contraseña"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
            />

            {showSlugField ? (
              <Input
                label="Organización (opcional)"
                type="text"
                placeholder="ej. mi-negocio"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                disabled={submitting}
              />
            ) : null}

            <div className="login-actions-row">
              {!showSlugField ? (
                <button
                  type="button"
                  className="login-slug-toggle"
                  onClick={() => setShowSlugField(true)}
                >
                  ¿Tienes un código de organización?
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="login-forgot-link"
                onClick={() => {
                  setError(null);
                  setForgotSuccess(null);
                  setMode('forgot');
                }}
              >
                ¿Olvidaste tu contraseña?
              </button>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              block
              isLoading={submitting}
              icon={<LogIn size={17} />}
            >
              Iniciar sesión
            </Button>
          </form>
        )}

        {import.meta.env.DEV && (
          <div className="login-features">
            <div className="row-sm font-semibold">
              <KeyRound size={14} />
              <span>Cuentas de prueba (entorno local)</span>
            </div>
            <div>
              <strong>Administrador:</strong> <code>admin@demo.ikedadev.com</code> /{' '}
              <code>Admin123!</code>
            </div>
            <div>
              <strong>Colaborador:</strong> <code>staff@demo.ikedadev.com</code> /{' '}
              <code>Staff123!</code>
            </div>
          </div>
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
