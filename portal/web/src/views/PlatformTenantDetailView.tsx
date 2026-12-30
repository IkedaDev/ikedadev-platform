import {
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  Check,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Palette,
  PauseCircle,
  PlayCircle,
  Plus,
  Settings2,
  Trash2,
  UserPlus,
  Users,
  Wand2,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { ApiKeyScopeSelector, isScopeAllowedForFeatures } from '../components/identity/ApiKeyScopeSelector';
import { PlatformBillingTab } from '../components/platform/PlatformBillingTab';
import { PlatformBillingWebhooksPanel } from '../components/platform/PlatformBillingWebhooksPanel';
import { PlatformDeploymentTab } from '../components/platform/PlatformDeploymentTab';
import {
  CURRENCY_OPTIONS,
  LANGUAGE_OPTIONS,
  MODULE_OPTIONS,
  TIMEZONE_OPTIONS,
  generateSecurePassword,
  getTenantBranding,
  getTenantFeatures,
  getTenantLocale,
  type ExplicitTenantFeatures,
  type FeatureKey,
} from '../components/platform/platformHelpers';
import { DeployHooksPanel } from '../components/shared/DeployHooksPanel';
import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  PlatformTenant,
  PublishWebhook,
  TenantUser,
} from '../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Tabs,
  formatDateTime,
  useModal,
  useToast,
} from '../ui';

type ManageTab =
  | 'general'
  | 'modules'
  | 'users'
  | 'api-keys'
  | 'webhooks'
  | 'deployment'
  | 'billing';

const TENANT_WEBHOOK_EVENTS = ['tenant.features.updated', 'tenant.status.updated'] as const;
const TENANT_WEBHOOK_MODES = ['DEBOUNCED', 'MANUAL'] as const;

export interface PlatformTenantDetailViewProps {
  tenant: PlatformTenant;
  currentUserTenantId: string | null;
  homeTenantId: string | null;
  switchingTenant?: boolean;
  onOperateTenant?: (tenant: PlatformTenant) => void;
  onDirtyChange: (dirty: boolean) => void;
  onTenantUpdated: (updated: PlatformTenant) => void;
  onBack: () => void;
}

function OneTimeSecretModal({
  title,
  secretLabel,
  secretValue,
  email,
  onClose,
}: {
  title: string;
  secretLabel: string;
  secretValue: string;
  email?: string;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secretValue);
      setCopied(true);
      toast.success(`${secretLabel} copiado al portapapeles.`);
    } catch {
      toast.error('No se pudo copiar automáticamente.');
    }
  };

  return (
    <div className="stack-md">
      <div className="alert-banner alert-banner-warning" role="status">
        <div className="alert-banner-body">
          {title}. Este valor se muestra <strong>una sola vez</strong>; guárdalo ahora en un
          lugar seguro.
        </div>
      </div>

      {email && (
        <div className="platform-credential-row">
          <div className="min-w-0">
            <div className="text-xs text-muted">Correo</div>
            <code className="platform-code-value">{email}</code>
          </div>
        </div>
      )}

      <div className="platform-credential-row">
        <div className="min-w-0">
          <div className="text-xs text-muted">{secretLabel}</div>
          <code className="platform-code-value">{secretValue}</code>
        </div>
        <Button
          variant="primary"
          size="sm"
          icon={copied ? <Check size={14} /> : <Copy size={14} />}
          onClick={() => void handleCopy()}
        >
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>

      <div className="row-end">
        <Button variant="secondary" onClick={onClose}>
          Cerrar
        </Button>
      </div>
    </div>
  );
}

function isSafePreviewUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function PlatformTenantDetailView({
  tenant: initialTenant,
  currentUserTenantId,
  homeTenantId,
  switchingTenant = false,
  onOperateTenant,
  onDirtyChange,
  onTenantUpdated,
  onBack,
}: PlatformTenantDetailViewProps) {
  const { toast } = useToast();
  const { confirm, openModal, closeModal } = useModal();

  const [tenant, setTenant] = useState<PlatformTenant>(initialTenant);
  const [tab, setTab] = useState<ManageTab>('general');
  const [copiedId, setCopiedId] = useState(false);

  const isHomeTenant =
    Boolean(homeTenantId) && tenant.id.toLowerCase() === homeTenantId?.toLowerCase();
  const isCurrentTenant =
    Boolean(currentUserTenantId) && tenant.id.toLowerCase() === currentUserTenantId?.toLowerCase();
  const isOwnTenant = isHomeTenant || isCurrentTenant;

  // Tab 1: General & Status
  const initialLocale = getTenantLocale(initialTenant);
  const [name, setName] = useState(initialTenant.name);
  const [slug, setSlug] = useState(initialTenant.slug);
  const [currency, setCurrency] = useState(initialLocale.currency);
  const [timezone, setTimezone] = useState(initialLocale.timezone);
  const [language, setLanguage] = useState(initialLocale.language);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);

  // Tab 2: Modules & Branding
  const initialBranding = getTenantBranding(initialTenant);
  const [features, setFeatures] = useState<ExplicitTenantFeatures>(() =>
    getTenantFeatures(initialTenant),
  );
  const [primaryColor, setPrimaryColor] = useState(initialBranding.primaryColor);
  const [accentColor, setAccentColor] = useState(initialBranding.accentColor);
  const [logoUrl, setLogoUrl] = useState(initialBranding.logoUrl);
  const [savingModules, setSavingModules] = useState(false);

  // Tab 3: Users
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [showNewUserForm, setShowNewUserForm] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<'tenant:admin' | 'tenant:member'>('tenant:admin');
  const [newUserPassword, setNewUserPassword] = useState(() => generateSecurePassword(16));
  const [showUserPwd, setShowUserPwd] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Tab 4: API Keys
  const [apiKeys, setApiKeys] = useState<ApiKeySummary[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysLoaded, setKeysLoaded] = useState(false);
  const [showNewKeyForm, setShowNewKeyForm] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>(() =>
    ['crm:write', 'bookings:write'].filter((s) =>
      isScopeAllowedForFeatures(s, getTenantFeatures(initialTenant)),
    ),
  );
  const [scopeCatalog, setScopeCatalog] = useState<ApiKeyScopeCatalog | null>(null);
  const [creatingKey, setCreatingKey] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);

  // Tab 5: Tenant Lifecycle Deploy Hooks (Site Rebuild)
  const [webhooks, setWebhooks] = useState<PublishWebhook[]>([]);
  const [webhooksLoading, setWebhooksLoading] = useState(false);
  const [webhooksLoaded, setWebhooksLoaded] = useState(false);
  const [webhookSubTab, setWebhookSubTab] = useState<'ssg' | 'billing'>('ssg');
  const [billingWebhooksCount, setBillingWebhooksCount] = useState<number | null>(null);

  const activeModulesCount = useMemo(
    () => MODULE_OPTIONS.filter((m) => features[m.key]).length,
    [features],
  );

  const currentBranding = useMemo(() => getTenantBranding(tenant), [tenant]);

  useEffect(() => {
    let active = true;
    void bffClient
      .listApiKeyScopes()
      .then((catalog) => {
        if (active) setScopeCatalog(catalog);
      })
      .catch(() => {
        // Fallback catalog built into ApiKeyScopeSelector
      });
    return () => {
      active = false;
    };
  }, []);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const list = await bffClient.listPlatformTenantUsers(tenant.id);
      setUsers(list);
      setUsersLoaded(true);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar los usuarios.');
      }
    } finally {
      setUsersLoading(false);
    }
  }, [tenant.id, toast]);

  const loadApiKeys = useCallback(async () => {
    setKeysLoading(true);
    try {
      const list = await bffClient.listPlatformTenantApiKeys(tenant.id);
      setApiKeys(list);
      setKeysLoaded(true);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las API Keys.');
      }
    } finally {
      setKeysLoading(false);
    }
  }, [tenant.id, toast]);

  const loadWebhooks = useCallback(async () => {
    setWebhooksLoading(true);
    try {
      const list = await bffClient.listPlatformTenantWebhooks(tenant.id);
      setWebhooks(list);
      setWebhooksLoaded(true);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudieron cargar los Deploy Hooks.');
      }
    } finally {
      setWebhooksLoading(false);
    }
  }, [tenant.id, toast]);

  useEffect(() => {
    if (tab === 'users' && !usersLoaded && !usersLoading) {
      void loadUsers();
    }
    if (tab === 'api-keys' && !keysLoaded && !keysLoading) {
      void loadApiKeys();
    }
    if (tab === 'webhooks' && !webhooksLoaded && !webhooksLoading) {
      void loadWebhooks();
    }
  }, [
    tab,
    usersLoaded,
    usersLoading,
    loadUsers,
    keysLoaded,
    keysLoading,
    loadApiKeys,
    webhooksLoaded,
    webhooksLoading,
    loadWebhooks,
  ]);

  const handleCopyTenantId = async () => {
    try {
      await navigator.clipboard.writeText(tenant.id);
      setCopiedId(true);
      toast.success('ID del negocio copiado al portapapeles.');
      window.setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error('No se pudo copiar el ID.');
    }
  };

  const handleSaveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) {
      toast.error('Nombre y slug son obligatorios.');
      return;
    }
    setSavingGeneral(true);
    try {
      const updated = await bffClient.updatePlatformTenant(tenant.id, {
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
        locale: { currency, timezone, language },
      });
      setTenant(updated);
      onDirtyChange(false);
      onTenantUpdated(updated);
      toast.success('Datos generales actualizados.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error actualizando el negocio.');
      }
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleToggleStatus = async () => {
    if (isOwnTenant) return;
    const isActive = tenant.status === 'ACTIVE';
    const nextStatus = isActive ? 'SUSPENDED' : 'ACTIVE';
    const ok = await confirm({
      title: isActive ? `Suspender "${tenant.name}"` : `Reactivar "${tenant.name}"`,
      message: isActive
        ? 'Los usuarios y API Keys de este negocio no podrán operar hasta que sea reactivado. ¿Deseas continuar?'
        : 'El negocio volverá a estar activo inmediatamente y sus usuarios podrán iniciar sesión. ¿Deseas continuar?',
      variant: isActive ? 'danger' : 'primary',
      confirmLabel: isActive ? 'Suspender negocio' : 'Reactivar negocio',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setTogglingStatus(true);
    try {
      const updated = await bffClient.updatePlatformTenant(tenant.id, { status: nextStatus });
      setTenant(updated);
      onTenantUpdated(updated);
      toast.success(
        nextStatus === 'SUSPENDED'
          ? `Negocio "${updated.name}" suspendido.`
          : `Negocio "${updated.name}" reactivado.`,
      );
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
      }
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleSaveModules = async (e: FormEvent) => {
    e.preventDefault();
    setSavingModules(true);
    try {
      const updated = await bffClient.updatePlatformTenant(tenant.id, {
        features,
        branding: {
          primaryColor,
          accentColor,
          logoUrl: logoUrl.trim(),
        },
      });
      setTenant(updated);
      onDirtyChange(false);
      onTenantUpdated(updated);
      toast.success('Módulos y branding actualizados.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'Error guardando módulos y branding.');
      }
    } finally {
      setSavingModules(false);
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim() || !newUserEmail.trim()) {
      toast.error('Nombre y correo son obligatorios.');
      return;
    }
    const pwd = newUserPassword.trim();
    if (pwd && pwd.length < 8) {
      toast.error('La contraseña temporal debe tener al menos 8 caracteres.');
      return;
    }
    setCreatingUser(true);
    try {
      const created = await bffClient.createPlatformTenantUser(tenant.id, {
        full_name: newUserName.trim(),
        email: newUserEmail.trim(),
        initial_password: pwd || undefined,
        roles: [newUserRole],
        must_change_password: true,
      });
      setUsers((prev) => [created.user, ...prev]);
      setShowNewUserForm(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword(generateSecurePassword(16));
      toast.success(`Usuario "${created.user.full_name}" creado en ${tenant.name}.`);

      const visiblePassword = created.generated_password || pwd;
      if (visiblePassword) {
        openModal({
          title: 'Credenciales de acceso creadas',
          size: 'sm',
          content: (
            <OneTimeSecretModal
              title={`Usuario creado para ${tenant.name} (deberá cambiar contraseña al ingresar)`}
              secretLabel="Contraseña temporal"
              secretValue={visiblePassword}
              email={created.user.email}
              onClose={() => closeModal()}
            />
          ),
        });
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear el usuario.');
      }
    } finally {
      setCreatingUser(false);
    }
  };

  const handleDeleteUser = async (targetUser: TenantUser) => {
    const ok = await confirm({
      title: `Eliminar usuario "${targetUser.full_name}"`,
      message: `Se revocarán las sesiones activas de ${targetUser.email} y perderá acceso a ${tenant.name}.`,
      variant: 'danger',
      confirmLabel: 'Eliminar usuario',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyUserId(targetUser.id);
    try {
      await bffClient.deletePlatformTenantUser(tenant.id, targetUser.id);
      setUsers((prev) => prev.filter((u) => u.id !== targetUser.id));
      toast.success(`Usuario "${targetUser.full_name}" eliminado.`);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el usuario.');
      }
    } finally {
      setBusyUserId(null);
    }
  };

  const handleCreateApiKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) {
      toast.error('El nombre de la API Key es obligatorio.');
      return;
    }
    setCreatingKey(true);
    try {
      const created = await bffClient.createPlatformTenantApiKey(tenant.id, {
        name: newKeyName.trim(),
        scopes: newKeyScopes,
      });
      setApiKeys((prev) => [created.key, ...prev]);
      setShowNewKeyForm(false);
      setNewKeyName('');
      toast.success(`API Key "${created.key.name}" emitida.`);

      openModal({
        title: 'API Key creada',
        size: 'sm',
        content: (
          <OneTimeSecretModal
            title={`API Key "${created.key.name}" creada para ${tenant.name}`}
            secretLabel="Secreto (X-Api-Key)"
            secretValue={created.raw_key}
            onClose={() => closeModal()}
          />
        ),
      });
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear la API Key.');
      }
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeApiKey = async (key: ApiKeySummary) => {
    const ok = await confirm({
      title: `Revocar API Key "${key.name}"`,
      message:
        'Las integraciones que utilicen esta llave dejarán de autenticarse de inmediato. ¿Deseas revocarla?',
      variant: 'danger',
      confirmLabel: 'Revocar llave',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyKeyId(key.id);
    try {
      await bffClient.revokePlatformTenantApiKey(tenant.id, key.id);
      setApiKeys((prev) =>
        prev.map((k) =>
          k.id === key.id ? { ...k, is_active: false, revoked_at: new Date().toISOString() } : k,
        ),
      );
      toast.success(`API Key "${key.name}" revocada.`);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo revocar la API Key.');
      }
    } finally {
      setBusyKeyId(null);
    }
  };

  const toggleFeature = (key: FeatureKey) => {
    setFeatures((prev) => ({ ...prev, [key]: !prev[key] }));
    onDirtyChange(true);
  };

  const isActive = tenant.status === 'ACTIVE';

  return (
    <div className="stack-lg">
      {/* Breadcrumb & Back Navigation */}
      <div className="platform-detail-breadcrumb">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={<ArrowLeft size={15} />}
          onClick={onBack}
        >
          Volver a Negocios
        </Button>
        <span className="text-xs text-muted" aria-hidden="true">
          /
        </span>
        <span className="text-xs text-muted truncate">{tenant.name}</span>
      </div>

      {/* Tenant Hero Header Card */}
      <div className="card platform-detail-hero">
        <div className="platform-detail-hero-main">
          <div className="platform-detail-avatar" aria-hidden="true">
            {isSafePreviewUrl(currentBranding.logoUrl) ? (
              <img
                src={currentBranding.logoUrl}
                alt=""
                className="platform-detail-avatar-img"
              />
            ) : (
              <Building2 size={22} />
            )}
          </div>

          <div className="stack-xs min-w-0">
            <div className="row-xs row-wrap">
              <h1 className="page-title truncate">{currentBranding.displayName || tenant.name}</h1>
              <StatusBadge
                label={isActive ? 'Activo' : 'Suspendido'}
                tone={isActive ? 'emerald' : 'red'}
              />
              {isHomeTenant && <StatusBadge label="Tu negocio" tone="blue" />}
              {isCurrentTenant && !isHomeTenant && (
                <StatusBadge label="Operando aquí" tone="amber" />
              )}
            </div>
            <div className="platform-detail-meta row-wrap">
              <code className="platform-slug-code">{tenant.slug}</code>
              <span className="text-xs text-muted">
                Creado: {formatDateTime(tenant.created_at)}
              </span>
              <span className="text-xs text-muted">
                {activeModulesCount} de {MODULE_OPTIONS.length} módulos activos
              </span>
            </div>
          </div>
        </div>

        <div className="row-xs row-wrap">
          {onOperateTenant && isActive && !isCurrentTenant && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<ArrowRightLeft size={14} />}
              disabled={switchingTenant}
              isLoading={switchingTenant}
              onClick={() => onOperateTenant(tenant)}
            >
              Operar en este negocio
            </Button>
          )}
        </div>
      </div>

      {/* Full-Width Section Tabs */}
      <Tabs<ManageTab>
        variant="underline"
        ariaLabel="Gestión del negocio"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'general', label: 'General', icon: <Settings2 size={15} /> },
          {
            id: 'modules',
            label: 'Módulos y Branding',
            icon: <Palette size={15} />,
            badge: `${activeModulesCount}/${MODULE_OPTIONS.length}`,
          },
          {
            id: 'users',
            label: 'Usuarios',
            icon: <Users size={15} />,
            badge: usersLoaded ? users.length : undefined,
          },
          {
            id: 'api-keys',
            label: 'API Keys',
            icon: <KeyRound size={15} />,
            badge: keysLoaded ? apiKeys.length : undefined,
          },
          {
            id: 'webhooks',
            label: 'Webhooks del Negocio',
            icon: <Webhook size={15} />,
            badge:
              webhooksLoaded || billingWebhooksCount !== null
                ? webhooks.length + (billingWebhooksCount ?? 0)
                : undefined,
          },
          {
            id: 'deployment',
            label: 'Sitio Web / Despliegue',
            icon: <Globe size={15} />,
          },
          { id: 'billing', label: 'Suscripción y Cobro', icon: <CreditCard size={15} /> },
        ]}
      />

      {/* TAB 1: General & Status */}
      {tab === 'general' && (
        <div className="settings-layout">
          <form className="card" onSubmit={handleSaveGeneral}>
            <div className="card-header">
              <div>
                <h2 className="card-title">Información general y configuración regional</h2>
                <p className="card-subtitle">
                  Identidad base, moneda por defecto, zona horaria e idioma del negocio.
                </p>
              </div>
            </div>

            <div className="form-grid-2">
              <Input
                label="Nombre del negocio"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  onDirtyChange(true);
                }}
              />
              <Input
                label="Slug"
                required
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  onDirtyChange(true);
                }}
              />
            </div>

            <div className="form-grid-3">
              <Select
                label="Moneda"
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value);
                  onDirtyChange(true);
                }}
              >
                {CURRENCY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Zona horaria"
                value={timezone}
                onChange={(e) => {
                  setTimezone(e.target.value);
                  onDirtyChange(true);
                }}
              >
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Idioma"
                value={language}
                onChange={(e) => {
                  setLanguage(e.target.value);
                  onDirtyChange(true);
                }}
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="row-end">
              <Button type="submit" variant="primary" isLoading={savingGeneral}>
                Guardar cambios
              </Button>
            </div>
          </form>

          <div className="stack-md">
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Resumen técnico</h2>
                  <p className="card-subtitle">Identificadores internos del tenant.</p>
                </div>
              </div>

              <div className="stack-sm">
                <div className="platform-credential-row">
                  <div className="min-w-0">
                    <div className="text-xs text-muted">Tenant ID</div>
                    <code className="platform-code-value">{tenant.id}</code>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={copiedId ? <Check size={14} /> : <Copy size={14} />}
                    onClick={() => void handleCopyTenantId()}
                  >
                    {copiedId ? 'Copiado' : 'Copiar'}
                  </Button>
                </div>

                <div className="row-between text-sm">
                  <span className="text-muted">Slug</span>
                  <code className="platform-slug-code">{tenant.slug}</code>
                </div>
                <div className="row-between text-sm">
                  <span className="text-muted">Fecha de alta</span>
                  <span>{formatDateTime(tenant.created_at)}</span>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Estado operativo del negocio</h2>
                  <p className="card-subtitle">
                    {isOwnTenant
                      ? 'Este es tu negocio activo actual. Por seguridad no puedes suspenderlo desde tu propia sesión.'
                      : isActive
                        ? 'Suspender el negocio bloquea el acceso de sus usuarios y API Keys sin eliminar sus datos.'
                        : 'Este negocio se encuentra suspendido. Reactívalo para restablecer el acceso inmediatamente.'}
                  </p>
                </div>
              </div>

              <div className="row-between row-wrap">
                <StatusBadge
                  label={isActive ? 'Operativo (Activo)' : 'Acceso bloqueado (Suspendido)'}
                  tone={isActive ? 'emerald' : 'red'}
                />
                <Button
                  type="button"
                  variant={isActive ? 'danger' : 'primary'}
                  size="sm"
                  disabled={isOwnTenant}
                  isLoading={togglingStatus}
                  icon={isActive ? <PauseCircle size={15} /> : <PlayCircle size={15} />}
                  onClick={() => void handleToggleStatus()}
                >
                  {isActive ? 'Suspender negocio' : 'Reactivar negocio'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Modules & Branding */}
      {tab === 'modules' && (
        <form className="stack-lg" onSubmit={handleSaveModules}>
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Módulos habilitados</h2>
                <p className="card-subtitle">
                  Activa o desactiva los módulos comerciales contratados por este negocio.
                </p>
              </div>
              <StatusBadge
                label={`${activeModulesCount} de ${MODULE_OPTIONS.length} activos`}
                tone="blue"
              />
            </div>

            <div className="platform-toggle-grid-wide">
              {MODULE_OPTIONS.map((mod) => (
                <Checkbox
                  key={mod.key}
                  wrapperClassName="platform-toggle-card"
                  checked={features[mod.key]}
                  onChange={() => toggleFeature(mod.key)}
                >
                  <span className="platform-toggle-meta">
                    <span className="platform-toggle-title">{mod.label}</span>
                    <span className="text-xs text-muted">{mod.description}</span>
                  </span>
                </Checkbox>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Branding del negocio</h2>
                <p className="card-subtitle">
                  Colores de identidad visual y logotipo aplicados al portal del tenant.
                </p>
              </div>
            </div>

            <div className="form-grid-2">
              <div className="stack-xs">
                <label className="field-label" htmlFor="manage-primary-color">
                  Color primario
                </label>
                <div className="platform-color-row">
                  <input
                    id="manage-primary-color"
                    type="color"
                    className="platform-color-picker"
                    value={primaryColor}
                    onChange={(e) => {
                      setPrimaryColor(e.target.value);
                      onDirtyChange(true);
                    }}
                  />
                  <Input
                    value={primaryColor}
                    onChange={(e) => {
                      setPrimaryColor(e.target.value);
                      onDirtyChange(true);
                    }}
                    aria-label="Hexadecimal color primario"
                  />
                </div>
              </div>

              <div className="stack-xs">
                <label className="field-label" htmlFor="manage-accent-color">
                  Color de acento
                </label>
                <div className="platform-color-row">
                  <input
                    id="manage-accent-color"
                    type="color"
                    className="platform-color-picker"
                    value={accentColor}
                    onChange={(e) => {
                      setAccentColor(e.target.value);
                      onDirtyChange(true);
                    }}
                  />
                  <Input
                    value={accentColor}
                    onChange={(e) => {
                      setAccentColor(e.target.value);
                      onDirtyChange(true);
                    }}
                    aria-label="Hexadecimal color de acento"
                  />
                </div>
              </div>
            </div>

            <div className="platform-logo-field-row">
              <div className="min-w-0">
                <Input
                  label="URL del logo (opcional)"
                  placeholder="https://cdn.negocio.cl/logo.webp"
                  value={logoUrl}
                  onChange={(e) => {
                    setLogoUrl(e.target.value);
                    onDirtyChange(true);
                  }}
                />
              </div>
              {isSafePreviewUrl(logoUrl) && (
                <div className="platform-logo-preview">
                  <img src={logoUrl.trim()} alt="Vista previa del logo" />
                </div>
              )}
            </div>

            <div className="row-end">
              <Button type="submit" variant="primary" isLoading={savingModules}>
                Guardar módulos y branding
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: Users */}
      {tab === 'users' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Usuarios de {tenant.name}</h2>
              <p className="card-subtitle">
                Administra los administradores y colaboradores con acceso a este negocio ({users.length}).
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<UserPlus size={14} />}
              onClick={() => setShowNewUserForm((prev) => !prev)}
            >
              {showNewUserForm ? 'Cancelar' : 'Nuevo usuario'}
            </Button>
          </div>

          {showNewUserForm && (
            <form className="platform-inline-card stack-sm" onSubmit={handleCreateUser}>
              <div className="form-grid-2">
                <Input
                  label="Nombre completo"
                  required
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                />
                <Input
                  label="Correo electrónico"
                  type="email"
                  required
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                />
              </div>
              <div className="form-grid-2">
                <Select
                  label="Rol"
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as 'tenant:admin' | 'tenant:member')}
                >
                  <option value="tenant:admin">Administrador del negocio (tenant:admin)</option>
                  <option value="tenant:member">Colaborador (tenant:member)</option>
                </Select>
                <div className="input-action-row">
                  <Input
                    label="Contraseña temporal"
                    type={showUserPwd ? 'text' : 'password'}
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                  />
                  <div className="row-xs platform-pwd-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={showUserPwd ? <EyeOff size={14} /> : <Eye size={14} />}
                      onClick={() => setShowUserPwd((p) => !p)}
                      aria-label={showUserPwd ? 'Ocultar' : 'Mostrar'}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<Wand2 size={14} />}
                      onClick={() => {
                        setNewUserPassword(generateSecurePassword(16));
                        setShowUserPwd(true);
                      }}
                      title="Generar contraseña segura"
                      aria-label="Generar contraseña segura"
                    />
                  </div>
                </div>
              </div>
              <div className="row-end">
                <Button type="submit" variant="primary" size="sm" isLoading={creatingUser}>
                  Crear usuario
                </Button>
              </div>
            </form>
          )}

          {usersLoading ? (
            <div className="stack-sm">
              <Skeleton variant="line-lg" />
              <Skeleton variant="line-lg" />
              <Skeleton variant="line-lg" />
            </div>
          ) : users.length === 0 ? (
            <EmptyState
              icon={<Users size={28} />}
              title="Sin usuarios activos"
              description="Aún no hay usuarios registrados en este negocio."
              action={
                !showNewUserForm ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<UserPlus size={14} />}
                    onClick={() => setShowNewUserForm(true)}
                  >
                    Crear primer usuario
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="stack-xs">
              {users.map((u) => (
                <div key={u.id} className="platform-list-row">
                  <div className="min-w-0">
                    <div className="row-xs row-wrap">
                      <strong className="text-sm">{u.full_name}</strong>
                      <StatusBadge
                        label={
                          u.roles.includes('platform:admin')
                            ? 'Super Admin'
                            : u.roles.includes('tenant:admin')
                              ? 'Admin'
                              : 'Staff'
                        }
                        tone={
                          u.roles.includes('tenant:admin') || u.roles.includes('platform:admin')
                            ? 'emerald'
                            : 'gray'
                        }
                      />
                    </div>
                    <div className="text-xs text-muted truncate">{u.email}</div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="table-action-danger"
                    icon={<Trash2 size={14} />}
                    isLoading={busyUserId === u.id}
                    disabled={busyUserId !== null}
                    onClick={() => void handleDeleteUser(u)}
                    title="Eliminar usuario"
                    aria-label={`Eliminar a ${u.full_name}`}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: API Keys */}
      {tab === 'api-keys' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">API Keys M2M de {tenant.name}</h2>
              <p className="card-subtitle">
                Llaves de integración servidor-a-servidor con permisos acotados a los módulos activos ({apiKeys.length}).
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => setShowNewKeyForm((prev) => !prev)}
            >
              {showNewKeyForm ? 'Cancelar' : 'Nueva API Key'}
            </Button>
          </div>

          {showNewKeyForm && (
            <form className="platform-inline-card stack-sm" onSubmit={handleCreateApiKey}>
              <Input
                label="Nombre de la API Key"
                required
                placeholder="Ej. Integración Sitio Web"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
              />
              <ApiKeyScopeSelector
                catalog={scopeCatalog}
                selectedScopes={newKeyScopes}
                onChange={setNewKeyScopes}
                tenantFeatures={features}
                disabled={creatingKey}
              />
              <div className="row-end">
                <Button type="submit" variant="primary" size="sm" isLoading={creatingKey}>
                  Generar llave
                </Button>
              </div>
            </form>
          )}

          {keysLoading ? (
            <div className="stack-sm">
              <Skeleton variant="line-lg" />
              <Skeleton variant="line-lg" />
              <Skeleton variant="line-lg" />
            </div>
          ) : apiKeys.length === 0 ? (
            <EmptyState
              icon={<KeyRound size={28} />}
              title="Sin API Keys emitidas"
              description="Este negocio aún no tiene llaves M2M configuradas para integraciones externas."
              action={
                !showNewKeyForm ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<Plus size={14} />}
                    onClick={() => setShowNewKeyForm(true)}
                  >
                    Generar primera API Key
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="stack-xs">
              {apiKeys.map((k) => {
                const revoked = !k.is_active || Boolean(k.revoked_at);
                return (
                  <div key={k.id} className="platform-list-row">
                    <div className="min-w-0">
                      <div className="row-xs row-wrap">
                        <strong className="text-sm">{k.name}</strong>
                        <code className="platform-slug-code">{k.key_prefix}…</code>
                        <StatusBadge
                          label={revoked ? 'Revocada' : 'Activa'}
                          tone={revoked ? 'red' : 'emerald'}
                        />
                      </div>
                      <div className="text-xs text-muted">
                        Creada: {formatDateTime(k.created_at)}
                        {k.scopes.length > 0 ? ` · ${k.scopes.length} permisos` : ''}
                      </div>
                    </div>
                    {!revoked && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="table-action-danger"
                        icon={<Trash2 size={14} />}
                        isLoading={busyKeyId === k.id}
                        disabled={busyKeyId !== null}
                        onClick={() => void handleRevokeApiKey(k)}
                        title="Revocar API Key"
                        aria-label={`Revocar ${k.name}`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: Consolidated Tenant Webhooks (SSG Rebuild + Billing Suspension HMAC) */}
      {tab === 'webhooks' && (
        <div className="card stack-lg">
          <Tabs<'ssg' | 'billing'>
            variant="segmented"
            size="sm"
            ariaLabel="Tipo de webhooks del negocio"
            value={webhookSubTab}
            onChange={setWebhookSubTab}
            items={[
              {
                id: 'ssg',
                label: 'Reconstrucción SSG (Plan y Estado)',
                badge: webhooksLoaded ? webhooks.length : undefined,
              },
              {
                id: 'billing',
                label: 'Suspensión por Mora (HMAC)',
                badge: billingWebhooksCount !== null ? billingWebhooksCount : undefined,
              },
            ]}
          />

          {webhookSubTab === 'ssg' ? (
            <DeployHooksPanel
              title="Deploy Hooks del Sitio (Plan y Estado)"
              subtitle="Reconstruye automáticamente el sitio web (Astro / Cloudflare Pages / Vercel / Netlify) cuando cambian los módulos contratados o el estado del negocio."
              scopeLabel="de configuración del negocio"
              infoBanner="Cuando activas o desactivas módulos comerciales (por ejemplo Blog o Catálogo), el Deploy Hook se agendará con una espera mínima de 70 segundos (90 s por defecto) para asegurar que la caché de API Keys haya expirado antes de iniciar el build del sitio."
              availableEvents={TENANT_WEBHOOK_EVENTS}
              allowedTriggerModes={TENANT_WEBHOOK_MODES}
              minCooldownSeconds={70}
              defaultCooldownSeconds={90}
              webhooks={webhooks}
              loading={webhooksLoading}
              canWrite={true}
              onRefresh={() => void loadWebhooks()}
              onCreate={(payload) => bffClient.createPlatformTenantWebhook(tenant.id, payload)}
              onUpdate={(id, payload) =>
                bffClient.updatePlatformTenantWebhook(tenant.id, id, payload)
              }
              onDelete={(id) => bffClient.deletePlatformTenantWebhook(tenant.id, id)}
              onTest={(id) => bffClient.testPlatformTenantWebhook(tenant.id, id)}
              onFlushAll={() => bffClient.flushPlatformTenantWebhooks(tenant.id)}
              onFlushOne={(id) => bffClient.flushPlatformTenantWebhook(tenant.id, id)}
            />
          ) : (
            <PlatformBillingWebhooksPanel
              tenant={tenant}
              onCountChange={setBillingWebhooksCount}
            />
          )}
        </div>
      )}

      {/* TAB 6: Website Provisioning & Deployment (platform:admin only) */}
      {tab === 'deployment' && <PlatformDeploymentTab tenant={tenant} />}

      {/* TAB 7: Platform SaaS Subscription & Suspension Billing Webhooks (platform:admin only) */}
      {tab === 'billing' && (
        <div className="card">
          <PlatformBillingTab tenant={tenant} onDirtyChange={onDirtyChange} />
        </div>
      )}
    </div>
  );
}
