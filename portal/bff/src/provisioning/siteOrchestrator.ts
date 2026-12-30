import { authClient, type SwitchTenantUpstreamResult } from '../clients/authClient.js';
import { catalogClient } from '../clients/catalogClient.js';
import { contentClient } from '../clients/contentClient.js';
import { UpstreamApiError, type RequestContext } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { offersClient } from '../clients/offersClient.js';
import { telemetryClient, type AuditEventInput } from '../clients/telemetryClient.js';
import type {
  ApiKeySummary,
  CatalogWebhook,
  CreatedApiKey,
  ImportSectionsPayload,
  ImportSectionsResult,
  OfferWebhook,
  PublishWebhook,
  Tenant,
} from '../types/platform.js';
import type { SiteCatalogPort } from './catalogClient.js';
import type { BuildEnvVarEntry, SiteProvisionerPort } from './cloudflareClient.js';
import {
  isProtectedWorkerName,
  ProvisioningError,
  sanitizeSecrets,
  suggestSafeSubdomain,
  validateDomainHostname,
  validateWorkerName,
  type CustomDomainStatus,
  type DeploymentMode,
  type PatchTenantDeploymentCommand,
  type RuntimeMode,
  type SiteCatalogManifest,
  type SiteManifestItem,
  type TenantDeployment,
  type UpsertTenantDeploymentCommand,
} from './types.js';

const RUNTIME_SECRET_KEYS = ['IKEDA_API_KEY', 'IKEDA_API_URL'] as const;

/**
 * Resolves enabled commercial module keys from a Tenant's `config.features` JSON,
 * matching `ikeda_core::tenant::resolve_enabled_features_from_json`.
 */
export function resolveEnabledTenantFeatures(tenant: Tenant): Set<string> {
  const raw = (tenant.config?.features ?? {}) as Record<string, unknown>;
  const enabled = new Set<string>();

  // Canonical DEFAULT_BASE_FEATURES from `crates/ikeda-core/src/tenant/context.rs`
  // Opt-in modules (`gallery`, `billing`, `notifications`, `offers`, `inventory`, `customer_auth`)
  // default to `false` when omitted so M2M API Key minting never triggers 403 MODULE_DISABLED.
  const defaultOn = [
    'crm',
    'catalog',
    'events',
    'bookings',
    'telemetry',
    'media',
  ] as const;

  for (const key of defaultOn) {
    if (raw[key] !== false) {
      enabled.add(key);
    }
  }

  // Content 1:N split (`blog` & `site_sections` fall back to legacy `content`, default true)
  const legacyContent = raw.content !== false;
  const blogEnabled = typeof raw.blog === 'boolean' ? raw.blog : legacyContent;
  const sectionsEnabled = typeof raw.site_sections === 'boolean' ? raw.site_sections : legacyContent;
  if (blogEnabled) enabled.add('blog');
  if (sectionsEnabled) enabled.add('site_sections');

  // Strict opt-in modules (default false when omitted, matching `ikeda-core`)
  if (raw.gallery === true) enabled.add('gallery');
  if (raw.billing === true) enabled.add('billing');
  if (raw.notifications === true) enabled.add('notifications');
  if (raw.offers === true) enabled.add('offers');
  if (raw.inventory === true) enabled.add('inventory');
  if (raw.customer_auth === true) enabled.add('customer_auth');

  return enabled;
}

export interface TemplateModuleBreakdown {
  activeModules: string[];
  skippedModules: string[];
  warnings: string[];
}

/**
 * Computes which template `supported_modules` are active vs. disabled for a tenant,
 * generating human-readable Spanish warnings for optional disabled modules without blocking.
 */
export function resolveTemplateModuleBreakdown(
  manifest: SiteManifestItem,
  tenant: Tenant,
): TemplateModuleBreakdown {
  const enabled = resolveEnabledTenantFeatures(tenant);
  const activeModules: string[] = [];
  const skippedModules: string[] = [];
  const warnings: string[] = [];

  for (const mod of manifest.supported_modules) {
    const canonical = normalizeManifestSupportedModules([mod]);
    const isModEnabled =
      canonical.size > 0
        ? Array.from(canonical).some((k) => enabled.has(k))
        : enabled.has(mod);
    if (isModEnabled) {
      activeModules.push(mod);
    } else {
      skippedModules.push(mod);
      warnings.push(
        `El módulo opcional "${mod}" está desactivado en este negocio y se omitió del aprovisionamiento.`,
      );
    }
  }

  return { activeModules, skippedModules, warnings };
}

/**
 * Normalizes manifest module identifiers (including legacy/template aliases like
 * `"content"`, `"sections"`, `"site-sections"`, `"galleries"`, `"articles"`, `"customer-auth"`)
 * into canonical `TenantFeatures` keys used by `ikeda-core` and `identity-api`.
 */
export function normalizeManifestSupportedModules(rawModules: readonly string[]): Set<string> {
  const normalized = new Set<string>();
  for (const raw of rawModules) {
    const key = raw.trim().toLowerCase().replace(/-/g, '_');
    if (!key) continue;
    if (key === 'content') {
      normalized.add('site_sections');
      normalized.add('blog');
    } else if (key === 'sections' || key === 'site_sections' || key === 'site_settings') {
      normalized.add('site_sections');
    } else if (key === 'articles' || key === 'blog') {
      normalized.add('blog');
    } else if (key === 'galleries' || key === 'gallery') {
      normalized.add('gallery');
    } else if (key === 'bookings') {
      normalized.add('bookings');
      normalized.add('events');
    } else {
      normalized.add(key);
    }
  }
  return normalized;
}

/**
 * Derives the minimal strictly read-only M2M API Key scopes for a tenant's website
 * based on its enabled commercial modules (and optionally intersected with the template's
 * `supported_modules`). NEVER includes `platform:admin`, `tenant:admin`, `*`, or any
 * write/publish/delete/manage scope, and NEVER requests a scope for a disabled module.
 *
 * Core build-time capabilities (`site_sections` -> `content:sections:read` for sections &
 * site_settings, and `media` -> `media:read`) are always included whenever enabled on the
 * tenant so templates or enterprise apps with custom/aliased manifests never fail prerender.
 */
export function deriveReadOnlySiteScopes(tenant: Tenant, manifest?: SiteManifestItem): string[] {
  const enabled = resolveEnabledTenantFeatures(tenant);
  const supportedSet =
    manifest && manifest.supported_modules.length > 0
      ? normalizeManifestSupportedModules(manifest.supported_modules)
      : null;

  const isAllowed = (mod: string, alwaysIncludeIfEnabled = false): boolean => {
    if (!enabled.has(mod)) return false;
    if (!supportedSet) return true;
    return alwaysIncludeIfEnabled || supportedSet.has(mod);
  };

  const scopes: string[] = [];

  if (isAllowed('site_sections', true)) scopes.push('content:sections:read');
  if (isAllowed('blog')) scopes.push('content:blog:read');
  if (isAllowed('gallery')) scopes.push('content:gallery:read');
  if (isAllowed('catalog')) scopes.push('catalog:read');
  if (isAllowed('offers')) scopes.push('offers:read');
  if (isAllowed('events')) scopes.push('events:read');
  if (isAllowed('media', true)) scopes.push('media:read');
  if (isAllowed('inventory')) scopes.push('inventory:read');
  if (supportedSet?.has('bookings') && enabled.has('bookings')) {
    scopes.push('bookings:read');
  }
  if (supportedSet?.has('customer_auth') && enabled.has('customer_auth')) {
    scopes.push('customer_auth:read');
  }

  if (scopes.length === 0) {
    throw new ProvisioningError(
      422,
      'NO_SITE_MODULES_ENABLED',
      'El negocio no tiene ningún módulo de contenido o catálogo activo para emitir la API Key de solo lectura del sitio.',
    );
  }

  return scopes;
}

/**
 * Determines whether the site should run as `static-only` or `hybrid-worker`
 * based on the manifest's runtime declaration and the tenant's enabled features.
 */
export function resolveEffectiveRuntimeMode(
  manifest: SiteManifestItem,
  tenant: Tenant,
): RuntimeMode {
  if (manifest.runtime.mode === 'hybrid-worker') {
    return 'hybrid-worker';
  }
  const hybridFeatures = manifest.runtime.hybrid_features ?? [];
  if (hybridFeatures.length > 0) {
    const enabled = resolveEnabledTenantFeatures(tenant);
    if (hybridFeatures.some((f) => enabled.has(f))) {
      return 'hybrid-worker';
    }
  }
  return 'static-only';
}

export function buildCommandsForManifest(
  manifest: SiteManifestItem,
  workerName: string,
): { buildCommand: string; deployCommand: string } {
  const pkgPath = manifest.package_path.replace(/^\/+|\/+$/g, '');
  const buildCommand = manifest.build_command ?? `pnpm --dir ${pkgPath} build`;

  if (manifest.deploy_command_template) {
    return {
      buildCommand,
      deployCommand: manifest.deploy_command_template.replace(/\{\{worker_name\}\}/g, workerName),
    };
  }

  // Hybrid-worker packages use Astro 7 + cf@1.4.0 (Build Output Spec v1, no wrangler.jsonc)
  if (manifest.runtime.mode === 'hybrid-worker') {
    return {
      buildCommand,
      deployCommand: `pnpm --dir ${pkgPath} exec cf deploy --prebuilt --no-provision --force`,
    };
  }

  // Static-only packages continue deploying via wrangler.jsonc
  return {
    buildCommand,
    deployCommand: `npx wrangler deploy --config ${pkgPath}/wrangler.jsonc --name ${workerName}`,
  };
}

export interface ProvisionSiteInput {
  template_id: string;
  worker_name?: string;
  subdomain?: string;
  site_theme?: string;
  custom_domain?: string | null;
  deployment_mode?: DeploymentMode;
}

export interface SyncSiteInput {
  site_theme?: string;
  rotate_api_key?: boolean;
  reimport_blueprint?: boolean;
}

export interface UpdateCustomDomainInput {
  custom_domain: string | null;
  custom_domain_status?: CustomDomainStatus;
}

export interface ProvisioningOutcome {
  deployment: TenantDeployment;
  warnings: string[];
  skipped_modules: string[];
}

export interface SiteOrchestratorDeps {
  catalog: SiteCatalogPort;
  provisioner: SiteProvisionerPort | null;
  defaultDomainBase: string;
  domainSuffix?: string;
  publicApiUrl: string;
  gitBranch: string;
  githubToken?: string;
  identity: {
    getTenant(tenantId: string, opts?: { ctx?: RequestContext }): Promise<Tenant>;
    getTenantDeployment(tenantId: string, ctx?: RequestContext): Promise<TenantDeployment>;
    upsertTenantDeployment(
      tenantId: string,
      cmd: UpsertTenantDeploymentCommand,
      ctx?: RequestContext,
    ): Promise<TenantDeployment>;
    patchTenantDeployment(
      tenantId: string,
      cmd: PatchTenantDeploymentCommand,
      ctx?: RequestContext,
    ): Promise<TenantDeployment>;
    deleteTenantDeployment?(tenantId: string, ctx?: RequestContext): Promise<void>;
    createTenantApiKey(
      tenantId: string,
      cmd: { name: string; scopes: string[] },
      ctx?: RequestContext,
    ): Promise<CreatedApiKey>;
    listTenantApiKeys(tenantId: string, ctx?: RequestContext): Promise<ApiKeySummary[]>;
    revokeTenantApiKey(tenantId: string, keyId: string, ctx?: RequestContext): Promise<void>;
    listTenantWebhooks(tenantId: string, ctx?: RequestContext): Promise<PublishWebhook[]>;
    createTenantWebhook(
      tenantId: string,
      cmd: {
        name: string;
        target_url: string;
        events?: string[];
        is_active?: boolean;
        trigger_mode?: 'DEBOUNCED' | 'MANUAL';
        cooldown_seconds?: number;
      },
      ctx?: RequestContext,
    ): Promise<PublishWebhook>;
    deleteTenantWebhook?(tenantId: string, webhookId: string, ctx?: RequestContext): Promise<void>;
  };
  auth: {
    switchTenant(authorization: string, targetTenantId: string): Promise<SwitchTenantUpstreamResult>;
  };
  content: {
    listWebhooks(ctx?: RequestContext): Promise<PublishWebhook[]>;
    createWebhook(payload: Record<string, unknown>, ctx?: RequestContext): Promise<PublishWebhook>;
    deleteWebhook?(id: string, ctx?: RequestContext): Promise<void>;
    importSections(
      payload: ImportSectionsPayload,
      ctx?: RequestContext,
    ): Promise<ImportSectionsResult>;
  };
  catalogApi?: {
    listWebhooks(ctx?: RequestContext): Promise<CatalogWebhook[]>;
    createWebhook(payload: Record<string, unknown>, ctx?: RequestContext): Promise<CatalogWebhook>;
    deleteWebhook(id: string, ctx?: RequestContext): Promise<void>;
  };
  offersApi?: {
    listWebhooks(ctx?: RequestContext): Promise<OfferWebhook[]>;
    createWebhook(payload: Record<string, unknown>, ctx?: RequestContext): Promise<OfferWebhook>;
    deleteWebhook(id: string, ctx?: RequestContext): Promise<void>;
  };
  telemetry: {
    emitAuditEventAsync(input: AuditEventInput, ctx?: RequestContext): void;
  };
}

interface ProvisioningStepsState {
  worker_ensured?: boolean;
  trigger_configured?: boolean;
  build_vars_synced?: boolean;
  runtime_secrets_synced?: boolean;
  default_domain_attached?: boolean;
  deploy_hook_ensured?: boolean;
  identity_webhook_registered?: boolean;
  content_webhook_registered?: boolean;
  catalog_webhook_registered?: boolean;
  offers_webhook_registered?: boolean;
  blueprint_imported?: boolean;
  initial_build_triggered?: boolean;
}

function readStepsFromMetadata(metadata: Record<string, unknown> | undefined): ProvisioningStepsState {
  const raw = metadata?.steps;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as ProvisioningStepsState) };
  }
  return {};
}

export class SiteOrchestrator {
  private readonly deps: SiteOrchestratorDeps;

  constructor(deps: SiteOrchestratorDeps) {
    this.deps = deps;
  }

  private requireProvisioner(): SiteProvisionerPort {
    if (!this.deps.provisioner) {
      throw new ProvisioningError(
        503,
        'PROVISIONING_NOT_CONFIGURED',
        'El aprovisionamiento de sitios en Cloudflare Workers no está configurado en este entorno.',
      );
    }
    return this.deps.provisioner;
  }

  private async getExistingDeploymentOrNull(
    tenantId: string,
    ctx: RequestContext,
  ): Promise<TenantDeployment | null> {
    try {
      return await this.deps.identity.getTenantDeployment(tenantId, ctx);
    } catch (err) {
      if (err instanceof UpstreamApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  private async buildEphemeralTargetContext(
    tenantId: string,
    callerCtx: RequestContext,
    enabledFeatures: Set<string>,
  ): Promise<RequestContext> {
    if (!callerCtx.authorization) {
      throw new ProvisioningError(
        401,
        'UNAUTHENTICATED',
        'Se requiere sesión Bearer activa de platform:admin para operar en el tenant objetivo.',
      );
    }

    const switched = await this.deps.auth.switchTenant(callerCtx.authorization, tenantId);
    if (switched.kind !== 'ok') {
      throw new ProvisioningError(
        switched.status === 403 ? 409 : switched.status,
        switched.status === 403 ? 'TENANT_NOT_ACTIVE' : 'SWITCH_TENANT_FAILED',
        switched.message,
      );
    }

    return {
      authorization: `Bearer ${switched.data.access_token}`,
      requestId: callerCtx.requestId,
      actorId: callerCtx.actorId,
      tenantId,
      roles: ['platform:admin'],
      features: Array.from(enabledFeatures),
      authMethod: 'bearer',
    };
  }

  private async ensureIdentityWebhook(
    tenantId: string,
    hookUrl: string,
    ctx: RequestContext,
  ): Promise<void> {
    const existing = await this.deps.identity.listTenantWebhooks(tenantId, ctx);
    const alreadyRegistered = existing.some(
      (h) => h.is_active && h.target_url.trim() === hookUrl.trim(),
    );
    if (alreadyRegistered) return;

    await this.deps.identity.createTenantWebhook(
      tenantId,
      {
        name: 'Cloudflare Workers Rebuild',
        target_url: hookUrl,
        events: ['tenant.features.updated', 'tenant.status.updated'],
        is_active: true,
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 90,
      },
      ctx,
    );
  }

  private async ensureContentWebhook(
    hookUrl: string,
    enabledFeatures: Set<string>,
    targetCtx: RequestContext,
  ): Promise<boolean> {
    const hasContentModule =
      enabledFeatures.has('blog') ||
      enabledFeatures.has('site_sections') ||
      enabledFeatures.has('gallery');
    if (!hasContentModule) {
      return false;
    }

    const existing = await this.deps.content.listWebhooks(targetCtx);
    const alreadyRegistered = existing.some(
      (h) => h.is_active && h.target_url.trim() === hookUrl.trim(),
    );
    if (alreadyRegistered) return true;

    await this.deps.content.createWebhook(
      {
        name: 'Cloudflare Workers Content Rebuild',
        target_url: hookUrl,
        is_active: true,
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 60,
      },
      targetCtx,
    );
    return true;
  }

  private async ensureCatalogWebhook(
    hookUrl: string,
    enabledFeatures: Set<string>,
    targetCtx: RequestContext,
  ): Promise<boolean> {
    if (!enabledFeatures.has('catalog') || !this.deps.catalogApi) {
      return false;
    }

    const existing = await this.deps.catalogApi.listWebhooks(targetCtx);
    const alreadyRegistered = existing.some(
      (h) => h.is_active && h.target_url.trim() === hookUrl.trim(),
    );
    if (alreadyRegistered) return true;

    await this.deps.catalogApi.createWebhook(
      {
        name: 'Cloudflare Workers Catalog Rebuild',
        target_url: hookUrl,
        is_active: true,
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 60,
      },
      targetCtx,
    );
    return true;
  }

  private async ensureOffersWebhook(
    hookUrl: string,
    enabledFeatures: Set<string>,
    targetCtx: RequestContext,
  ): Promise<boolean> {
    if (!enabledFeatures.has('offers') || !this.deps.offersApi) {
      return false;
    }

    const existing = await this.deps.offersApi.listWebhooks(targetCtx);
    const alreadyRegistered = existing.some(
      (h) => h.is_active && h.target_url.trim() === hookUrl.trim(),
    );
    if (alreadyRegistered) return true;

    await this.deps.offersApi.createWebhook(
      {
        name: 'Cloudflare Workers Offers Rebuild',
        target_url: hookUrl,
        is_active: true,
        trigger_mode: 'DEBOUNCED',
        cooldown_seconds: 60,
      },
      targetCtx,
    );
    return true;
  }

  private isOrchestratorManagedWebhook(
    hook: { name?: string; target_url?: string },
    deployment: TenantDeployment,
  ): boolean {
    const url = (hook.target_url ?? '').trim();
    const name = (hook.name ?? '').trim();
    if (!url) return false;

    const meta = deployment.metadata ?? {};
    const storedHookUrl =
      typeof meta.orchestrator_deploy_hook_url === 'string'
        ? meta.orchestrator_deploy_hook_url.trim()
        : '';
    const storedHookUuid =
      typeof meta.orchestrator_deploy_hook_uuid === 'string'
        ? meta.orchestrator_deploy_hook_uuid.trim()
        : '';

    if (storedHookUrl && url === storedHookUrl) {
      return true;
    }
    if (
      storedHookUuid &&
      url.includes('/workers/builds/deploy_hooks/') &&
      url.includes(storedHookUuid)
    ) {
      return true;
    }
    if (
      url.includes('/workers/builds/deploy_hooks/') &&
      name.startsWith('Cloudflare Workers')
    ) {
      return true;
    }
    return false;
  }

  public getProvisioningConfig(): { default_domain_base: string; domain_suffix: string } {
    return {
      default_domain_base: this.deps.defaultDomainBase,
      domain_suffix: this.deps.domainSuffix ?? '',
    };
  }

  public async listCatalog(): Promise<
    SiteCatalogManifest & {
      provisioning_config: { default_domain_base: string; domain_suffix: string };
    }
  > {
    const manifest = await this.deps.catalog.listCatalog();
    return {
      ...manifest,
      provisioning_config: this.getProvisioningConfig(),
    };
  }

  public async getDeployment(tenantId: string, ctx: RequestContext): Promise<TenantDeployment | null> {
    return this.getExistingDeploymentOrNull(tenantId, ctx);
  }

  public async provision(
    tenantId: string,
    input: ProvisionSiteInput,
    ctx: RequestContext,
  ): Promise<ProvisioningOutcome> {
    const provisioner = this.requireProvisioner();

    const tenant = await this.deps.identity.getTenant(tenantId, { ctx });
    if (tenant.status.toUpperCase() !== 'ACTIVE' || tenant.deleted_at) {
      throw new ProvisioningError(
        409,
        'TENANT_NOT_ACTIVE',
        `No se puede aprovisionar el sitio de "${tenant.name}" porque el negocio no está ACTIVO.`,
      );
    }

    const manifest = await this.deps.catalog.getSiteById(input.template_id);
    if (!manifest) {
      throw new ProvisioningError(
        404,
        'TEMPLATE_NOT_FOUND',
        `La plantilla "${input.template_id}" no existe en el catálogo.`,
      );
    }

    const existing = await this.getExistingDeploymentOrNull(tenantId, ctx);
    const steps: ProvisioningStepsState = readStepsFromMetadata(existing?.metadata);

    const suggestedLabel = suggestSafeSubdomain(
      tenant.slug,
      tenant.id,
      this.deps.domainSuffix ?? '',
    );
    const workerName = validateWorkerName(
      input.worker_name ?? existing?.worker_name ?? suggestedLabel,
    );

    const explicitSubdomain = input.subdomain?.trim()
      ? validateWorkerName(input.subdomain)
      : null;
    const defaultDomainCandidate = explicitSubdomain
      ? `${explicitSubdomain}.${this.deps.defaultDomainBase}`
      : input.worker_name?.trim()
        ? `${workerName}.${this.deps.defaultDomainBase}`
        : existing?.default_domain ?? `${workerName}.${this.deps.defaultDomainBase}`;

    const defaultDomain = validateDomainHostname(
      defaultDomainCandidate,
      'default_domain',
      true,
    );
    const customDomain =
      input.custom_domain && input.custom_domain.trim()
        ? validateDomainHostname(input.custom_domain, 'custom_domain', false)
        : existing?.custom_domain ?? null;

    const siteTheme = (input.site_theme ?? existing?.site_theme ?? manifest.default_theme)
      .trim()
      .toLowerCase();
    const runtimeMode = resolveEffectiveRuntimeMode(manifest, tenant);
    const enabledFeatures = resolveEnabledTenantFeatures(tenant);
    const { skippedModules, warnings } = resolveTemplateModuleBreakdown(manifest, tenant);
    const readOnlyScopes = deriveReadOnlySiteScopes(tenant, manifest);

    // Persist PROVISIONING state first — PostgreSQL anti-hijack unique indexes fail fast with 409
    // before touching any external Cloudflare resource.
    let deployment = await this.deps.identity.upsertTenantDeployment(
      tenantId,
      {
        deployment_mode: input.deployment_mode ?? existing?.deployment_mode ?? 'DEDICATED_WORKER',
        template_id: manifest.id,
        site_tier: manifest.tier,
        runtime_mode: runtimeMode,
        worker_name: workerName,
        site_theme: siteTheme,
        default_domain: defaultDomain,
        custom_domain: customDomain,
        custom_domain_status: customDomain
          ? existing?.custom_domain_status && existing.custom_domain_status !== 'NONE'
            ? existing.custom_domain_status
            : 'PENDING_DNS'
          : 'NONE',
        custom_hostname_id: existing?.custom_hostname_id ?? null,
        custom_domain_verification: existing?.custom_domain_verification ?? null,
        cloudflare_trigger_uuid: existing?.cloudflare_trigger_uuid ?? null,
        provisioned_api_key_id: existing?.provisioned_api_key_id ?? null,
        provisioning_status: 'PROVISIONING',
        last_provisioned_at: existing?.last_provisioned_at ?? null,
        last_error: null,
        metadata: {
          ...(existing?.metadata ?? {}),
          package_path: manifest.package_path,
          steps,
        },
      },
      ctx,
    );

    const previousApiKeyId = existing?.provisioned_api_key_id ?? null;
    let mintedRawKey: string | null = null;
    let mintedKeyId: string | null = null;
    let currentStep = 'mint_api_key';

    try {
      // 1. Mint tenant-isolated read-only M2M API key (raw_key is NEVER stored in DB or returned)
      const createdKey = await this.deps.identity.createTenantApiKey(
        tenantId,
        {
          name: `site-provisioner-${workerName}`,
          scopes: readOnlyScopes,
        },
        ctx,
      );
      mintedRawKey = createdKey.raw_key;
      mintedKeyId = createdKey.key.id;

      // 2. Ensure Cloudflare Worker script & Git Build Trigger (watch paths without pnpm-lock.yaml)
      currentStep = 'cloudflare_ensure_worker';
      const { scriptTag } = await provisioner.ensureWorker(workerName);
      steps.worker_ensured = true;

      currentStep = 'cloudflare_upsert_build_trigger';
      const { buildCommand, deployCommand } = buildCommandsForManifest(manifest, workerName);
      const { triggerUuid } = await provisioner.upsertBuildTrigger({
        scriptTag,
        workerName,
        existingTriggerUuid: deployment.cloudflare_trigger_uuid,
        triggerName: `kropy-${workerName}-prod`,
        branch: this.deps.gitBranch,
        rootDirectory: '/',
        buildCommand,
        deployCommand,
        packagePath: manifest.package_path,
      });
      steps.trigger_configured = true;

      // 3. Inject Build Variables & Secrets
      currentStep = 'cloudflare_sync_build_variables';
      const buildVars: BuildEnvVarEntry[] = [
        { key: 'IKEDA_API_KEY', value: mintedRawKey, isSecret: true },
        { key: 'IKEDA_API_URL', value: this.deps.publicApiUrl, isSecret: false },
        { key: 'SITE_THEME', value: siteTheme, isSecret: false },
        { key: 'TENANT_SLUG', value: tenant.slug, isSecret: false },
      ];
      if (manifest.runtime.mode === 'hybrid-worker' || runtimeMode === 'hybrid-worker') {
        buildVars.push({
          key: 'CLOUDFLARE_WORKER_NAME',
          value: workerName,
          isSecret: false,
        });
      }
      if (this.deps.githubToken) {
        buildVars.push({
          key: 'GITHUB_TOKEN',
          value: this.deps.githubToken,
          isSecret: true,
        });
      }
      await provisioner.syncBuildVariables(triggerUuid, buildVars);
      steps.build_vars_synced = true;

      // 4. Inject Runtime Secrets ONLY when runtimeMode === 'hybrid-worker'
      currentStep = 'cloudflare_sync_runtime_secrets';
      await provisioner.syncRuntimeSecrets(
        workerName,
        runtimeMode,
        {
          IKEDA_API_KEY: mintedRawKey,
          IKEDA_API_URL: this.deps.publicApiUrl,
        },
        {
          cleanupOnStatic: existing?.runtime_mode === 'hybrid-worker',
          secretNamesToClean: [...RUNTIME_SECRET_KEYS],
        },
      );
      steps.runtime_secrets_synced = true;

      // Best-effort revoke superseded key from a prior failed attempt
      if (previousApiKeyId && previousApiKeyId !== mintedKeyId) {
        await this.deps.identity.revokeTenantApiKey(tenantId, previousApiKeyId, ctx).catch(() => {
          // Non-fatal if already revoked
        });
      }

      // 5. Attach default custom domain (<slug>.<base>) without override_existing_origin
      currentStep = 'cloudflare_attach_custom_domain';
      await provisioner.attachCustomDomain(workerName, defaultDomain);
      steps.default_domain_attached = true;

      // 6. Ensure Cloudflare Deploy Hook
      currentStep = 'cloudflare_ensure_deploy_hook';
      const { hookUuid, hookUrl } = await provisioner.ensureDeployHook(
        workerName,
        this.deps.gitBranch,
        `ikeda-rebuild-${workerName}`,
      );
      steps.deploy_hook_ensured = true;

      // Persist intermediate Cloudflare UUIDs + key reference before cross-service hooks
      currentStep = 'identity_patch_intermediate_state';
      deployment = await this.deps.identity.patchTenantDeployment(
        tenantId,
        {
          cloudflare_trigger_uuid: triggerUuid,
          provisioned_api_key_id: mintedKeyId,
          metadata: {
            ...(deployment.metadata ?? {}),
            package_path: manifest.package_path,
            orchestrator_deploy_hook_uuid: hookUuid,
            orchestrator_deploy_hook_url: hookUrl,
            skipped_modules: skippedModules,
            warnings,
            steps,
          },
        },
        ctx,
      );

      // 7. Register Deploy Hook in identity-api (tenant_webhooks)
      currentStep = 'identity_register_webhook';
      await this.ensureIdentityWebhook(tenantId, hookUrl, ctx);
      steps.identity_webhook_registered = true;

      // 8. Ephemeral switched-tenant JWT for active domain modules (strictly local, never mutates BffSession)
      const needsContentOps =
        enabledFeatures.has('blog') ||
        enabledFeatures.has('site_sections') ||
        enabledFeatures.has('gallery');
      const needsCatalogHook = enabledFeatures.has('catalog') && Boolean(this.deps.catalogApi);
      const needsOffersHook = enabledFeatures.has('offers') && Boolean(this.deps.offersApi);

      if (needsContentOps || needsCatalogHook || needsOffersHook) {
        currentStep = 'auth_switch_tenant';
        const targetCtx = await this.buildEphemeralTargetContext(tenantId, ctx, enabledFeatures);

        if (needsContentOps) {
          // 8a. Import Blueprint + site_settings BEFORE registering the content webhook
          // (and with `skip_webhooks: true`) so seeding never schedules a duplicate deploy_hook build.
          if (enabledFeatures.has('site_sections') && !steps.blueprint_imported) {
            currentStep = 'content_import_blueprint';
            const blueprint = await this.deps.catalog.getBlueprint(manifest);
            if (blueprint) {
              await this.deps.content.importSections(
                {
                  schema_version: 1,
                  template: blueprint.template ?? manifest.id,
                  mode: 'SYNC_SCHEMA',
                  include_content: true,
                  overwrite_existing_content: false,
                  skip_webhooks: true,
                  sections: blueprint.sections as unknown as ImportSectionsPayload['sections'],
                  ...(blueprint.settings
                    ? {
                        settings:
                          blueprint.settings as unknown as ImportSectionsPayload['settings'],
                      }
                    : {}),
                },
                targetCtx,
              );
              steps.blueprint_imported = true;
            }
          }

          currentStep = 'content_register_webhook';
          const contentHookOk = await this.ensureContentWebhook(
            hookUrl,
            enabledFeatures,
            targetCtx,
          );
          if (contentHookOk) {
            steps.content_webhook_registered = true;
          }
        }

        if (needsCatalogHook) {
          currentStep = 'catalog_register_webhook';
          const catalogHookOk = await this.ensureCatalogWebhook(
            hookUrl,
            enabledFeatures,
            targetCtx,
          );
          if (catalogHookOk) {
            steps.catalog_webhook_registered = true;
          }
        }

        if (needsOffersHook) {
          currentStep = 'offers_register_webhook';
          const offersHookOk = await this.ensureOffersWebhook(
            hookUrl,
            enabledFeatures,
            targetCtx,
          );
          if (offersHookOk) {
            steps.offers_webhook_registered = true;
          }
        }
      }

      // 10. Trigger initial Cloudflare build (skip only if a build is already queued)
      currentStep = 'cloudflare_trigger_build';
      const queuedInitial = await provisioner.hasActiveBuild?.(scriptTag);
      const { buildUuid } =
        queuedInitial?.queued && queuedInitial.buildUuid
          ? { buildUuid: queuedInitial.buildUuid }
          : await provisioner.triggerBuild(triggerUuid, this.deps.gitBranch);
      steps.initial_build_triggered = true;

      // 11. Mark ACTIVE
      currentStep = 'identity_mark_active';
      const finalDeployment = await this.deps.identity.patchTenantDeployment(
        tenantId,
        {
          provisioning_status: 'ACTIVE',
          last_provisioned_at: new Date().toISOString(),
          last_error: null,
          metadata: {
            ...(deployment.metadata ?? {}),
            package_path: manifest.package_path,
            orchestrator_deploy_hook_uuid: hookUuid,
            orchestrator_deploy_hook_url: hookUrl,
            provisioned_scopes: [...readOnlyScopes].sort(),
            skipped_modules: skippedModules,
            warnings,
            last_build_uuid: buildUuid,
            steps,
          },
        },
        ctx,
      );

      this.deps.telemetry.emitAuditEventAsync(
        {
          event_name: 'platform.tenant_deployment.provisioned',
          resource_type: 'tenant_deployment',
          resource_id: finalDeployment.id,
          properties: {
            target_tenant_id: tenantId,
            template_id: finalDeployment.template_id,
            worker_name: finalDeployment.worker_name,
            runtime_mode: finalDeployment.runtime_mode,
            default_domain: finalDeployment.default_domain,
            skipped_modules: skippedModules,
          },
        },
        ctx,
      );

      return {
        deployment: finalDeployment,
        warnings,
        skipped_modules: skippedModules,
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = sanitizeSecrets(rawMessage, [mintedRawKey, this.deps.githubToken]);
      const errorStatus =
        err instanceof ProvisioningError
          ? err.status === 502
            ? 503
            : err.status
          : err instanceof UpstreamApiError
            ? err.status === 502
              ? 503
              : err.status
            : 503;
      const errorCode =
        err instanceof ProvisioningError
          ? err.code
          : err instanceof UpstreamApiError
            ? err.upstreamCode ?? 'UPSTREAM_ERROR'
            : 'PROVISIONING_FAILED';

      console.error('[SiteOrchestrator] provision failed', {
        tenantId,
        step: currentStep,
        status: errorStatus,
        code: errorCode,
        message: safeMessage,
      });

      await this.deps.identity
        .patchTenantDeployment(
          tenantId,
          {
            provisioning_status: 'FAILED',
            last_error: safeMessage.slice(0, 1000),
            ...(mintedKeyId ? { provisioned_api_key_id: mintedKeyId } : {}),
            metadata: {
              ...(deployment.metadata ?? {}),
              package_path: manifest.package_path,
              failed_step: currentStep,
              steps,
            },
          },
          ctx,
        )
        .catch(() => {
          // Avoid masking original provisioning error
        });

      if (err instanceof ProvisioningError) {
        throw new ProvisioningError(errorStatus, err.code, safeMessage, err.details);
      }
      if (err instanceof UpstreamApiError) {
        throw new UpstreamApiError(
          err.service,
          errorStatus,
          safeMessage,
          err.details,
          err.upstreamCode,
        );
      }
      throw new ProvisioningError(503, 'PROVISIONING_FAILED', safeMessage, { step: currentStep });
    }
  }

  public async sync(
    tenantId: string,
    input: SyncSiteInput,
    ctx: RequestContext,
  ): Promise<ProvisioningOutcome> {
    const provisioner = this.requireProvisioner();

    const existing = await this.getExistingDeploymentOrNull(tenantId, ctx);
    if (!existing) {
      throw new ProvisioningError(
        404,
        'DEPLOYMENT_NOT_FOUND',
        'Este negocio aún no tiene un sitio web aprovisionado para sincronizar.',
      );
    }

    if (!existing.last_provisioned_at || !existing.cloudflare_trigger_uuid) {
      throw new ProvisioningError(
        409,
        'PROVISION_INCOMPLETE',
        'El aprovisionamiento inicial del sitio no se completó. Utiliza "Reintentar aprovisionamiento" antes de sincronizar.',
      );
    }

    const tenant = await this.deps.identity.getTenant(tenantId, { ctx });
    if (tenant.status.toUpperCase() !== 'ACTIVE' || tenant.deleted_at) {
      throw new ProvisioningError(
        409,
        'TENANT_NOT_ACTIVE',
        `No se puede sincronizar el sitio de "${tenant.name}" porque el negocio no está ACTIVO.`,
      );
    }

    const manifest = await this.deps.catalog.getSiteById(existing.template_id);
    if (!manifest) {
      throw new ProvisioningError(
        404,
        'TEMPLATE_NOT_FOUND',
        `La plantilla "${existing.template_id}" ya no existe en el catálogo.`,
      );
    }

    const siteTheme = (input.site_theme ?? existing.site_theme).trim().toLowerCase();
    const nextRuntimeMode = resolveEffectiveRuntimeMode(manifest, tenant);
    const enabledFeatures = resolveEnabledTenantFeatures(tenant);
    const { skippedModules, warnings } = resolveTemplateModuleBreakdown(manifest, tenant);
    const readOnlyScopes = deriveReadOnlySiteScopes(tenant, manifest);

    // Check if we need to mint a new read-only key (rotation requested, upgraded to hybrid-worker, or scopes drifted)
    let needsNewApiKey =
      Boolean(input.rotate_api_key) ||
      (existing.runtime_mode !== 'hybrid-worker' && nextRuntimeMode === 'hybrid-worker') ||
      !existing.provisioned_api_key_id;

    if (!needsNewApiKey && existing.provisioned_api_key_id) {
      const keys = await this.deps.identity.listTenantApiKeys(tenantId, ctx);
      const currentKey = keys.find(
        (k) => k.id === existing.provisioned_api_key_id && k.is_active && !k.revoked_at,
      );
      if (!currentKey) {
        needsNewApiKey = true;
      } else {
        const currentSet = new Set(currentKey.scopes);
        const targetSet = new Set(readOnlyScopes);
        if (
          currentSet.size !== targetSet.size ||
          readOnlyScopes.some((s) => !currentSet.has(s))
        ) {
          needsNewApiKey = true;
        }
      }
    }

    let mintedRawKey: string | null = null;
    let mintedKeyId: string | null = null;
    const previousApiKeyId = existing.provisioned_api_key_id;
    let currentStep = 'sync_prepare';

    try {
      if (needsNewApiKey) {
        currentStep = 'mint_api_key';
        const createdKey = await this.deps.identity.createTenantApiKey(
          tenantId,
          {
            name: `site-provisioner-${existing.worker_name}`,
            scopes: readOnlyScopes,
          },
          ctx,
        );
        mintedRawKey = createdKey.raw_key;
        mintedKeyId = createdKey.key.id;
      }

      currentStep = 'cloudflare_ensure_worker';
      const { scriptTag } = await provisioner.ensureWorker(existing.worker_name);
      const { buildCommand, deployCommand } = buildCommandsForManifest(
        manifest,
        existing.worker_name,
      );

      currentStep = 'cloudflare_upsert_build_trigger';
      const { triggerUuid } = await provisioner.upsertBuildTrigger({
        scriptTag,
        workerName: existing.worker_name,
        existingTriggerUuid: existing.cloudflare_trigger_uuid,
        triggerName: `kropy-${existing.worker_name}-prod`,
        branch: this.deps.gitBranch,
        rootDirectory: '/',
        buildCommand,
        deployCommand,
        packagePath: manifest.package_path,
      });

      currentStep = 'cloudflare_sync_build_variables';
      const buildVars: BuildEnvVarEntry[] = [
        { key: 'IKEDA_API_URL', value: this.deps.publicApiUrl, isSecret: false },
        { key: 'SITE_THEME', value: siteTheme, isSecret: false },
        { key: 'TENANT_SLUG', value: tenant.slug, isSecret: false },
      ];
      if (manifest.runtime.mode === 'hybrid-worker' || nextRuntimeMode === 'hybrid-worker') {
        buildVars.push({
          key: 'CLOUDFLARE_WORKER_NAME',
          value: existing.worker_name,
          isSecret: false,
        });
      }
      if (mintedRawKey) {
        buildVars.push({ key: 'IKEDA_API_KEY', value: mintedRawKey, isSecret: true });
      }
      if (this.deps.githubToken) {
        buildVars.push({ key: 'GITHUB_TOKEN', value: this.deps.githubToken, isSecret: true });
      }
      await provisioner.syncBuildVariables(triggerUuid, buildVars);

      // Sync conditional runtime secrets (inject when hybrid-worker, clean up if downgraded to static-only)
      currentStep = 'cloudflare_sync_runtime_secrets';
      const runtimeSecrets: Record<string, string> = {
        IKEDA_API_URL: this.deps.publicApiUrl,
        ...(mintedRawKey ? { IKEDA_API_KEY: mintedRawKey } : {}),
      };
      await provisioner.syncRuntimeSecrets(existing.worker_name, nextRuntimeMode, runtimeSecrets, {
        cleanupOnStatic: existing.runtime_mode === 'hybrid-worker' && nextRuntimeMode === 'static-only',
        secretNamesToClean: [...RUNTIME_SECRET_KEYS],
      });

      if (mintedKeyId && previousApiKeyId && previousApiKeyId !== mintedKeyId) {
        await this.deps.identity.revokeTenantApiKey(tenantId, previousApiKeyId, ctx).catch(() => {
          // Best-effort cleanup
        });
      }

      currentStep = 'cloudflare_ensure_deploy_hook';
      const { hookUuid, hookUrl } = await provisioner.ensureDeployHook(
        existing.worker_name,
        this.deps.gitBranch,
        `ikeda-rebuild-${existing.worker_name}`,
      );
      currentStep = 'identity_register_webhook';
      await this.ensureIdentityWebhook(tenantId, hookUrl, ctx);

      const needsContentOps =
        enabledFeatures.has('blog') ||
        enabledFeatures.has('site_sections') ||
        enabledFeatures.has('gallery');
      const needsCatalogHook = enabledFeatures.has('catalog') && Boolean(this.deps.catalogApi);
      const needsOffersHook = enabledFeatures.has('offers') && Boolean(this.deps.offersApi);

      if (needsContentOps || needsCatalogHook || needsOffersHook) {
        currentStep = 'auth_switch_tenant';
        const targetCtx = await this.buildEphemeralTargetContext(tenantId, ctx, enabledFeatures);

        if (needsContentOps) {
          currentStep = 'content_register_webhook';
          await this.ensureContentWebhook(hookUrl, enabledFeatures, targetCtx);

          if (input.reimport_blueprint && enabledFeatures.has('site_sections')) {
            currentStep = 'content_import_blueprint';
            const blueprint = await this.deps.catalog.getBlueprint(manifest);
            if (blueprint) {
              await this.deps.content.importSections(
                {
                  schema_version: 1,
                  template: blueprint.template ?? manifest.id,
                  mode: 'SYNC_SCHEMA',
                  include_content: true,
                  overwrite_existing_content: false,
                  skip_webhooks: true,
                  sections: blueprint.sections as unknown as ImportSectionsPayload['sections'],
                  ...(blueprint.settings
                    ? {
                        settings:
                          blueprint.settings as unknown as ImportSectionsPayload['settings'],
                      }
                    : {}),
                },
                targetCtx,
              );
            }
          }
        }

        if (needsCatalogHook) {
          currentStep = 'catalog_register_webhook';
          await this.ensureCatalogWebhook(hookUrl, enabledFeatures, targetCtx);
        }

        if (needsOffersHook) {
          currentStep = 'offers_register_webhook';
          await this.ensureOffersWebhook(hookUrl, enabledFeatures, targetCtx);
        }
      }

      currentStep = 'cloudflare_trigger_build';
      const queuedSync = await provisioner.hasActiveBuild?.(scriptTag);
      const { buildUuid } =
        queuedSync?.queued && queuedSync.buildUuid
          ? { buildUuid: queuedSync.buildUuid }
          : await provisioner.triggerBuild(triggerUuid, this.deps.gitBranch);

      currentStep = 'identity_mark_active';

      const updated = await this.deps.identity.patchTenantDeployment(
        tenantId,
        {
          runtime_mode: nextRuntimeMode,
          site_theme: siteTheme,
          cloudflare_trigger_uuid: triggerUuid,
          ...(mintedKeyId ? { provisioned_api_key_id: mintedKeyId } : {}),
          provisioning_status: 'ACTIVE',
          last_provisioned_at: new Date().toISOString(),
          last_error: null,
          metadata: {
            ...(existing.metadata ?? {}),
            orchestrator_deploy_hook_uuid: hookUuid,
            orchestrator_deploy_hook_url: hookUrl,
            provisioned_scopes: [...readOnlyScopes].sort(),
            skipped_modules: skippedModules,
            warnings,
            last_build_uuid: buildUuid,
            last_synced_at: new Date().toISOString(),
          },
        },
        ctx,
      );

      this.deps.telemetry.emitAuditEventAsync(
        {
          event_name: 'platform.tenant_deployment.synced',
          resource_type: 'tenant_deployment',
          resource_id: updated.id,
          properties: {
            target_tenant_id: tenantId,
            worker_name: updated.worker_name,
            runtime_mode: updated.runtime_mode,
            site_theme: updated.site_theme,
            api_key_rotated: Boolean(mintedKeyId),
            skipped_modules: skippedModules,
          },
        },
        ctx,
      );

      return {
        deployment: updated,
        warnings,
        skipped_modules: skippedModules,
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = sanitizeSecrets(rawMessage, [mintedRawKey, this.deps.githubToken]);
      const errorStatus =
        err instanceof ProvisioningError
          ? err.status === 502
            ? 503
            : err.status
          : err instanceof UpstreamApiError
            ? err.status === 502
              ? 503
              : err.status
            : 503;
      const errorCode =
        err instanceof ProvisioningError
          ? err.code
          : err instanceof UpstreamApiError
            ? err.upstreamCode ?? 'UPSTREAM_ERROR'
            : 'SYNC_FAILED';

      console.error('[SiteOrchestrator] sync failed', {
        tenantId,
        step: currentStep,
        status: errorStatus,
        code: errorCode,
        message: safeMessage,
      });

      await this.deps.identity
        .patchTenantDeployment(
          tenantId,
          {
            last_error: safeMessage.slice(0, 1000),
          },
          ctx,
        )
        .catch(() => {
          // Non-fatal
        });

      if (err instanceof ProvisioningError) {
        throw new ProvisioningError(errorStatus, err.code, safeMessage, err.details);
      }
      if (err instanceof UpstreamApiError) {
        throw new UpstreamApiError(
          err.service,
          errorStatus,
          safeMessage,
          err.details,
          err.upstreamCode,
        );
      }
      throw new ProvisioningError(503, 'SYNC_FAILED', safeMessage, { step: currentStep });
    }
  }

  public async updateCustomDomain(
    tenantId: string,
    input: UpdateCustomDomainInput,
    ctx: RequestContext,
  ): Promise<TenantDeployment> {
    const existing = await this.getExistingDeploymentOrNull(tenantId, ctx);
    if (!existing) {
      throw new ProvisioningError(
        404,
        'DEPLOYMENT_NOT_FOUND',
        'Este negocio aún no tiene un sitio web aprovisionado.',
      );
    }

    const normalizedDomain =
      input.custom_domain && input.custom_domain.trim()
        ? validateDomainHostname(input.custom_domain, 'custom_domain', false)
        : null;

    if (normalizedDomain && normalizedDomain === existing.default_domain) {
      throw new ProvisioningError(
        422,
        'INVALID_CUSTOM_DOMAIN',
        'El dominio personalizado no puede ser igual al dominio por defecto.',
      );
    }

    const nextStatus: CustomDomainStatus = !normalizedDomain
      ? 'NONE'
      : input.custom_domain_status && input.custom_domain_status !== 'NONE'
        ? input.custom_domain_status
        : 'PENDING_DNS';

    const verification = normalizedDomain
      ? {
          type: 'CNAME',
          host: normalizedDomain,
          target: existing.default_domain,
          provider: 'cloudflare_for_saas',
        }
      : null;

    const updated = await this.deps.identity.patchTenantDeployment(
      tenantId,
      {
        custom_domain: normalizedDomain,
        custom_domain_status: nextStatus,
        custom_hostname_id: normalizedDomain ? existing.custom_hostname_id : null,
        custom_domain_verification: verification,
      },
      ctx,
    );

    this.deps.telemetry.emitAuditEventAsync(
      {
        event_name: 'platform.tenant_deployment.domain_updated',
        resource_type: 'tenant_deployment',
        resource_id: updated.id,
        properties: {
          target_tenant_id: tenantId,
          custom_domain: updated.custom_domain,
          custom_domain_status: updated.custom_domain_status,
        },
      },
      ctx,
    );

    return updated;
  }

  /**
   * Idempotently deprovisions a tenant's website deployment without ever touching tenant
   * business data (`tenants`, clients, catalog, bookings, `site_sections`, or R2 media).
   *
   * 1. Guards against protected platform Workers (`403 PROTECTED_WORKER`).
   * 2. Cleans up Cloudflare Custom Domain, Build Triggers, Deploy Hooks, and Worker script (tolerate 404).
   * 3. Removes ONLY orchestrator-managed webhooks from `identity-api`, `content-api`, `catalog-api`, and `offers-api`.
   * 4. Revokes ONLY `provisioned_api_key_id` (tolerate 404).
   * 5. Soft-deletes `tenant_deployments` in `identity-api` (freeing partial unique indexes).
   * 6. Emits `AUDIT` event `platform.tenant.deployment.deleted`.
   */
  public async deleteDeployment(tenantId: string, ctx: RequestContext): Promise<void> {
    const provisioner = this.requireProvisioner();

    const existing = await this.getExistingDeploymentOrNull(tenantId, ctx);
    if (!existing) {
      throw new ProvisioningError(
        404,
        'DEPLOYMENT_NOT_FOUND',
        'Este negocio no tiene un aprovisionamiento activo para eliminar.',
      );
    }

    if (isProtectedWorkerName(existing.worker_name)) {
      throw new ProvisioningError(
        403,
        'PROTECTED_WORKER',
        `Operación rechazada: el Worker "${existing.worker_name}" pertenece a la infraestructura protegida de la plataforma y no puede eliminarse.`,
        { step: 'deprovision_guard', worker_name: existing.worker_name },
      );
    }

    let currentStep = 'cloudflare_deprovision';
    try {
      // 1. Clean up Cloudflare resources (Custom Domain, Build Trigger, Deploy Hooks, Worker)
      await provisioner.deprovisionWorker({
        workerName: existing.worker_name,
        expectedWorkerName: existing.worker_name,
        defaultDomain: existing.default_domain,
        triggerUuid: existing.cloudflare_trigger_uuid,
      });

      // 2. Delete ONLY orchestrator-managed webhooks in identity-api
      currentStep = 'identity_cleanup_webhooks';
      if (this.deps.identity.deleteTenantWebhook) {
        const identityHooks = await this.deps.identity
          .listTenantWebhooks(tenantId, ctx)
          .catch(() => [] as PublishWebhook[]);
        for (const hook of identityHooks) {
          if (this.isOrchestratorManagedWebhook(hook, existing)) {
            await this.deps.identity.deleteTenantWebhook(tenantId, hook.id, ctx).catch((err) => {
              if (!(err instanceof UpstreamApiError && err.status === 404)) {
                console.error('[SiteOrchestrator] Failed to delete identity webhook during cleanup', {
                  tenantId,
                  webhookId: hook.id,
                  message: err instanceof Error ? err.message : String(err),
                });
              }
            });
          }
        }
      }

      // 3. Delete ONLY orchestrator-managed webhooks in content-api / catalog-api / offers-api
      currentStep = 'domain_cleanup_webhooks';
      const tenant = await this.deps.identity.getTenant(tenantId, { ctx }).catch(() => null);
      if (tenant && tenant.status.toUpperCase() === 'ACTIVE' && !tenant.deleted_at) {
        const enabledFeatures = resolveEnabledTenantFeatures(tenant);
        const hasContent =
          enabledFeatures.has('blog') ||
          enabledFeatures.has('site_sections') ||
          enabledFeatures.has('gallery');
        const hasCatalog = enabledFeatures.has('catalog') && Boolean(this.deps.catalogApi);
        const hasOffers = enabledFeatures.has('offers') && Boolean(this.deps.offersApi);

        if ((hasContent && this.deps.content.deleteWebhook) || hasCatalog || hasOffers) {
          const targetCtx = await this.buildEphemeralTargetContext(
            tenantId,
            ctx,
            enabledFeatures,
          ).catch(() => null);

          if (targetCtx) {
            if (hasContent && this.deps.content.deleteWebhook) {
              const contentHooks = await this.deps.content
                .listWebhooks(targetCtx)
                .catch(() => [] as PublishWebhook[]);
              for (const hook of contentHooks) {
                if (this.isOrchestratorManagedWebhook(hook, existing)) {
                  await this.deps.content.deleteWebhook(hook.id, targetCtx).catch(() => {
                    // Best-effort cleanup (tolerate 404/403)
                  });
                }
              }
            }

            if (hasCatalog && this.deps.catalogApi) {
              const catalogHooks = await this.deps.catalogApi
                .listWebhooks(targetCtx)
                .catch(() => [] as CatalogWebhook[]);
              for (const hook of catalogHooks) {
                if (this.isOrchestratorManagedWebhook(hook, existing)) {
                  await this.deps.catalogApi.deleteWebhook(hook.id, targetCtx).catch(() => {
                    // Best-effort cleanup (tolerate 404/403)
                  });
                }
              }
            }

            if (hasOffers && this.deps.offersApi) {
              const offerHooks = await this.deps.offersApi
                .listWebhooks(targetCtx)
                .catch(() => [] as OfferWebhook[]);
              for (const hook of offerHooks) {
                if (this.isOrchestratorManagedWebhook(hook, existing)) {
                  await this.deps.offersApi.deleteWebhook(hook.id, targetCtx).catch(() => {
                    // Best-effort cleanup (tolerate 404/403)
                  });
                }
              }
            }
          }
        }
      }

      // 4. Revoke ONLY provisioned_api_key_id (tolerate 404 if already revoked)
      currentStep = 'identity_revoke_api_key';
      if (existing.provisioned_api_key_id) {
        await this.deps.identity
          .revokeTenantApiKey(tenantId, existing.provisioned_api_key_id, ctx)
          .catch((err) => {
            if (!(err instanceof UpstreamApiError && err.status === 404)) {
              console.error('[SiteOrchestrator] Failed to revoke provisioned API key during cleanup', {
                tenantId,
                keyId: existing.provisioned_api_key_id,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          });
      }

      // 5. Soft-delete tenant_deployments record in identity-api (frees partial unique indexes)
      currentStep = 'identity_soft_delete_deployment';
      if (!this.deps.identity.deleteTenantDeployment) {
        throw new ProvisioningError(
          500,
          'DEPROVISION_UNSUPPORTED',
          'El cliente de identidad no soporta eliminación de despliegues.',
        );
      }
      await this.deps.identity.deleteTenantDeployment(tenantId, ctx);

      // 6. Emit AUDIT event
      this.deps.telemetry.emitAuditEventAsync(
        {
          event_name: 'platform.tenant.deployment.deleted',
          resource_type: 'tenant_deployment',
          resource_id: existing.id,
          properties: {
            target_tenant_id: tenantId,
            worker_name: existing.worker_name,
            default_domain: existing.default_domain,
            template_id: existing.template_id,
          },
        },
        ctx,
      );
    } catch (err) {
      if (err instanceof ProvisioningError && err.code === 'PROTECTED_WORKER') {
        throw err;
      }

      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = sanitizeSecrets(rawMessage, [this.deps.githubToken]);
      const errorStatus =
        err instanceof ProvisioningError
          ? err.status === 502
            ? 503
            : err.status
          : err instanceof UpstreamApiError
            ? err.status === 502
              ? 503
              : err.status
            : 503;
      const errorCode =
        err instanceof ProvisioningError
          ? err.code
          : err instanceof UpstreamApiError
            ? err.upstreamCode ?? 'UPSTREAM_ERROR'
            : 'DEPROVISION_FAILED';

      console.error('[SiteOrchestrator] deleteDeployment failed', {
        tenantId,
        workerName: existing.worker_name,
        step: currentStep,
        status: errorStatus,
        code: errorCode,
        message: safeMessage,
      });

      // Preserve FAILED state with clear last_error so admin can retry cleanup
      await this.deps.identity
        .patchTenantDeployment(
          tenantId,
          {
            provisioning_status: 'FAILED',
            last_error: safeMessage.slice(0, 1000),
            metadata: {
              ...(existing.metadata ?? {}),
              failed_step: currentStep,
            },
          },
          ctx,
        )
        .catch(() => {
          // Avoid masking original error
        });

      if (err instanceof ProvisioningError) {
        throw new ProvisioningError(errorStatus, err.code, safeMessage, err.details);
      }
      if (err instanceof UpstreamApiError) {
        throw new UpstreamApiError(
          err.service,
          errorStatus,
          safeMessage,
          err.details,
          err.upstreamCode,
        );
      }
      throw new ProvisioningError(503, 'DEPROVISION_FAILED', safeMessage, { step: currentStep });
    }
  }
}

export function createSiteOrchestratorWithDefaultClients(params: {
  catalog: SiteCatalogPort;
  provisioner: SiteProvisionerPort | null;
  defaultDomainBase: string;
  domainSuffix?: string;
  publicApiUrl: string;
  gitBranch: string;
  githubToken?: string;
}): SiteOrchestrator {
  return new SiteOrchestrator({
    ...params,
    identity: identityClient,
    auth: authClient,
    content: contentClient,
    catalogApi: catalogClient,
    offersApi: offersClient,
    telemetry: telemetryClient,
  });
}
