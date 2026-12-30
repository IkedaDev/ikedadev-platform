import {
  AlertTriangle,
  ExternalLink,
  Globe,
  Layers,
  RefreshCw,
  Rocket,
  RotateCcw,
  Server,
  ShieldCheck,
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

export function PlatformDeploymentTab({ tenant }: PlatformDeploymentTabProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [loading, setLoading] = useState(true);
  const [deployment, setDeployment] = useState<TenantDeployment | null>(null);
  const [catalogSites, setCatalogSites] = useState<SiteManifestItem[]>([]);
  const [catalogNotConfigured, setCatalogNotConfigured] = useState(false);
  const [provisioningBanner, setProvisioningBanner] = useState<string | null>(null);

  // Provisioning form state (when no deployment exists yet)
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [selectedTheme, setSelectedTheme] = useState('default');
  const [workerName, setWorkerName] = useState(tenant.slug);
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
        setCatalogSites(sites);
        if (sites.length > 0) {
          setSelectedTemplateId((prev) => prev || sites[0].id);
          setSelectedTheme((prev) => prev || sites[0].default_theme || 'default');
        }
      } else {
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
  }, [tenant.id, toast]);

  useEffect(() => {
    setWorkerName(tenant.slug);
    void loadData();
  }, [loadData, tenant.slug]);

  useEffect(() => {
    if (!selectedTemplate) return;
    if (!selectedTemplate.themes.includes(selectedTheme)) {
      setSelectedTheme(selectedTemplate.default_theme || selectedTemplate.themes[0] || 'default');
    }
  }, [selectedTemplate, selectedTheme]);

  const handleProvision = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTemplateId) {
      toast.error('Selecciona una plantilla del catálogo antes de aprovisionar.');
      return;
    }

    setProvisioning(true);
    setProvisioningBanner(null);
    try {
      const created = await bffClient.provisionPlatformTenantSite(tenant.id, {
        template_id: selectedTemplateId,
        worker_name: workerName.trim().toLowerCase() || tenant.slug,
        site_theme: selectedTheme,
        custom_domain: initialCustomDomain.trim() || null,
      });
      setDeployment(created);
      setCustomDomainInput(created.custom_domain ?? '');
      toast.success(`Sitio web "${created.default_domain}" aprovisionado y build inicial iniciado.`);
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
      message: `Se resincronizarán variables, secretos condicionales y webhooks de "${deployment.default_domain}", y se disparará una nueva compilación en Cloudflare Workers. ¿Deseas continuar?`,
      variant: 'primary',
      confirmLabel: 'Sincronizar y reconstruir',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setSyncing(true);
    setProvisioningBanner(null);
    try {
      const updated = await bffClient.syncPlatformTenantSite(tenant.id);
      setDeployment(updated);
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
      const updated = await bffClient.provisionPlatformTenantSite(tenant.id, {
        template_id: deployment.template_id,
        worker_name: deployment.worker_name,
        site_theme: deployment.site_theme,
        custom_domain: deployment.custom_domain,
      });
      setDeployment(updated);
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
  const defaultDomainPreview = `${(workerName.trim().toLowerCase() || tenant.slug)}.ikedadev.com`;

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
                      <span className="text-xs text-muted">Módulos soportados:</span>
                      <div className="row-xs row-wrap">
                        {selectedTemplate.supported_modules.map((mod) => (
                          <code key={mod} className="platform-slug-code">
                            {mod}
                          </code>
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
                  onChange={(e) => setWorkerName(e.target.value.toLowerCase())}
                  hint="Solo minúsculas, números y guiones (sin nombres reservados)."
                  disabled={provisioning}
                />

                <Input
                  label="Dominio personalizado (opcional)"
                  placeholder="www.mi-negocio.cl"
                  value={initialCustomDomain}
                  onChange={(e) => setInitialCustomDomain(e.target.value.toLowerCase())}
                  hint="Preparado para Cloudflare for SaaS (se registra en estado Pendiente DNS)."
                  disabled={provisioning}
                />
              </div>

              <div className="deployment-preview-box">
                <div className="deployment-preview-item">
                  <span className="text-xs text-muted">Worker objetivo</span>
                  <code className="platform-slug-code">
                    {workerName.trim().toLowerCase() || tenant.slug}
                  </code>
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
                  disabled={
                    !isTenantActive ||
                    syncing ||
                    retrying ||
                    (deployment.provisioning_status === 'FAILED' &&
                      !deployment.last_provisioned_at)
                  }
                  title={
                    deployment.provisioning_status === 'FAILED' && !deployment.last_provisioned_at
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
        </>
      )}
    </div>
  );
}
