import { AlertTriangle, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BffApiError, bffClient, registerUnauthorizedHandler } from './api/bffClient';
import { tracker } from './api/tracker';
import {
  can,
  canAccessSection,
  isSuspendedBillingOnly,
  resolveEffectiveFeatures,
} from './auth/permissions';
import { AppLayout } from './components/AppLayout';
import { ChangePasswordForm } from './components/auth/ChangePasswordModal';
import { NAV_ITEMS, type NavSection } from './components/Sidebar';
import { PublishStatusProvider } from './context/PublishStatusProvider';
import { useTheme } from './context/ThemeProvider';
import type {
  AuthUser,
  BffHealth,
  CatalogItem,
  Client,
  TenantUser,
  ViewAsSessionState,
} from './types/api';
import { Button, Skeleton, useDrawer, useModal, useToast } from './ui';
import { LoginView } from './views/LoginView';
import { ResetPasswordView } from './views/ResetPasswordView';

const BillingView = lazy(() =>
  import('./views/BillingView').then((m) => ({ default: m.BillingView })),
);
const BookingsView = lazy(() =>
  import('./views/BookingsView').then((m) => ({ default: m.BookingsView })),
);
const CatalogView = lazy(() =>
  import('./views/CatalogView').then((m) => ({ default: m.CatalogView })),
);
const ClientsView = lazy(() =>
  import('./views/ClientsView').then((m) => ({ default: m.ClientsView })),
);
const ContentView = lazy(() =>
  import('./views/ContentView').then((m) => ({ default: m.ContentView })),
);
const CustomerAuthView = lazy(() =>
  import('./views/CustomerAuthView').then((m) => ({ default: m.CustomerAuthView })),
);
const DashboardView = lazy(() =>
  import('./views/DashboardView').then((m) => ({ default: m.DashboardView })),
);
const GalleryView = lazy(() =>
  import('./views/GalleryView').then((m) => ({ default: m.GalleryView })),
);
const IdentityView = lazy(() =>
  import('./views/IdentityView').then((m) => ({ default: m.IdentityView })),
);
const InventoryView = lazy(() =>
  import('./views/InventoryView').then((m) => ({ default: m.InventoryView })),
);
const MediaView = lazy(() =>
  import('./views/MediaView').then((m) => ({ default: m.MediaView })),
);
const MyPlanView = lazy(() =>
  import('./views/MyPlanView').then((m) => ({ default: m.MyPlanView })),
);
const NotificationsView = lazy(() =>
  import('./views/NotificationsView').then((m) => ({ default: m.NotificationsView })),
);
const OffersView = lazy(() =>
  import('./views/OffersView').then((m) => ({ default: m.OffersView })),
);
const PlatformBillingView = lazy(() =>
  import('./views/PlatformBillingView').then((m) => ({ default: m.PlatformBillingView })),
);
const PlatformTenantsView = lazy(() =>
  import('./views/PlatformTenantsView').then((m) => ({ default: m.PlatformTenantsView })),
);
const PublishingView = lazy(() =>
  import('./views/PublishingView').then((m) => ({ default: m.PublishingView })),
);
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const SiteSectionsView = lazy(() =>
  import('./views/SiteSectionsView').then((m) => ({ default: m.SiteSectionsView })),
);
const TelemetryView = lazy(() =>
  import('./views/TelemetryView').then((m) => ({ default: m.TelemetryView })),
);

const VALID_NAV_SECTIONS = new Set<NavSection>(NAV_ITEMS.map((item) => item.id));

function readSectionFromUrl(): NavSection {
  try {
    if (window.location.pathname.replace(/\/+$/, '') === '/reset-password') {
      return 'dashboard';
    }
    const raw = (new URLSearchParams(window.location.search).get('section') ?? '').trim();
    if (raw && VALID_NAV_SECTIONS.has(raw as NavSection)) {
      return raw as NavSection;
    }
  } catch {
    // ignore URL errors
  }
  return 'dashboard';
}

function writeSectionToUrl(next: NavSection | null): void {
  try {
    if (window.location.pathname.replace(/\/+$/, '') === '/reset-password') return;
    const url = new URL(window.location.href);
    if (next) {
      url.searchParams.set('section', next);
    } else {
      url.searchParams.delete('section');
    }
    const nextHref = `${url.pathname}${url.search}${url.hash}`;
    const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextHref !== currentHref) {
      window.history.replaceState({}, '', nextHref);
    }
  } catch {
    // ignore history errors
  }
}

export function App() {
  const { settings, isLoading: settingsLoading, reloadSettings, clearTenantState } = useTheme();
  const { confirm, openModal, closeModal, clearModals } = useModal();
  const { closeDrawer } = useDrawer();
  const { toast, clearToasts } = useToast();
  const [section, setSection] = useState<NavSection>(() => readSectionFromUrl());
  const [user, setUser] = useState<AuthUser | null>(null);
  const [viewAs, setViewAs] = useState<ViewAsSessionState | null>(null);
  const [startingViewAsUserId, setStartingViewAsUserId] = useState<string | null>(null);
  const [exitingViewAs, setExitingViewAs] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [health, setHealth] = useState<BffHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [pendingBookingClient, setPendingBookingClient] = useState<Client | null>(null);
  const [pendingInventoryItem, setPendingInventoryItem] = useState<CatalogItem | null>(null);
  const [resetRoute, setResetRoute] = useState<{ active: boolean; token: string }>(() => {
    try {
      const isResetPath = window.location.pathname.replace(/\/+$/, '') === '/reset-password';
      const token = isResetPath
        ? (new URLSearchParams(window.location.search).get('token') ?? '').trim()
        : '';
      return { active: isResetPath, token };
    } catch {
      return { active: false, token: '' };
    }
  });
  const [loginInitialMode, setLoginInitialMode] = useState<'login' | 'forgot'>('login');

  const settingsDirtyRef = useRef(false);
  const platformManageDirtyRef = useRef(false);
  const customerAuthDirtyRef = useRef(false);
  const loggingOutRef = useRef(false);

  /**
   * Purges all tenant-scoped in-memory state, visual branding, telemetry queues,
   * and browser storage (localStorage + sessionStorage) on logout or HTTP 401.
   */
  const clearClientSessionState = useCallback(() => {
    settingsDirtyRef.current = false;
    platformManageDirtyRef.current = false;
    customerAuthDirtyRef.current = false;
    setPendingBookingClient(null);
    setPendingInventoryItem(null);
    closeDrawer(true);
    clearModals();
    clearToasts();
    setSection('dashboard');
    writeSectionToUrl(null);
    setUser(null);
    setViewAs(null);
    setStartingViewAsUserId(null);
    setExitingViewAs(false);
    tracker.reset();
    try {
      window.localStorage.clear();
    } catch {
      // ignore storage errors
    }
    try {
      window.sessionStorage.clear();
    } catch {
      // ignore storage errors
    }
    clearTenantState();
  }, [clearTenantState, closeDrawer, clearModals, clearToasts]);

  useEffect(() => {
    return registerUnauthorizedHandler(() => {
      clearClientSessionState();
      setAuthError('Tu sesión ha expirado. Inicia sesión nuevamente.');
    });
  }, [clearClientSessionState]);

  const checkHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const h = await bffClient.health();
      setHealth(h);
    } catch {
      setHealth(null);
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const res = await bffClient.getMe();
      if (res.authenticated && res.user) {
        setUser(res.user);
        setViewAs(res.viewAs ?? null);
      } else {
        setUser(null);
        setViewAs(null);
      }
    } catch {
      setUser(null);
      setViewAs(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errParam = params.get('auth_error');
    if (errParam) {
      setAuthError(errParam);
      window.history.replaceState({}, '', window.location.pathname);
    }

    void checkSession();
    void checkHealth();
    const interval = setInterval(() => {
      void checkHealth();
    }, 30000);
    return () => clearInterval(interval);
  }, [checkSession, checkHealth]);

  useEffect(() => {
    if (!authChecked) return;
    void reloadSettings({ allowUnauthenticated: !user });
  }, [authChecked, user, reloadSettings]);

  const suspendedBillingOnly = isSuspendedBillingOnly(user);

  // Dynamically guard disabled feature, unmounted monolith module, SUSPENDED mode & unauthorized routes
  useEffect(() => {
    if (!user) return;
    if (suspendedBillingOnly) {
      if (section !== 'my-plan') {
        setSection('my-plan');
      }
      return;
    }
    if (settingsLoading) return;
    if (!canAccessSection(user, section, settings.features, health)) {
      setSection('dashboard');
    }
  }, [user, suspendedBillingOnly, settingsLoading, section, settings.features, health]);

  // Keep `?section=<id>` synced with active NavSection for F5 persistence
  useEffect(() => {
    if (!user || resetRoute.active) return;
    const effectiveSection: NavSection = suspendedBillingOnly ? 'my-plan' : section;
    writeSectionToUrl(effectiveSection);
  }, [user, resetRoute.active, suspendedBillingOnly, section]);

  // Preserve telemetry page view tracking on navigation (only when effective telemetry is enabled, permitted, and NOT in read-only viewAs mode)
  const effectiveFeatures = resolveEffectiveFeatures(settings.features, health);
  const telemetryTrackingAllowed =
    Boolean(user) &&
    !viewAs?.active &&
    !suspendedBillingOnly &&
    health !== null &&
    !settingsLoading &&
    effectiveFeatures.telemetry &&
    can(user, 'telemetry:write');

  useEffect(() => {
    tracker.setEnabled(telemetryTrackingAllowed);
  }, [telemetryTrackingAllowed]);

  useEffect(() => {
    if (!user || !telemetryTrackingAllowed) return;
    tracker.trackPageView(section, {
      user_id: user.id,
      tenant_id: user.tenant_id,
    });
  }, [section, user, telemetryTrackingAllowed]);

  const handleSelectSection = useCallback(
    async (next: NavSection) => {
      if (next === section) return;
      if (user && !canAccessSection(user, next, settings.features, health)) {
        setSection(isSuspendedBillingOnly(user) ? 'my-plan' : 'dashboard');
        return;
      }
      if (section === 'settings' && settingsDirtyRef.current) {
        const ok = await confirm({
          title: 'Cambios sin guardar',
          message:
            'Tienes cambios sin guardar en los ajustes del negocio. ¿Deseas salir y descartarlos?',
          variant: 'danger',
          confirmLabel: 'Descartar cambios',
          cancelLabel: 'Seguir editando',
        });
        if (!ok) return;
        settingsDirtyRef.current = false;
      }
      if (section === 'platform-tenants' && platformManageDirtyRef.current) {
        const ok = await confirm({
          title: 'Cambios sin guardar',
          message:
            'Tienes cambios sin guardar en la gestión del negocio. ¿Deseas salir y descartarlos?',
          variant: 'danger',
          confirmLabel: 'Descartar cambios',
          cancelLabel: 'Seguir editando',
        });
        if (!ok) return;
        platformManageDirtyRef.current = false;
      }
      if (section === 'customer-auth' && customerAuthDirtyRef.current) {
        const ok = await confirm({
          title: 'Cambios sin guardar',
          message:
            'Tienes cambios sin guardar en Acceso de Clientes. ¿Deseas salir y descartarlos?',
          variant: 'danger',
          confirmLabel: 'Descartar cambios',
          cancelLabel: 'Seguir editando',
        });
        if (!ok) return;
        customerAuthDirtyRef.current = false;
      }
      setSection(next);
    },
    [section, confirm, user, settings.features, health],
  );

  const handleSettingsDirtyChange = useCallback((dirty: boolean) => {
    settingsDirtyRef.current = dirty;
  }, []);

  const handlePlatformManageDirtyChange = useCallback((dirty: boolean) => {
    platformManageDirtyRef.current = dirty;
  }, []);

  const handleCustomerAuthDirtyChange = useCallback((dirty: boolean) => {
    customerAuthDirtyRef.current = dirty;
  }, []);

  const openChangePasswordModal = useCallback(
    (mandatory = false) => {
      openModal({
        title: mandatory ? 'Actualiza tu contraseña' : 'Cambiar contraseña',
        size: 'sm',
        closeOnBackdrop: !mandatory,
        dismissible: !mandatory,
        content: (
          <ChangePasswordForm
            mandatory={mandatory}
            onCancel={mandatory ? undefined : () => closeModal()}
            onSuccess={() => {
              setUser((prev) => (prev ? { ...prev, must_change_password: false } : prev));
              closeModal();
            }}
          />
        ),
      });
    },
    [openModal, closeModal],
  );

  // Enforce mandatory password change even after a browser refresh
  const mandatoryPromptedRef = useRef(false);
  useEffect(() => {
    if (!user) {
      mandatoryPromptedRef.current = false;
      return;
    }
    if (user.must_change_password && !mandatoryPromptedRef.current) {
      mandatoryPromptedRef.current = true;
      openChangePasswordModal(true);
    }
  }, [user, openChangePasswordModal]);

  const handleLoginSuccess = useCallback((loggedUser: AuthUser) => {
    setAuthError(null);
    setViewAs(null);
    setUser(loggedUser);
  }, []);

  const handleLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    try {
      await bffClient.logout();
      clearClientSessionState();
    } catch {
      clearClientSessionState();
    } finally {
      loggingOutRef.current = false;
    }
  };

  const [switchingTenant, setSwitchingTenant] = useState(false);
  const [refreshingAccountStatus, setRefreshingAccountStatus] = useState(false);

  const handleRefreshAccountStatus = useCallback(async () => {
    if (refreshingAccountStatus) return;
    setRefreshingAccountStatus(true);
    try {
      const res = await bffClient.refreshSession();
      if (res.authenticated && res.user) {
        setUser(res.user);
        setViewAs(res.viewAs ?? null);
        await reloadSettings({ allowUnauthenticated: false });
        if (!isSuspendedBillingOnly(res.user)) {
          setSection('dashboard');
          toast.success(
            'Tu cuenta y tu sitio web están activos nuevamente.',
            { title: 'Suscripción reactivada' },
          );
        } else {
          toast.info(
            'Tu cuenta aún figura como suspendida. Si acabas de pagar, espera unos segundos y vuelve a intentar.',
            { title: 'Estado sin cambios' },
          );
        }
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'No se pudo verificar el estado de tu cuenta.',
      );
    } finally {
      setRefreshingAccountStatus(false);
    }
  }, [refreshingAccountStatus, reloadSettings, toast]);

  const handleSwitchTenant = useCallback(
    async (targetTenantId: string | null) => {
      if (switchingTenant) return;
      setSwitchingTenant(true);
      try {
        const res = await bffClient.switchTenant(targetTenantId);
        if (!res.authenticated || !res.user) {
          throw new Error('No se pudo actualizar el contexto del negocio.');
        }
        settingsDirtyRef.current = false;
        platformManageDirtyRef.current = false;
        setPendingBookingClient(null);
        closeDrawer(true);
        clearModals();
        clearToasts();
        tracker.reset();
        setViewAs(res.viewAs ?? null);
        setUser(res.user);
        if (res.user.impersonating_tenant) {
          setSection('dashboard');
          toast.success(`Operando en "${res.user.impersonating_tenant.name}".`);
        } else {
          setSection('platform-tenants');
          toast.info('Volviste a tu negocio principal.');
        }
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo cambiar de negocio.');
        }
      } finally {
        setSwitchingTenant(false);
      }
    },
    [switchingTenant, closeDrawer, clearModals, clearToasts, toast],
  );

  const handleStartViewAs = useCallback(
    async (target: TenantUser) => {
      if (startingViewAsUserId || exitingViewAs) return;
      setStartingViewAsUserId(target.id);
      try {
        const res = await bffClient.startViewAs(target.id);
        if (!res.authenticated || !res.user) {
          throw new Error('No se pudo activar la vista previa.');
        }
        settingsDirtyRef.current = false;
        platformManageDirtyRef.current = false;
        setPendingBookingClient(null);
        closeDrawer(true);
        clearModals();
        clearToasts();
        tracker.reset();
        setViewAs(res.viewAs ?? null);
        setUser(res.user);
        if (isSuspendedBillingOnly(res.user)) {
          setSection('my-plan');
        } else if (!canAccessSection(res.user, section, settings.features, health)) {
          setSection('dashboard');
        }
        toast.info(
          `Viendo el portal como "${target.full_name}" en modo solo lectura.`,
          { title: 'Vista previa activa' },
        );
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudo activar el modo vista previa.',
          );
        }
      } finally {
        setStartingViewAsUserId(null);
      }
    },
    [
      startingViewAsUserId,
      exitingViewAs,
      closeDrawer,
      clearModals,
      clearToasts,
      section,
      settings.features,
      health,
      toast,
    ],
  );

  const handleExitViewAs = useCallback(async () => {
    if (exitingViewAs) return;
    setExitingViewAs(true);
    try {
      const res = await bffClient.stopViewAs();
      if (!res.authenticated || !res.user) {
        throw new Error('No se pudo salir del modo vista previa.');
      }
      settingsDirtyRef.current = false;
      platformManageDirtyRef.current = false;
      setPendingBookingClient(null);
      closeDrawer(true);
      clearModals();
      clearToasts();
      tracker.reset();
      setViewAs(null);
      setUser(res.user);
      toast.info('Volviste a tu cuenta con tus permisos habituales.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo salir de la vista previa.',
        );
      }
    } finally {
      setExitingViewAs(false);
    }
  }, [exitingViewAs, closeDrawer, clearModals, clearToasts, toast]);

  const exitResetRoute = useCallback((nextMode: 'login' | 'forgot') => {
    setLoginInitialMode(nextMode);
    setResetRoute({ active: false, token: '' });
    try {
      window.history.replaceState({}, '', '/');
    } catch {
      // ignore history errors
    }
  }, []);

  if (resetRoute.active) {
    return (
      <ResetPasswordView
        initialToken={resetRoute.token}
        health={health}
        onBackToLogin={() => exitResetRoute('login')}
        onRequestNewLink={() => exitResetRoute('forgot')}
      />
    );
  }

  if (!authChecked) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <div className="stack-md">
            <Skeleton variant="line-lg" />
            <Skeleton variant="line" />
            <Skeleton variant="line-sm" />
          </div>
          <p className="text-sm text-muted">Cargando tu espacio de trabajo...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        key={loginInitialMode}
        health={health}
        authError={authError}
        initialMode={loginInitialMode}
        onLoginSuccess={handleLoginSuccess}
      />
    );
  }

  return (
    <PublishStatusProvider
      user={user}
      viewAs={viewAs}
      features={settings.features}
      health={health}
      settingsLoading={settingsLoading}
    >
      <AppLayout
      key={`${user.tenant_id ?? 'no-tenant'}:${user.id}:${viewAs?.targetUser.id ?? 'self'}`}
      active={section}
      onSelect={(next) => {
        void handleSelectSection(next);
      }}
      user={user}
      viewAs={viewAs}
      onLogout={handleLogout}
      onChangePassword={() => openChangePasswordModal(false)}
      onExitImpersonation={() => {
        void handleSwitchTenant(null);
      }}
      exitingImpersonation={switchingTenant}
      onExitViewAs={() => {
        void handleExitViewAs();
      }}
      exitingViewAs={exitingViewAs}
      health={health}
      healthLoading={healthLoading}
      onRefreshHealth={checkHealth}
    >
      {suspendedBillingOnly && (
        <div className="suspended-banner" role="alert">
          <div className="suspended-banner-content">
            <AlertTriangle size={20} className="suspended-banner-icon" aria-hidden="true" />
            <div className="stack-2xs min-w-0">
              <strong className="text-sm">
                Cuenta y sitio web suspendidos por pago pendiente
              </strong>
              <span className="text-xs">
                Tus datos permanecen seguros. Regulariza tu suscripción en <strong>Mi Plan</strong>{' '}
                para reactivar el acceso completo y tu sitio web de forma automática.
              </span>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            isLoading={refreshingAccountStatus}
            onClick={() => void handleRefreshAccountStatus()}
          >
            Ya pagué / Actualizar estado
          </Button>
        </div>
      )}
      <Suspense
        fallback={
          <div className="stack-md">
            <Skeleton variant="line-lg" />
            <Skeleton variant="line" />
            <Skeleton variant="line-sm" />
          </div>
        }
      >
      {section === 'dashboard' && !suspendedBillingOnly && (
        <DashboardView
          user={user}
          health={health}
          onNavigate={(next) => {
            void handleSelectSection(next);
          }}
        />
      )}
      {section === 'clients' && canAccessSection(user, 'clients', settings.features, health) && (
        <ClientsView
          user={user}
          health={health}
          onScheduleBooking={(client) => {
            closeDrawer(true);
            setPendingBookingClient(client);
            setSection('bookings');
          }}
        />
      )}
      {section === 'catalog' && canAccessSection(user, 'catalog', settings.features, health) && (
        <CatalogView
          user={user}
          health={health}
          onManageStock={(item) => {
            closeDrawer(true);
            setPendingInventoryItem(item);
            setSection('inventory');
          }}
        />
      )}
      {section === 'inventory' &&
        canAccessSection(user, 'inventory', settings.features, health) && (
          <InventoryView
            user={user}
            health={health}
            initialCatalogItem={pendingInventoryItem}
            onConsumeInitialCatalogItem={() => setPendingInventoryItem(null)}
          />
        )}
      {section === 'bookings' && canAccessSection(user, 'bookings', settings.features, health) && (
        <BookingsView
          user={user}
          health={health}
          initialBookingClient={pendingBookingClient}
          onConsumeInitialBookingClient={() => setPendingBookingClient(null)}
        />
      )}
      {section === 'billing' && canAccessSection(user, 'billing', settings.features, health) && (
        <BillingView user={user} health={health} />
      )}
      {section === 'offers' && canAccessSection(user, 'offers', settings.features, health) && (
        <OffersView user={user} health={health} />
      )}
      {section === 'notifications' &&
        canAccessSection(user, 'notifications', settings.features, health) && (
          <NotificationsView user={user} mode="tenant" />
        )}
      {section === 'content' && canAccessSection(user, 'content', settings.features, health) && (
        <ContentView user={user} />
      )}
      {section === 'site-sections' &&
        canAccessSection(user, 'site-sections', settings.features, health) && (
          <SiteSectionsView user={user} />
        )}
      {section === 'gallery' && canAccessSection(user, 'gallery', settings.features, health) && (
        <GalleryView user={user} />
      )}
      {section === 'media' && canAccessSection(user, 'media', settings.features, health) && (
        <MediaView user={user} />
      )}
      {section === 'telemetry' &&
        canAccessSection(user, 'telemetry', settings.features, health) && <TelemetryView />}
      {section === 'identity' && canAccessSection(user, 'identity', settings.features, health) && (
        <IdentityView
          user={user}
          viewAsActive={Boolean(viewAs?.active)}
          startingViewAsUserId={startingViewAsUserId}
          onStartViewAs={handleStartViewAs}
        />
      )}
      {section === 'customer-auth' &&
        canAccessSection(user, 'customer-auth', settings.features, health) && (
          <CustomerAuthView
            user={user}
            health={health}
            onDirtyChange={handleCustomerAuthDirtyChange}
          />
        )}
      {section === 'publishing' &&
        canAccessSection(user, 'publishing', settings.features, health) && <PublishingView />}
      {section === 'settings' && canAccessSection(user, 'settings', settings.features, health) && (
        <SettingsView user={user} onDirtyChange={handleSettingsDirtyChange} />
      )}
      {section === 'my-plan' && canAccessSection(user, 'my-plan', settings.features, health) && (
        <MyPlanView user={user} />
      )}
      {section === 'platform-tenants' &&
        canAccessSection(user, 'platform-tenants', settings.features, health) && (
          <PlatformTenantsView
            user={user}
            switchingTenant={switchingTenant}
            onOperateTenant={(tenant) => {
              void handleSwitchTenant(tenant.id);
            }}
            onActiveTenantUpdated={() => {
              void checkSession();
            }}
            onManageDirtyChange={handlePlatformManageDirtyChange}
          />
        )}
      {section === 'platform-billing' &&
        canAccessSection(user, 'platform-billing', settings.features, health) && (
          <PlatformBillingView />
        )}
      {section === 'platform-notifications' &&
        canAccessSection(user, 'platform-notifications', settings.features, health) && (
          <NotificationsView user={user} mode="platform" />
        )}
      </Suspense>
      </AppLayout>
    </PublishStatusProvider>
  );
}

export default App;
