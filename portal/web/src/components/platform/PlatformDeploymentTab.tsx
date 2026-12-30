import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Globe,
  Layers,
  MinusCircle,
  RefreshCw,
  Rocket,
  RotateCcw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CustomDomainStatus,
  PlatformTenant,
  ProvisioningStatus,
  SiteManifestItem,
  TenantDeployment,
} from '../../types/api';
import {
  Button,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useModal,
  useToast,
} from '../../ui';

export interface PlatformDeploymentTabProps {
  tenant: PlatformTenant;
}

const RESERVED_SUBDOMAINS = new Set<string>([
  'portal',
  'portal-qa',
  'api',
  'api-qa',
  'bff',
  'bff-qa',
  'www',
  'mail',
  'admin',
  'auth',
  'cdn',
  'media',
  'edge',
  'static',
  'assets',
  'kropy',
  'kropy-platform',
  'kropy-bff',
  'kropy-portal',
  'kropy-templates',
  'kropy-bootstrap',
  'kropy-tenants',
  'kropy-qa',
  'kropy-prod',
  'platform-bff-qa',
  'ikeda',
]);

const RESERVED_SUBDOMAIN_PREFIXES = ['api-', 'bff-', 'portal-', 'platform-'] as const;

const PROTECTED_WORKER_NAMES = new Set<string>([
  'kropy-templates',
  'kropy-bootstrap',
  'kropy-tenants',
  'ikedadev-platform',
  'anami-web',
]);

const DNS_LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function isReservedLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return (
    RESERVED_SUBDOMAINS.has(normalized) ||
    RESERVED_SUBDOMAIN_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    PROTECTED_WORKER_NAMES.has(normalized)
  );
}

/**
 * Deterministic collision-safe subdomain/worker suggestion matching `portal/bff`.
 */
function suggestSafeSubdomain(slug: string, tenantId: string, domainSuffix: string): string {
  const suffix = domainSuffix.trim().toLowerCase();
  const shortId = tenantId.replace(/[^a-f0-9]/gi, '').slice(0, 4).toLowerCase() || '0000';
  const cleanBase = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  const maxBaseLen = Math.max(1, 63 - suffix.length);
  const baseWithSuffix = `${cleanBase.slice(0, maxBaseLen).replace(/-+$/g, '')}${suffix}`;

  if (
    cleanBase &&
    DNS_LABEL_REGEX.test(baseWithSuffix) &&
    !isReservedLabel(cleanBase) &&
    !isReservedLabel(baseWithSuffix)
  ) {
    return baseWithSuffix;
  }

  const startsWithReservedPrefix = RESERVED_SUBDOMAIN_PREFIXES.some((p) =>
    cleanBase.startsWith(p),
  );
  const safePrefix = !cleanBase
    ? 'site'
    : startsWithReservedPrefix
      ? `site-${cleanBase}`
      : cleanBase;
  const tail = `-${shortId}${suffix}`;
  const maxPrefixLen = Math.max(1, 63 - tail.length);
  return `${safePrefix.slice(0, maxPrefixLen).replace(/-+$/g, '')}${tail}`;
}

/**
 * Resolves enabled commercial modules from `tenant.config.features`,
 * matching `ikeda_core::tenant::resolve_enabled_features_from_json`.
 */
function resolveEnabledTenantFeatures(tenant: PlatformTenant): Set<string> {
  const raw = (tenant.config?.features ?? {}) as Record<string, unknown>;
  const enabled = new Set<string>();

  const defaultOn = ['crm', 'catalog', 'events', 'bookings', 'telemetry', 'media'] as const;
  for (const key of defaultOn) {
    if (raw[key] !== false) {
      enabled.add(key);
    }
  }

  const legacyContent = raw.content !== false;
  const blogEnabled = typeof raw.blog === 'boolean' ? raw.blog : legacyContent;
  const sectionsEnabled = typeof raw.site_sections === 'boolean' ? raw.site_sections : legacyContent;
  if (blogEnabled) enabled.add('blog');
  if (sectionsEnabled) enabled.add('site_sections');

  if (raw.gallery === true) enabled.add('gallery');
  if (raw.billing === true) enabled.add('billing');
  if (raw.notifications === true) enabled.add('notifications');
  if (raw.offers === true) enabled.add('offers');
  if (raw.inventory === true) enabled.add('inventory');
  if (raw.customer_auth === true) enabled.add('customer_auth');

  return enabled;
}

function provisioningBadge(status: ProvisioningStatus): {
  label: string;
  tone: 'emerald' | 'amber' | 'red' | 'blue' | 'gray';
} {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Activo', tone: 'emerald' };
    case 'PROVISIONING':
      return { label: 'Aprovisionando', tone: 'amber' };
    case 'FAILED':
      return { label: 'Error', tone: 'red' };
    case 'PENDING':
      return { label: 'Pendiente', tone: 'blue' };
    case 'DEPROVISIONED':
      return { label: 'Desaprovisionado', tone: 'gray' };
  }
}

function customDomainBadge(status: CustomDomainStatus): {
  label: string;
  tone: 'emerald' | 'amber' | 'red' | 'gray';
} {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Activo', tone: 'emerald' };
    case 'PENDING_DNS':
      return { label: 'Pendiente DNS', tone: 'amber' };
    case 'ERROR':
      return { label: 'Error DNS', tone: 'red' };
    case 'NONE':
      return { label: 'Sin configurar', tone: 'gray' };
  }
}

function tierLabel(tier: string): string {
  switch (tier) {
    case 'template':
      return 'Plantilla';
    case 'semi-custom':
      return 'Semi-Custom';
    case 'enterprise':
      return 'Enterprise';
    default:
      return tier;
  }
}

function runtimeLabel(mode: string): string {
  return mode === 'hybrid-worker' ? 'Híbrido (Worker SSR + API)' : 'Estático (Static-Only)';
}

function deploymentModeLabel(mode: string): string {
  return mode === 'SHARED_EDGE_ENGINE' ? 'Motor Edge Compartido' : 'Worker Dedicado';
}

interface DeleteDeploymentModalContentProps {
  deployment: TenantDeployment;
  onConfirmDelete: () => Promise<void>;
  onCancel: () => void;
}

function DeleteDeploymentModalContent({
  deployment,
  onConfirmDelete,
  onCancel,
}: DeleteDeploymentModalContentProps) {
  const [typedName, setTypedName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const matches = typedName.trim().toLowerCase() === deployment.worker_name.toLowerCase();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches || submitting) return;
    setSubmitting(true);
    try {
      await onConfirmDelete();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={(e) => void handleSubmit(e)}>
      <div className="alert-banner alert-banner-danger" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <div className="alert-banner-body">
          Esta acción eliminará la infraestructura web desplegada en Cloudflare y liberará el
          subdominio automático para volver a aprovisionar desde cero.
        </div>
      </div>

      <div className="stack-xs">
        <strong className="text-sm">Qué se eliminará:</strong>
        <ul className="deployment-delete-list text-xs text-muted">
          <li>
            Worker de Cloudflare{' '}
            <code className="platform-slug-code">{deployment.worker_name}</code>, sus Build
            Triggers y Deploy Hooks.
          </li>
          <li>
            Dominio automático{' '}
            <code className="platform-slug-code">{deployment.default_domain}</code>.
          </li>
          <li>API Key M2M del sitio y webhooks creados automáticamente por el orquestador.</li>
        </ul>
      </div>

      <div className="stack-xs">
        <strong className="text-sm">Qué se conservará intacto:</strong>
        <p className="text-xs text-muted">
          Todos los datos del negocio (clientes, catálogo, ofertas, reservas, secciones web,
          artículos, galería y archivos multimedia en R2) permanecen intactos. Los webhooks
          manuales configurados por el cliente tampoco se eliminan.
        </p>
      </div>

      <Input
        label={`Escribe "${deployment.worker_name}" para confirmar`}
        placeholder={deployment.worker_name}
        value={typedName}
        onChange={(e) => setTypedName(e.target.value)}
        disabled={submitting}
        autoComplete="off"
      />

      <div className="row-end row-xs">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={submitting}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="danger"
          icon={<Trash2 size={14} />}
          isLoading={submitting}
          disabled={!matches || submitting}
        >
          Eliminar aprovisionamiento
        </Button>
      </div>
    </form>
  );
}

export function PlatformDeploymentTab({ tenant }: PlatformDeploymentTabProps) {
  const { toast } = useToast();
  const { confirm, openModal, closeModal } = useModal();

  const [loading, setLoading] = useState(true);
  const [deployment, setDeployment] = useState<TenantDeployment | null>(null);
  const [catalogSites, setCatalogSites] = useState<SiteManifestItem[]>([]);
  const [domainBase, setDomainBase] = useState('ikedadev.com');
  const [domainSuffix, setDomainSuffix] = useState('');
  const [catalogNotConfigured, setCatalogNotConfigured] = useState(false);
  const [provisioningBanner, setProvisioningBanner] = useState<string | null>(null);
  const [provisioningWarnings, setProvisioningWarnings] = useState<string[]>([]);

  // Provisioning form state (when no deployment exists yet)
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [selectedTheme, setSelectedTheme] = useState('default');
  const [workerName, setWorkerName] = useState('');
  const [subdomainInput, setSubdomainInput] = useState('');
  const [subdomainTouched, setSubdomainTouched] = useState(false);
  const [initialCustomDomain, setInitialCustomDomain] = useState('');
  const [provisioning, setProvisioning] = useState(false);

  // Existing deployment actions state
  const [syncing, setSyncing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [customDomainInput, setCustomDomainInput] = useState('');
  const [savingDomain, setSavingDomain] = useState(false);

  const selectedTemplate = useMemo(
    () => catalogSites.find((s) => s.id === selectedTemplateId) ?? null,
    [catalogSites, selectedTemplateId],
  );

  const enabledFeatures = useMemo(() => resolveEnabledTenantFeatures(tenant), [tenant]);

  const templateModulesBreakdown = useMemo(() => {
    if (!selectedTemplate) return { active: [] as string[], skipped: [] as string[] };
    const active: string[] = [];
    const skipped: string[] = [];
    for (const mod of selectedTemplate.supported_modules) {
      if (enabledFeatures.has(mod)) {
        active.push(mod);
      } else {
        skipped.push(mod);
      }
    }
    return { active, skipped };
  }, [selectedTemplate, enabledFeatures]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setCatalogNotConfigured(false);
    setProvisioningBanner(null);

    try {
      const [depResult, catalogResult] = await Promise.allSettled([
        bffClient.getPlatformTenantDeployment(tenant.id),
        bffClient.listPlatformSiteCatalog(),
      ]);

      if (depResult.status === 'fulfilled') {
        setDeployment(depResult.value);
        setCustomDomainInput(depResult.value?.custom_domain ?? '');
        const storedWarnings = Array.isArray(depResult.value?.metadata?.warnings)
          ? (depResult.value?.metadata?.warnings as unknown[]).filter(
              (w): w is string => typeof w === 'string',
            )
          : [];
        setProvisioningWarnings(storedWarnings);
      } else {
        const err = depResult.reason;
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(
            err instanceof Error ? err.message : 'No se pudo cargar el estado del despliegue.',
          );
        }
      }

      if (catalogResult.status === 'fulfilled') {
        const sites = catalogResult.value.sites;
        const cfg = catalogResult.value.provisioning_config;
        const resolvedBase = cfg?.default_domain_base || 'ikedadev.com';
        const resolvedSuffix = cfg?.domain_suffix ?? '';
        setDomainBase(resolvedBase);
        setDomainSuffix(resolvedSuffix);
        setCatalogSites(sites);

        const suggested = suggestSafeSubdomain(tenant.slug, tenant.id, resolvedSuffix);
        setWorkerName(suggested);
        setSubdomainInput(suggested);
        setSubdomainTouched(false);

        if (sites.length > 0) {
          setSelectedTemplateId((prev) => prev || sites[0].id);
          setSelectedTheme((prev) => prev || sites[0].default_theme || 'default');
        }
      } else {
        const suggested = suggestSafeSubdomain(tenant.slug, tenant.id, '');
        setWorkerName(suggested);
        setSubdomainInput(suggested);
        setSubdomainTouched(false);

        const err = catalogResult.reason;
        if (err instanceof BffApiError && err.code === 'PROVISIONING_NOT_CONFIGURED') {
          setCatalogNotConfigured(true);
        } else {
          setProvisioningBanner(
            err instanceof Error
              ? err.message
              : 'No se pudo cargar el catálogo de plantillas.',
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }, [tenant.id, tenant.slug, toast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedTemplate) return;
    if (!selectedTemplate.themes.includes(selectedTheme)) {
      setSelectedTheme(selectedTemplate.default_theme || selectedTemplate.themes[0] || 'default');
    }
  }, [selectedTemplate, selectedTheme]);

  const handleWorkerNameChange = (value: string) => {
    const normalized = value.toLowerCase();
    setWorkerName(normalized);
    if (!subdomainTouched) {
      setSubdomainInput(normalized);
    }
  };

  const handleSubdomainChange = (value: string) => {
    setSubdomainTouched(true);
    setSubdomainInput(value.toLowerCase());
  };

  const handleProvision = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTemplateId) {
      toast.error('Selecciona una plantilla del catálogo antes de aprovisionar.');
      return;
    }

    const suggested = suggestSafeSubdomain(tenant.slug, tenant.id, domainSuffix);
    const effectiveWorker = workerName.trim().toLowerCase() || suggested;
    const effectiveSubdomain = subdomainInput.trim().toLowerCase() || effectiveWorker;

    setProvisioning(true);
    setProvisioningBanner(null);
    setProvisioningWarnings([]);
    try {
      const result = await bffClient.provisionPlatformTenantSite(tenant.id, {
        template_id: selectedTemplateId,
        worker_name: effectiveWorker,
        subdomain: effectiveSubdomain,
        site_theme: selectedTheme,
        custom_domain: initialCustomDomain.trim() || null,
      });
      setDeployment(result.deployment);
      setCustomDomainInput(result.deployment.custom_domain ?? '');
      setProvisioningWarnings(result.warnings);
      toast.success(
        `Sitio web "${result.deployment.default_domain}" aprovisionado y build inicial iniciado.`,
      );
    } catch (err) {
      if (err instanceof BffApiError && err.code === 'PROVISIONING_NOT_CONFIGURED') {
        setProvisioningBanner(
          'El aprovisionamiento automático en Cloudflare Workers no está configurado en este entorno (faltan credenciales server-side en portal/bff).',
        );
      } else if (err instanceof BffApiError && err.code === 'TENANT_NOT_ACTIVE') {
        setProvisioningBanner(
          'El negocio debe estar en estado ACTIVO antes de aprovisionar su sitio web.',
        );
      } else {
        const msg =
          err instanceof Error ? err.message : 'No se pudo aprovisionar el sitio web.';
        setProvisioningBanner(msg);
        toast.error(msg);
      }
      // Refresh deployment in case partial FAILED state was persisted
      void bffClient
        .getPlatformTenantDeployment(tenant.id)
        .then((latest) => {
          if (latest) {
            setDeployment(latest);
            setCustomDomainInput(latest.custom_domain ?? '');
          }
        })
        .catch(() => {});
    } finally {
      setProvisioning(false);
    }
  };

  const handleSync = async () => {
    if (!deployment) return;
    const ok = await confirm({
      title: 'Sincronizar y reconstruir sitio',
      message: `Se resincronizarán variables, secretos condicionales, permisos de API Key y webhooks de "${deployment.default_domain}", y se disparará una nueva compilación en Cloudflare Workers. ¿Deseas continuar?`,
      variant: 'primary',
      confirmLabel: 'Sincronizar y reconstruir',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setSyncing(true);
    setProvisioningBanner(null);
    try {
      const result = await bffClient.syncPlatformTenantSite(tenant.id);
      setDeployment(result.deployment);
      setProvisioningWarnings(result.warnings);
      toast.success('Sitio sincronizado y reconstrucción iniciada en Cloudflare.');
    } catch (err) {
      if (err instanceof BffApiError && err.code === 'PROVISIONING_NOT_CONFIGURED') {
        setProvisioningBanner(
          'Las credenciales de Cloudflare Workers no están configuradas en este entorno.',
        );
      } else {
        const msg =
          err instanceof Error ? err.message : 'No se pudo sincronizar el sitio web.';
        setProvisioningBanner(msg);
        toast.error(msg);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleRetryProvision = async () => {
    if (!deployment) return;
    const ok = await confirm({
      title: 'Reintentar aprovisionamiento',
      message: `Se reanudará el aprovisionamiento de "${deployment.worker_name}" sin duplicar webhooks ni secciones ya importadas. ¿Deseas reintentar?`,
      variant: 'primary',
      confirmLabel: 'Reintentar ahora',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setRetrying(true);
    setProvisioningBanner(null);
    try {
      const result = await bffClient.provisionPlatformTenantSite(tenant.id, {
        template_id: deployment.template_id,
        worker_name: deployment.worker_name,
        site_theme: deployment.site_theme,
        custom_domain: deployment.custom_domain,
      });
      setDeployment(result.deployment);
      setProvisioningWarnings(result.warnings);
      toast.success('Aprovisionamiento completado correctamente.');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'El reintento de aprovisionamiento falló.';
      setProvisioningBanner(msg);
      toast.error(msg);
      void bffClient
        .getPlatformTenantDeployment(tenant.id)
        .then((latest) => {
          if (latest) setDeployment(latest);
        })
        .catch(() => {});
    } finally {
      setRetrying(false);
    }
  };

  const handleOpenDeleteModal = () => {
    if (!deployment) return;
    const currentDeployment = deployment;
    const modalId = openModal({
      title: 'Eliminar aprovisionamiento',
      subtitle: `Worker ${currentDeployment.worker_name}`,
      size: 'md',
      content: (
        <DeleteDeploymentModalContent
          deployment={currentDeployment}
          onCancel={() => closeModal(modalId)}
          onConfirmDelete={async () => {
            setProvisioningBanner(null);
            try {
              await bffClient.deletePlatformTenantDeployment(tenant.id);
              closeModal(modalId);
              setDeployment(null);
              setCustomDomainInput('');
              setProvisioningWarnings([]);
              const suggested = suggestSafeSubdomain(tenant.slug, tenant.id, domainSuffix);
              setWorkerName(suggested);
              setSubdomainInput(suggested);
              setSubdomainTouched(false);
              toast.success(
                `Aprovisionamiento "${currentDeployment.worker_name}" eliminado correctamente.`,
              );
            } catch (err) {
              const msg =
                err instanceof Error
                  ? err.message
                  : 'No se pudo eliminar el aprovisionamiento.';
              setProvisioningBanner(msg);
              toast.error(msg);
              closeModal(modalId);
              void bffClient
                .getPlatformTenantDeployment(tenant.id)
                .then((latest) => {
                  if (latest) setDeployment(latest);
                })
                .catch(() => {});
            }
          }}
        />
      ),
    });
  };

  const handleSaveCustomDomain = async (e: FormEvent) => {
    e.preventDefault();
    if (!deployment) return;
    setSavingDomain(true);
    try {
      const trimmed = customDomainInput.trim().toLowerCase();
      const updated = await bffClient.updatePlatformTenantCustomDomain(tenant.id, {
        custom_domain: trimmed || null,
      });
      setDeployment(updated);
      setCustomDomainInput(updated.custom_domain ?? '');
      toast.success(
        updated.custom_domain
          ? `Dominio personalizado "${updated.custom_domain}" registrado (Pendiente DNS).`
          : 'Dominio personalizado eliminado.',
      );
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo actualizar el dominio personalizado.',
        );
      }
    } finally {
      setSavingDomain(false);
    }
  };

  if (loading) {
    return (
      <div className="card stack-md">
        <Skeleton variant="line-lg" />
        <Skeleton variant="line-lg" />
        <Skeleton variant="line-lg" />
      </div>
    );
  }

  const isTenantActive = tenant.status.toUpperCase() === 'ACTIVE';
  const suggestedFallback = suggestSafeSubdomain(tenant.slug, tenant.id, domainSuffix);
  const effectiveWorkerPreview = workerName.trim().toLowerCase() || suggestedFallback;
  const effectiveSubdomainPreview = subdomainInput.trim().toLowerCase() || effectiveWorkerPreview;
  const defaultDomainPreview = `${effectiveSubdomainPreview}.${domainBase}`;
  const isProvisionIncomplete = Boolean(
    deployment && (!deployment.last_provisioned_at || !deployment.cloudflare_trigger_uuid),
  );

  return (
    <div className="stack-lg">
      {!isTenantActive && (
        <div className="alert-banner alert-banner-warning" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="alert-banner-body">
            Este negocio está <strong>suspendido</strong>. Reactívalo en la pestaña General antes
            de aprovisionar o sincronizar su sitio web.
          </div>
        </div>
      )}

      {(catalogNotConfigured || provisioningBanner) && (
        <div className="alert-banner alert-banner-warning" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="alert-banner-body">
            {provisioningBanner ??
              'El catálogo de sitios (KROPY_CATALOG_SOURCE) o las credenciales de Cloudflare Workers no están configuradas en este entorno. Configúralas en portal/bff para habilitar el aprovisionamiento en 1 clic.'}
          </div>
        </div>
      )}

      {provisioningWarnings.length > 0 && (
        <div className="alert-banner alert-banner-warning" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="alert-banner-body stack-xs">
            <strong>Módulos opcionales omitidos en este aprovisionamiento:</strong>
            <ul className="deployment-delete-list text-xs">
              {provisioningWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {!deployment ? (
        <form className="card stack-lg" onSubmit={(e) => void handleProvision(e)}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Aprovisionar sitio web en Cloudflare Workers</h2>
              <p className="card-subtitle">
                Selecciona una plantilla o aplicación semi-custom del catálogo para desplegar el
                sitio de este negocio en 1 clic con aislamiento estricto de credenciales.
              </p>
            </div>
          </div>

          {catalogSites.length === 0 ? (
            <div className="deployment-empty-catalog">
              <Globe size={28} aria-hidden="true" />
              <div className="stack-xs">
                <strong className="text-sm">Sin plantillas disponibles en el catálogo</strong>
                <p className="text-xs text-muted">
                  Verifica que <code>KROPY_CATALOG_SOURCE</code> apunte a un archivo{' '}
                  <code>catalog.manifest.json</code> válido en <code>portal/bff</code>.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="form-grid-2">
                <Select
                  label="Plantilla / Aplicación"
                  required
                  value={selectedTemplateId}
                  onChange={(e) => setSelectedTemplateId(e.target.value)}
                  disabled={provisioning}
                >
                  {catalogSites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name} ({tierLabel(site.tier)})
                    </option>
                  ))}
                </Select>

                <Select
                  label="Tema visual"
                  value={selectedTheme}
                  onChange={(e) => setSelectedTheme(e.target.value)}
                  disabled={provisioning || !selectedTemplate}
                >
                  {(selectedTemplate?.themes ?? ['default']).map((theme) => (
                    <option key={theme} value={theme}>
                      {theme}
                    </option>
                  ))}
                </Select>
              </div>

              {selectedTemplate && (
                <div className="deployment-manifest-card">
                  <div className="row-between row-wrap">
                    <div className="stack-xs min-w-0">
                      <strong className="text-sm">{selectedTemplate.name}</strong>
                      {selectedTemplate.description && (
                        <p className="text-xs text-muted">{selectedTemplate.description}</p>
                      )}
                    </div>
                    <div className="row-xs row-wrap">
                      <StatusBadge label={tierLabel(selectedTemplate.tier)} tone="blue" />
                      <StatusBadge
                        label={runtimeLabel(selectedTemplate.runtime.mode)}
                        tone={selectedTemplate.runtime.mode === 'hybrid-worker' ? 'amber' : 'emerald'}
                      />
                    </div>
                  </div>

                  {selectedTemplate.supported_modules.length > 0 && (
                    <div className="deployment-modules-row">
                      <span className="text-xs text-muted">Módulos de la plantilla:</span>
                      <div className="row-xs row-wrap">
                        {templateModulesBreakdown.active.map((mod) => (
                          <span
                            key={mod}
                            className="deployment-module-pill is-active"
                            title="Módulo activo en este negocio"
                          >
                            <CheckCircle2 size={12} aria-hidden="true" />
                            <span>{mod}</span>
                          </span>
                        ))}
                        {templateModulesBreakdown.skipped.map((mod) => (
                          <span
                            key={mod}
                            className="deployment-module-pill is-skipped"
                            title="Módulo desactivado en este negocio: se omitirá sin bloquear el aprovisionamiento"
                          >
                            <MinusCircle size={12} aria-hidden="true" />
                            <span>{mod} (inactivo · se omitirá)</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="form-grid-2">
                <Input
                  label="Nombre del Worker (Cloudflare)"
                  required
                  value={workerName}
                  onChange={(e) => handleWorkerNameChange(e.target.value)}
                  hint={
                    domainSuffix
                      ? `Sugerencia automática con sufijo de entorno "${domainSuffix}". Solo minúsculas, números y guiones.`
                      : 'Solo minúsculas, números y guiones (sin nombres reservados).'
                  }
                  disabled={provisioning}
                />

                <Input
                  label="Subdominio automático"
                  required
                  value={subdomainInput}
                  onChange={(e) => handleSubdomainChange(e.target.value)}
                  hint={`Un solo nivel bajo .${domainBase} (compatible con Universal SSL).`}
                  disabled={provisioning}
                />
              </div>

              <Input
                label="Dominio personalizado (opcional)"
                placeholder="www.mi-negocio.cl"
                value={initialCustomDomain}
                onChange={(e) => setInitialCustomDomain(e.target.value.toLowerCase())}
                hint="Preparado para Cloudflare for SaaS (se registra en estado Pendiente DNS)."
                disabled={provisioning}
              />

              <div className="deployment-preview-box">
                <div className="deployment-preview-item">
                  <span className="text-xs text-muted">Worker objetivo</span>
                  <code className="platform-slug-code">{effectiveWorkerPreview}</code>
                </div>
                <div className="deployment-preview-item">
                  <span className="text-xs text-muted">Dominio automático</span>
                  <code className="platform-slug-code">https://{defaultDomainPreview}</code>
                </div>
              </div>

              <div className="row-end">
                <Button
                  type="submit"
                  variant="primary"
                  icon={<Rocket size={15} />}
                  isLoading={provisioning}
                  disabled={!isTenantActive || provisioning}
                >
                  Aprovisionar sitio
                </Button>
              </div>
            </>
          )}
        </form>
      ) : (
        <>
          <div className="card stack-lg">
            <div className="row-between row-wrap">
              <div className="stack-xs min-w-0">
                <div className="row-xs row-wrap">
                  <h2 className="card-title">Sitio web aprovisionado</h2>
                  <StatusBadge
                    label={provisioningBadge(deployment.provisioning_status).label}
                    tone={provisioningBadge(deployment.provisioning_status).tone}
                  />
                </div>
                <p className="card-subtitle">
                  Worker <code className="platform-slug-code">{deployment.worker_name}</code> ·
                  Plantilla <code className="platform-slug-code">{deployment.template_id}</code>
                </p>
              </div>

              <div className="row-xs row-wrap">
                {deployment.provisioning_status === 'FAILED' && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<RotateCcw size={14} />}
                    isLoading={retrying}
                    disabled={!isTenantActive || retrying || syncing}
                    onClick={() => void handleRetryProvision()}
                  >
                    Reintentar aprovisionamiento
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw size={14} />}
                  isLoading={syncing}
                  disabled={!isTenantActive || syncing || retrying || isProvisionIncomplete}
                  title={
                    isProvisionIncomplete
                      ? 'Completa primero el aprovisionamiento inicial con "Reintentar aprovisionamiento".'
                      : undefined
                  }
                  onClick={() => void handleSync()}
                >
                  Sincronizar y Reconstruir
                </Button>
              </div>
            </div>

            {deployment.last_error && (
              <div className="alert-banner alert-banner-danger" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <div className="alert-banner-body">
                  <strong>Último error de aprovisionamiento:</strong> {deployment.last_error}
                </div>
              </div>
            )}

            <div className="deployment-summary-grid">
              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Dominio automático</span>
                <a
                  href={`https://${deployment.default_domain}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="deployment-domain-link"
                >
                  <span className="truncate">{deployment.default_domain}</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              </div>

              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Tipo / Nivel</span>
                <div className="row-xs">
                  <Layers size={14} aria-hidden="true" />
                  <span className="text-sm">{tierLabel(deployment.site_tier)}</span>
                </div>
              </div>

              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Modo de ejecución</span>
                <div className="row-xs">
                  <Server size={14} aria-hidden="true" />
                  <span className="text-sm">{runtimeLabel(deployment.runtime_mode)}</span>
                </div>
              </div>

              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Topología</span>
                <div className="row-xs">
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span className="text-sm">{deploymentModeLabel(deployment.deployment_mode)}</span>
                </div>
              </div>

              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Tema activo</span>
                <code className="platform-slug-code">{deployment.site_theme}</code>
              </div>

              <div className="deployment-summary-cell">
                <span className="text-xs text-muted">Último aprovisionamiento</span>
                <span className="text-sm">
                  {deployment.last_provisioned_at
                    ? formatDateTime(deployment.last_provisioned_at)
                    : 'Pendiente'}
                </span>
              </div>
            </div>
          </div>

          <form className="card stack-md" onSubmit={(e) => void handleSaveCustomDomain(e)}>
            <div className="row-between row-wrap">
              <div className="stack-xs">
                <div className="row-xs row-wrap">
                  <h3 className="card-title">Dominio personalizado</h3>
                  <StatusBadge
                    label={customDomainBadge(deployment.custom_domain_status).label}
                    tone={customDomainBadge(deployment.custom_domain_status).tone}
                  />
                </div>
                <p className="card-subtitle">
                  Asocia un dominio propio del cliente (ej. <code>www.mi-negocio.cl</code>). Al
                  guardarlo queda preparado para verificación DNS vía Cloudflare for SaaS.
                </p>
              </div>
            </div>

            <div className="input-action-row">
              <Input
                label="Dominio personalizado"
                placeholder="www.mi-negocio.cl"
                value={customDomainInput}
                onChange={(e) => setCustomDomainInput(e.target.value.toLowerCase())}
                disabled={savingDomain}
              />
              <Button
                type="submit"
                variant="primary"
                isLoading={savingDomain}
                disabled={savingDomain}
              >
                Guardar dominio
              </Button>
            </div>

            {deployment.custom_domain && (
              <div className="deployment-cname-box">
                <div className="text-xs text-muted">
                  Registro CNAME sugerido para el cliente:
                </div>
                <div className="row-xs row-wrap">
                  <code className="platform-slug-code">{deployment.custom_domain}</code>
                  <span className="text-xs text-muted">→ CNAME →</span>
                  <code className="platform-slug-code">{deployment.default_domain}</code>
                </div>
              </div>
            )}
          </form>

          <div className="card deployment-danger-zone stack-md">
            <div className="row-between row-wrap">
              <div className="stack-xs min-w-0">
                <h3 className="card-title">Zona de peligro</h3>
                <p className="card-subtitle">
                  Elimina el Worker en Cloudflare, desvincula el dominio automático, revoca la API
                  Key del sitio y libera el registro para aprovisionar desde cero. Los datos del
                  negocio no se eliminan.
                </p>
              </div>
              <Button
                type="button"
                variant="danger"
                size="sm"
                icon={<Trash2 size={14} />}
                disabled={syncing || retrying}
                onClick={handleOpenDeleteModal}
              >
                Eliminar aprovisionamiento
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
