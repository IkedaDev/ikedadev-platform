import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { AuthVariables } from './middleware/auth.js';
import { UpstreamApiError, type RequestContext } from './clients/http.js';
import { FileOrGitHubCatalogClient, type SiteCatalogPort } from './provisioning/catalogClient.js';
import {
  buildSafeWatchPaths,
  CloudflareWorkersProvisioner,
  type BuildEnvVarEntry,
  type DeprovisionWorkerParams,
  type SiteProvisionerPort,
  type SyncRuntimeSecretsOptions,
  type UpsertBuildTriggerParams,
} from './provisioning/cloudflareClient.js';
import {
  deriveReadOnlySiteScopes,
  resolveTemplateModuleBreakdown,
  SiteOrchestrator,
  type SiteOrchestratorDeps,
} from './provisioning/siteOrchestrator.js';
import {
  ProvisioningError,
  suggestSafeSubdomain,
  validateWorkerName,
  type PatchTenantDeploymentCommand,
  type RuntimeMode,
  type SiteBlueprint,
  type SiteCatalogManifest,
  type SiteManifestItem,
  type TenantDeployment,
  type UpsertTenantDeploymentCommand,
} from './provisioning/types.js';
import { createPlatformDeploymentsRoutes } from './routes/platformDeployments.js';
import { platformTenantsRoutes } from './routes/platformTenants/index.js';
import type {
  ApiKeySummary,
  CatalogWebhook,
  CreatedApiKey,
  OfferWebhook,
  PublishWebhook,
  Tenant,
} from './types/platform.js';

const TENANT_A_ID = '11111111-1111-4111-8111-111111111111';
const PLATFORM_ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET_RAW_KEY = 'ik_live_super_secret_tenant_key_987654321';
const SECRET_CF_TOKEN = 'cf_secret_token_do_not_leak_123456789';
const SECRET_GH_TOKEN = 'ghp_secret_github_token_do_not_leak_999';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeTenant(overrides?: Partial<Tenant>): Tenant {
  return {
    id: TENANT_A_ID,
    slug: 'anami-studio',
    name: 'Anami Masoterapia',
    status: 'ACTIVE',
    config: {
      features: {
        site_sections: true,
        blog: true,
        catalog: true,
        gallery: false,
        offers: false,
        events: true,
        media: true,
        inventory: false,
      },
    },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

const STATIC_SITE_MANIFEST: SiteManifestItem = {
  id: 'services-meadow',
  name: 'Services Meadow',
  description: 'Plantilla de servicios',
  tier: 'template',
  package_path: 'sites/services-meadow',
  runtime: { mode: 'static-only', hybrid_features: ['bookings'] },
  supported_modules: ['site_sections', 'blog', 'catalog'],
  themes: ['default', 'meadow'],
  default_theme: 'meadow',
  blueprint_file: 'services-meadow.blueprint.json',
  preview_url: null,
};

const HYBRID_SITE_MANIFEST: SiteManifestItem = {
  id: 'anami-masoterapia',
  name: 'Anami Semi-Custom',
  description: 'Sitio híbrido con reservas',
  tier: 'semi-custom',
  package_path: 'apps/anami-masoterapia',
  runtime: { mode: 'hybrid-worker', hybrid_features: [] },
  supported_modules: ['site_sections', 'blog', 'catalog', 'bookings'],
  themes: ['default', 'botanical'],
  default_theme: 'botanical',
  blueprint_file: 'anami-masoterapia.blueprint.json',
  preview_url: null,
};

const SAMPLE_BLUEPRINT: SiteBlueprint = {
  schema_version: 1,
  template: 'services-meadow',
  sections: [{ section_key: 'hero', title: 'Hero', fields_schema: [] }],
};

function createFakeCatalog(sites: SiteManifestItem[] = [STATIC_SITE_MANIFEST, HYBRID_SITE_MANIFEST]): SiteCatalogPort {
  const manifest: SiteCatalogManifest = { schema_version: 1, sites };
  return {
    async listCatalog() {
      return manifest;
    },
    async getSiteById(id: string) {
      return sites.find((s) => s.id === id) ?? null;
    },
    async getBlueprint() {
      return SAMPLE_BLUEPRINT;
    },
    clearCache() {
      // noop
    },
  };
}

interface ProvisionerSpy {
  port: SiteProvisionerPort;
  ensuredWorkers: string[];
  triggers: UpsertBuildTriggerParams[];
  buildVars: BuildEnvVarEntry[][];
  runtimeSecretsCalls: Array<{
    workerName: string;
    runtimeMode: RuntimeMode;
    secrets: Record<string, string>;
    options?: SyncRuntimeSecretsOptions;
  }>;
  attachedDomains: Array<{ workerName: string; hostname: string }>;
  deployHooks: Array<{ workerName: string; branch: string; hookName: string }>;
  triggeredBuilds: Array<{ triggerUuid: string; branch?: string }>;
  deprovisionedWorkers: DeprovisionWorkerParams[];
  failOnTriggerBuildOnce: boolean;
}

function createProvisionerSpy(): ProvisionerSpy {
  const spy: ProvisionerSpy = {
    ensuredWorkers: [],
    triggers: [],
    buildVars: [],
    runtimeSecretsCalls: [],
    attachedDomains: [],
    deployHooks: [],
    triggeredBuilds: [],
    deprovisionedWorkers: [],
    failOnTriggerBuildOnce: false,
    port: {
      async ensureWorker(workerName) {
        spy.ensuredWorkers.push(workerName);
        return { scriptTag: `tag-${workerName}` };
      },
      async upsertBuildTrigger(params) {
        spy.triggers.push(params);
        return { triggerUuid: params.existingTriggerUuid ?? 'trig-uuid-1' };
      },
      async syncBuildVariables(_triggerUuid, variables) {
        spy.buildVars.push(variables);
      },
      async syncRuntimeSecrets(workerName, runtimeMode, secrets, options) {
        spy.runtimeSecretsCalls.push({ workerName, runtimeMode, secrets, options });
      },
      async attachCustomDomain(workerName, hostname) {
        spy.attachedDomains.push({ workerName, hostname });
        return { domainId: `dom-${hostname}`, hostname };
      },
      async ensureDeployHook(workerName, branch, hookName) {
        spy.deployHooks.push({ workerName, branch, hookName });
        return {
          hookUuid: 'hook-uuid-1',
          hookUrl: 'https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/hook-uuid-1',
        };
      },
      async triggerBuild(triggerUuid, branch) {
        spy.triggeredBuilds.push({ triggerUuid, branch });
        if (spy.failOnTriggerBuildOnce) {
          spy.failOnTriggerBuildOnce = false;
          throw new Error(`Cloudflare build failed with ${SECRET_RAW_KEY} and ${SECRET_GH_TOKEN}`);
        }
        return { buildUuid: 'build-uuid-1' };
      },
      async deprovisionWorker(params) {
        spy.deprovisionedWorkers.push(params);
      },
    },
  };
  return spy;
}

function createFakeOrchestratorEnv(opts?: {
  tenant?: Tenant;
  provisioner?: SiteProvisionerPort | null;
  catalog?: SiteCatalogPort;
  sites?: SiteManifestItem[];
  domainSuffix?: string;
}) {
  let tenant = opts?.tenant ?? makeTenant();
  let storedDeployment: TenantDeployment | null = null;
  const createdApiKeys: Array<{ tenantId: string; name: string; scopes: string[]; id: string }> = [];
  const revokedApiKeys: string[] = [];
  const identityWebhooks: PublishWebhook[] = [];
  const contentWebhooks: PublishWebhook[] = [];
  const catalogWebhooks: CatalogWebhook[] = [];
  const offerWebhooks: OfferWebhook[] = [];
  const importedBlueprints: Array<{ auth?: string; template?: string }> = [];
  const auditEvents: Array<{ event_name: string; properties?: Record<string, unknown> }> = [];
  let keyCounter = 0;

  const deps: SiteOrchestratorDeps = {
    catalog: opts?.catalog ?? createFakeCatalog(opts?.sites),
    provisioner: opts?.provisioner === undefined ? createProvisionerSpy().port : opts.provisioner,
    defaultDomainBase: 'ikedadev.com',
    domainSuffix: opts?.domainSuffix ?? '',
    publicApiUrl: 'https://api.ikedadev.com',
    gitBranch: 'main',
    githubToken: SECRET_GH_TOKEN,
    identity: {
      async getTenant() {
        return tenant;
      },
      async getTenantDeployment() {
        if (!storedDeployment) {
          throw new UpstreamApiError('identity-api', 404, 'Not found');
        }
        return structuredClone(storedDeployment);
      },
      async upsertTenantDeployment(tenantId, cmd: UpsertTenantDeploymentCommand) {
        const now = new Date().toISOString();
        storedDeployment = {
          id: storedDeployment?.id ?? 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          tenant_id: tenantId,
          deployment_mode: cmd.deployment_mode ?? 'DEDICATED_WORKER',
          template_id: cmd.template_id,
          site_tier: cmd.site_tier ?? 'template',
          runtime_mode: cmd.runtime_mode ?? 'static-only',
          worker_name: cmd.worker_name,
          site_theme: cmd.site_theme ?? 'default',
          default_domain: cmd.default_domain,
          custom_domain: cmd.custom_domain ?? null,
          custom_domain_status: cmd.custom_domain_status ?? 'NONE',
          custom_hostname_id: cmd.custom_hostname_id ?? null,
          custom_domain_verification: cmd.custom_domain_verification ?? null,
          cloudflare_trigger_uuid: cmd.cloudflare_trigger_uuid ?? null,
          provisioned_api_key_id: cmd.provisioned_api_key_id ?? null,
          provisioning_status: cmd.provisioning_status ?? 'PENDING',
          last_provisioned_at: cmd.last_provisioned_at ?? null,
          last_error: cmd.last_error ?? null,
          metadata: cmd.metadata ?? {},
          created_at: storedDeployment?.created_at ?? now,
          updated_at: now,
          deleted_at: null,
        };
        return structuredClone(storedDeployment);
      },
      async patchTenantDeployment(_tenantId, cmd: PatchTenantDeploymentCommand) {
        if (!storedDeployment) {
          throw new UpstreamApiError('identity-api', 404, 'Not found');
        }
        storedDeployment = {
          ...storedDeployment,
          ...(cmd.deployment_mode !== undefined ? { deployment_mode: cmd.deployment_mode } : {}),
          ...(cmd.runtime_mode !== undefined ? { runtime_mode: cmd.runtime_mode } : {}),
          ...(cmd.site_theme !== undefined ? { site_theme: cmd.site_theme } : {}),
          ...(cmd.custom_domain !== undefined ? { custom_domain: cmd.custom_domain } : {}),
          ...(cmd.custom_domain_status !== undefined
            ? { custom_domain_status: cmd.custom_domain_status }
            : {}),
          ...(cmd.custom_hostname_id !== undefined
            ? { custom_hostname_id: cmd.custom_hostname_id }
            : {}),
          ...(cmd.custom_domain_verification !== undefined
            ? { custom_domain_verification: cmd.custom_domain_verification }
            : {}),
          ...(cmd.cloudflare_trigger_uuid !== undefined
            ? { cloudflare_trigger_uuid: cmd.cloudflare_trigger_uuid }
            : {}),
          ...(cmd.provisioned_api_key_id !== undefined
            ? { provisioned_api_key_id: cmd.provisioned_api_key_id }
            : {}),
          ...(cmd.provisioning_status !== undefined
            ? { provisioning_status: cmd.provisioning_status }
            : {}),
          ...(cmd.last_provisioned_at !== undefined
            ? { last_provisioned_at: cmd.last_provisioned_at }
            : {}),
          ...(cmd.last_error !== undefined ? { last_error: cmd.last_error } : {}),
          ...(cmd.metadata !== undefined ? { metadata: cmd.metadata } : {}),
          updated_at: new Date().toISOString(),
        };
        return structuredClone(storedDeployment);
      },
      async deleteTenantDeployment() {
        if (!storedDeployment) {
          throw new UpstreamApiError('identity-api', 404, 'Not found');
        }
        storedDeployment = null;
      },
      async createTenantApiKey(tenantId, cmd): Promise<CreatedApiKey> {
        keyCounter += 1;
        const id = `00000000-0000-4000-8000-00000000000${keyCounter}`;
        createdApiKeys.push({ tenantId, name: cmd.name, scopes: cmd.scopes, id });
        return {
          key: {
            id,
            tenant_id: tenantId,
            name: cmd.name,
            key_prefix: 'ik_live_1234',
            scopes: cmd.scopes,
            is_active: true,
            expires_at: null,
            last_used_at: null,
            created_at: new Date().toISOString(),
            revoked_at: null,
          },
          raw_key: `${SECRET_RAW_KEY}_${keyCounter}`,
        };
      },
      async listTenantApiKeys(): Promise<ApiKeySummary[]> {
        return createdApiKeys.map((k) => ({
          id: k.id,
          tenant_id: k.tenantId,
          name: k.name,
          key_prefix: 'ik_live_1234',
          scopes: k.scopes,
          is_active: !revokedApiKeys.includes(k.id),
          expires_at: null,
          last_used_at: null,
          created_at: new Date().toISOString(),
          revoked_at: revokedApiKeys.includes(k.id) ? new Date().toISOString() : null,
        }));
      },
      async revokeTenantApiKey(_tenantId, keyId) {
        revokedApiKeys.push(keyId);
      },
      async listTenantWebhooks() {
        return [...identityWebhooks];
      },
      async createTenantWebhook(tenantId, cmd) {
        const hook: PublishWebhook = {
          id: `id-hook-${identityWebhooks.length + 1}`,
          tenant_id: tenantId,
          name: cmd.name,
          target_url: cmd.target_url,
          events: cmd.events ?? [],
          is_active: cmd.is_active ?? true,
          trigger_mode: cmd.trigger_mode ?? 'DEBOUNCED',
          cooldown_seconds: cmd.cooldown_seconds ?? 90,
          pending_changes_count: 0,
          pending_since: null,
          last_triggered_at: null,
          last_status_code: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          deleted_at: null,
        };
        identityWebhooks.push(hook);
        return hook;
      },
      async deleteTenantWebhook(_tenantId, webhookId) {
        const idx = identityWebhooks.findIndex((h) => h.id === webhookId);
        if (idx >= 0) identityWebhooks.splice(idx, 1);
      },
    },
    auth: {
      async switchTenant(_authorization, targetTenantId) {
        return {
          kind: 'ok',
          data: {
            access_token: `ephemeral-switched-jwt-${targetTenantId}`,
            token_type: 'Bearer',
            expires_in: 300,
            tenant_id: targetTenantId,
            tenant_slug: tenant.slug,
            tenant_name: tenant.name,
          },
        };
      },
    },
    content: {
      async listWebhooks() {
        return [...contentWebhooks];
      },
      async createWebhook(payload) {
        const hook: PublishWebhook = {
          id: `content-hook-${contentWebhooks.length + 1}`,
          tenant_id: tenant.id,
          name: String(payload.name ?? 'Rebuild'),
          target_url: String(payload.target_url ?? ''),
          events: [],
          is_active: true,
          trigger_mode: 'DEBOUNCED',
          cooldown_seconds: 60,
          pending_changes_count: 0,
          pending_since: null,
          last_triggered_at: null,
          last_status_code: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          deleted_at: null,
        };
        contentWebhooks.push(hook);
        return hook;
      },
      async deleteWebhook(id) {
        const idx = contentWebhooks.findIndex((h) => h.id === id);
        if (idx >= 0) contentWebhooks.splice(idx, 1);
      },
      async importSections(payload, ctx?: RequestContext) {
        importedBlueprints.push({ auth: ctx?.authorization, template: payload.template });
        return {
          created: payload.sections.length,
          updated: 0,
          skipped: 0,
          section_keys: payload.sections.map((s) => s.section_key),
        };
      },
    },
    catalogApi: {
      async listWebhooks() {
        return [...catalogWebhooks];
      },
      async createWebhook(payload) {
        const hook: CatalogWebhook = {
          id: `catalog-hook-${catalogWebhooks.length + 1}`,
          tenant_id: tenant.id,
          name: String(payload.name ?? 'Catalog Rebuild'),
          target_url: String(payload.target_url ?? ''),
          events: [],
          is_active: true,
          trigger_mode: 'DEBOUNCED',
          cooldown_seconds: 60,
          pending_changes_count: 0,
          pending_since: null,
          last_triggered_at: null,
          last_status_code: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          deleted_at: null,
        };
        catalogWebhooks.push(hook);
        return hook;
      },
      async deleteWebhook(id) {
        const idx = catalogWebhooks.findIndex((h) => h.id === id);
        if (idx >= 0) catalogWebhooks.splice(idx, 1);
      },
    },
    offersApi: {
      async listWebhooks() {
        return [...offerWebhooks];
      },
      async createWebhook(payload) {
        const hook: OfferWebhook = {
          id: `offer-hook-${offerWebhooks.length + 1}`,
          tenant_id: tenant.id,
          name: String(payload.name ?? 'Offers Rebuild'),
          target_url: String(payload.target_url ?? ''),
          events: [],
          is_active: true,
          trigger_mode: 'DEBOUNCED',
          cooldown_seconds: 60,
          pending_changes_count: 0,
          pending_since: null,
          last_triggered_at: null,
          last_status_code: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          deleted_at: null,
        };
        offerWebhooks.push(hook);
        return hook;
      },
      async deleteWebhook(id) {
        const idx = offerWebhooks.findIndex((h) => h.id === id);
        if (idx >= 0) offerWebhooks.splice(idx, 1);
      },
    },
    telemetry: {
      emitAuditEventAsync(input) {
        auditEvents.push({ event_name: input.event_name, properties: input.properties });
      },
    },
  };

  return {
    deps,
    orchestrator: new SiteOrchestrator(deps),
    setTenant: (next: Tenant) => {
      tenant = next;
    },
    setStoredDeployment: (next: TenantDeployment | null) => {
      storedDeployment = next;
    },
    getStoredDeployment: () => storedDeployment,
    createdApiKeys,
    revokedApiKeys,
    identityWebhooks,
    contentWebhooks,
    catalogWebhooks,
    offerWebhooks,
    importedBlueprints,
    auditEvents,
  };
}

function mountAppWithRole(orchestrator: SiteOrchestrator, roles: string[]) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use('*', async (c, next) => {
    c.set('authorization', 'Bearer platform-admin-jwt-token');
    c.set('actorId', PLATFORM_ADMIN_ID);
    c.set('tenantId', '99999999-9999-4999-8999-999999999999');
    c.set('roles', roles);
    c.set('authMethod', 'session');
    await next();
  });
  app.route('/api/platform/tenants', platformTenantsRoutes);
  app.route('/api/platform', createPlatformDeploymentsRoutes(orchestrator));
  return app;
}

describe('Site Provisioning — RBAC & Controlled Errors', () => {
  it('forbids tenant:admin and staff (tenant:member) with 403 on all provisioning routes', async () => {
    const env = createFakeOrchestratorEnv();

    for (const deniedRoles of [['tenant:admin'], ['tenant:member'], ['content:sections:publish']]) {
      const app = mountAppWithRole(env.orchestrator, deniedRoles);

      const endpoints: Array<[string, string, unknown?]> = [
        ['GET', '/api/platform/site-catalog'],
        ['GET', `/api/platform/tenants/${TENANT_A_ID}/deployment`],
        ['POST', `/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, { template_id: 'services-meadow' }],
        ['POST', `/api/platform/tenants/${TENANT_A_ID}/deployment/sync`, {}],
        ['PATCH', `/api/platform/tenants/${TENANT_A_ID}/deployment/domain`, { custom_domain: 'www.anami.cl' }],
        ['DELETE', `/api/platform/tenants/${TENANT_A_ID}/deployment`],
      ];

      for (const [method, url, body] of endpoints) {
        const res = await app.request(url, {
          method,
          ...(body !== undefined
            ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {}),
        });
        assert.equal(res.status, 403, `Expected 403 for ${deniedRoles.join(',')} on ${method} ${url}`);
      }
    }
  });

  it('returns controlled 503 PROVISIONING_NOT_CONFIGURED when Cloudflare credentials are absent', async () => {
    const env = createFakeOrchestratorEnv({ provisioner: null });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    const res = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(res.status, 503);
    const json = (await res.json()) as { code: string };
    assert.equal(json.code, 'PROVISIONING_NOT_CONFIGURED');
  });

  it('rejects SUSPENDED tenant early with 409 TENANT_NOT_ACTIVE before touching Cloudflare', async () => {
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({
      tenant: makeTenant({ status: 'SUSPENDED' }),
      provisioner: spy.port,
    });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    const res = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(res.status, 409);
    const json = (await res.json()) as { code: string };
    assert.equal(json.code, 'TENANT_NOT_ACTIVE');
    assert.equal(spy.ensuredWorkers.length, 0);
  });
});

describe('Site Provisioning — Watch Paths, Runtime Secrets & Anti-Hijack', () => {
  it('buildSafeWatchPaths never includes pnpm-lock.yaml and always excludes it', () => {
    const paths = buildSafeWatchPaths('sites/services-meadow');
    assert.deepEqual(paths.pathIncludes, [
      'sites/services-meadow/**',
      'packages/**',
      'pnpm-workspace.yaml',
    ]);
    assert.equal(
      paths.pathIncludes.some((p) => p.includes('pnpm-lock.yaml')),
      false,
    );
    assert.ok(paths.pathExcludes.includes('pnpm-lock.yaml'));
  });

  it('CloudflareWorkersProvisioner never injects runtime secrets on static-only and never sends override_existing_origin', async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      let body: Record<string, unknown> | undefined;
      if (typeof init?.body === 'string') {
        body = JSON.parse(init.body) as Record<string, unknown>;
      }
      calls.push({ method, url, body });

      if (url.includes('/workers/domains')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dom-1', hostname: 'anami.ikedadev.com' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ success: true, result: { trigger_uuid: 't-1' } }), {
        status: 200,
      });
    }) as typeof fetch;

    const cf = new CloudflareWorkersProvisioner({
      apiToken: SECRET_CF_TOKEN,
      accountId: 'acc-1',
      zoneId: 'zone-1',
      repoConnectionUuid: 'repo-1',
      buildTokenUuid: 'bt-1',
    });

    // static-only must perform ZERO secret PUT calls
    await cf.syncRuntimeSecrets('anami-studio', 'static-only', {
      IKEDA_API_KEY: SECRET_RAW_KEY,
      IKEDA_API_URL: 'https://api.ikedadev.com',
    });
    assert.equal(calls.length, 0);

    // hybrid-worker must PUT both secrets
    await cf.syncRuntimeSecrets('anami-studio', 'hybrid-worker', {
      IKEDA_API_KEY: SECRET_RAW_KEY,
      IKEDA_API_URL: 'https://api.ikedadev.com',
    });
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.method === 'PUT' && c.url.endsWith('/workers/scripts/anami-studio/secrets')));

    // attachCustomDomain must NEVER pass override_existing_origin
    await cf.attachCustomDomain('anami-studio', 'anami-studio.ikedadev.com');
    const domainCall = calls.find((c) => c.url.includes('/workers/domains'));
    assert.ok(domainCall);
    assert.equal('override_existing_origin' in (domainCall.body ?? {}), false);

    // upsertBuildTrigger must exclude pnpm-lock.yaml
    await cf.upsertBuildTrigger({
      scriptTag: 'tag-1',
      workerName: 'anami-studio',
      triggerName: 'kropy-anami-studio-prod',
      branch: 'main',
      rootDirectory: '/',
      buildCommand: 'pnpm build',
      deployCommand: 'npx wrangler deploy --name anami-studio',
      packagePath: 'sites/services-meadow',
    });
    const triggerPost = calls.find((c) => c.method === 'POST' && c.url.endsWith('/builds/triggers'));
    assert.ok(triggerPost);
    assert.equal(
      (triggerPost.body?.path_includes as string[]).includes('pnpm-lock.yaml'),
      false,
    );
    assert.deepEqual(triggerPost.body?.path_excludes, ['pnpm-lock.yaml']);
  });

  it('CloudflareWorkersProvisioner sends exact Cloudflare OpenAPI payloads and maps 4xx to 422 (never 502)', async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      let body: Record<string, unknown> | undefined;
      if (typeof init?.body === 'string') {
        body = JSON.parse(init.body) as Record<string, unknown>;
      }
      calls.push({ method, url, body });

      if (method === 'GET' && url.endsWith('/workers/scripts')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'anami-studio', tag: 'acc557fd95e548509bdc635dde7e420c' }],
          }),
          { status: 200 },
        );
      }
      if (method === 'GET' && url.endsWith('/deploy_hooks')) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/deploy_hooks')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deploy_hook_uuid: 'dh-uuid-1', deploy_hook_name: body?.deploy_hook_name },
          }),
          { status: 200 },
        );
      }
      if (method === 'PATCH' && url.includes('/builds/triggers/trig-existing')) {
        return new Response(
          JSON.stringify({ success: true, result: { trigger_uuid: 'trig-existing' } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 10001, message: `Invalid request body for ${SECRET_CF_TOKEN}` }],
        }),
        { status: 400 },
      );
    }) as typeof fetch;

    const cf = new CloudflareWorkersProvisioner({
      apiToken: SECRET_CF_TOKEN,
      accountId: 'acc-1',
      zoneId: 'zone-1',
      repoConnectionUuid: 'repo-1',
      buildTokenUuid: 'bt-1',
    });

    // ensureWorker reads real 32-hex tag from GET /workers/scripts
    const worker = await cf.ensureWorker('anami-studio');
    assert.equal(worker.scriptTag, 'acc557fd95e548509bdc635dde7e420c');

    // PATCH /builds/triggers/{uuid} must OMIT immutable fields external_script_id & repo_connection_uuid
    await cf.upsertBuildTrigger({
      scriptTag: worker.scriptTag,
      workerName: 'anami-studio',
      existingTriggerUuid: 'trig-existing',
      triggerName: 'kropy-anami-studio-prod',
      branch: 'main',
      rootDirectory: '/',
      buildCommand: 'pnpm build',
      deployCommand: 'npx wrangler deploy --name anami-studio',
      packagePath: 'apps/anami-masoterapia',
    });
    const patchCall = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/builds/triggers/trig-existing'));
    assert.ok(patchCall);
    assert.equal('external_script_id' in (patchCall.body ?? {}), false);
    assert.equal('repo_connection_uuid' in (patchCall.body ?? {}), false);

    // POST /deploy_hooks must send `deploy_hook_name` (NOT `name`) and `branch`
    const hook = await cf.ensureDeployHook('anami-studio', 'main', 'ikeda-rebuild-anami-studio');
    assert.equal(hook.hookUuid, 'dh-uuid-1');
    const hookPost = calls.find((c) => c.method === 'POST' && c.url.endsWith('/deploy_hooks'));
    assert.ok(hookPost);
    assert.equal(hookPost.body?.deploy_hook_name, 'ikeda-rebuild-anami-studio');
    assert.equal(hookPost.body?.branch, 'main');
    assert.equal('name' in (hookPost.body ?? {}), false);

    // Cloudflare 400 must map to 422 CLOUDFLARE_BAD_REQUEST (never 502) with step & sanitized code/message
    await assert.rejects(
      () => cf.triggerBuild('trig-bad'),
      (err: unknown) => {
        assert.ok(err instanceof ProvisioningError);
        assert.equal(err.status, 422);
        assert.equal(err.code, 'CLOUDFLARE_BAD_REQUEST');
        assert.ok(err.message.includes('[triggerBuild]'));
        assert.ok(err.message.includes('[10001]'));
        assert.equal(err.message.includes(SECRET_CF_TOKEN), false);
        return true;
      },
    );
  });

  it('deriveReadOnlySiteScopes treats offers as opt-in (false when omitted) matching ikeda-core', () => {
    const scopes = deriveReadOnlySiteScopes(
      makeTenant({
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            // offers omitted intentionally (defaults to false in ikeda-core)
          },
        },
      }),
    );
    assert.equal(scopes.includes('offers:read'), false);
    assert.ok(scopes.includes('content:sections:read'));
    assert.ok(scopes.includes('content:blog:read'));
    assert.ok(scopes.includes('catalog:read'));
  });

  it('CloudflareWorkersProvisioner sanitizes API token from error responses', async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 9999, message: `Bad auth for ${SECRET_CF_TOKEN}` }],
        }),
        { status: 500 },
      );
    }) as typeof fetch;

    const cf = new CloudflareWorkersProvisioner({
      apiToken: SECRET_CF_TOKEN,
      accountId: 'acc-1',
      zoneId: 'zone-1',
      repoConnectionUuid: 'repo-1',
      buildTokenUuid: 'bt-1',
    });

    await assert.rejects(
      () => cf.triggerBuild('trig-1'),
      (err: unknown) => {
        assert.ok(err instanceof ProvisioningError);
        assert.equal(err.message.includes(SECRET_CF_TOKEN), false);
        assert.ok(err.message.includes('[REDACTED]'));
        return true;
      },
    );
  });
});

describe('Site Provisioning — Orchestration, Idempotency & Secret Isolation', () => {
  it('derives strictly read-only M2M scopes matching active modules (never admin or write)', () => {
    const scopes = deriveReadOnlySiteScopes(makeTenant());
    assert.deepEqual(scopes.sort(), [
      'catalog:read',
      'content:blog:read',
      'content:sections:read',
      'events:read',
      'media:read',
    ]);
    for (const scope of scopes) {
      assert.ok(scope.endsWith(':read'), `Unexpected non-read scope: ${scope}`);
      assert.notEqual(scope, 'platform:admin');
      assert.notEqual(scope, 'tenant:admin');
      assert.notEqual(scope, '*');
    }
  });

  it('provisions static-only site, uses ephemeral switch-tenant JWT for content-api, and never leaks secrets', async () => {
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({
      tenant: makeTenant({
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            bookings: false, // keeps services-meadow in static-only mode
          },
        },
      }),
      provisioner: spy.port,
    });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    const res = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(res.status, 201);
    const rawBody = await res.text();
    assert.equal(rawBody.includes(SECRET_RAW_KEY), false, 'API key plaintext must NEVER be returned');
    assert.equal(rawBody.includes(SECRET_GH_TOKEN), false, 'GitHub token must NEVER be returned');

    const json = JSON.parse(rawBody) as { success: boolean; data: TenantDeployment };
    assert.equal(json.data.provisioning_status, 'ACTIVE');
    assert.equal(json.data.runtime_mode, 'static-only');
    assert.equal(json.data.default_domain, 'anami-studio.ikedadev.com');

    // Runtime secrets call must see static-only
    assert.equal(spy.runtimeSecretsCalls.length, 1);
    assert.equal(spy.runtimeSecretsCalls[0]?.runtimeMode, 'static-only');

    // Content blueprint imported using ephemeral switched-tenant JWT (not caller's home JWT)
    assert.equal(env.importedBlueprints.length, 1);
    assert.equal(
      env.importedBlueprints[0]?.auth,
      `Bearer ephemeral-switched-jwt-${TENANT_A_ID}`,
    );

    // Webhooks registered in both identity-api and content-api
    assert.equal(env.identityWebhooks.length, 1);
    assert.equal(env.contentWebhooks.length, 1);
    assert.ok(env.auditEvents.some((e) => e.event_name === 'platform.tenant_deployment.provisioned'));
  });

  it('recovers idempotently after partial failure without duplicating webhooks or blueprint imports and redacts last_error', async () => {
    const spy = createProvisionerSpy();
    spy.failOnTriggerBuildOnce = true;

    const env = createFakeOrchestratorEnv({ provisioner: spy.port });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // Attempt 1: fails at final triggerBuild step
    const failRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'anami-masoterapia' }),
    });
    assert.equal(failRes.status, 503);
    const failBody = await failRes.text();
    assert.equal(failBody.includes(SECRET_RAW_KEY), false);
    assert.equal(failBody.includes(SECRET_GH_TOKEN), false);

    const failedState = env.getStoredDeployment();
    assert.equal(failedState?.provisioning_status, 'FAILED');
    assert.equal(failedState?.last_error?.includes(SECRET_RAW_KEY), false);
    assert.equal(failedState?.last_error?.includes(SECRET_GH_TOKEN), false);
    assert.equal(env.importedBlueprints.length, 1);

    // Calling sync while initial provision never completed must return 409 PROVISION_INCOMPLETE
    const incompleteSyncRes = await app.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/sync`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(incompleteSyncRes.status, 409);
    const incompleteSyncJson = (await incompleteSyncRes.json()) as { code: string };
    assert.equal(incompleteSyncJson.code, 'PROVISION_INCOMPLETE');

    // Attempt 2: retry succeeds idempotently
    const okRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'anami-masoterapia' }),
    });
    assert.equal(okRes.status, 201);
    const okJson = (await okRes.json()) as { data: TenantDeployment };
    assert.equal(okJson.data.provisioning_status, 'ACTIVE');
    assert.equal(okJson.data.runtime_mode, 'hybrid-worker');
    assert.equal(okJson.data.last_error, null);

    // No duplicate webhooks, no duplicate blueprint import, superseded key revoked
    assert.equal(env.identityWebhooks.length, 1);
    assert.equal(env.contentWebhooks.length, 1);
    assert.equal(env.importedBlueprints.length, 1);
    assert.equal(env.revokedApiKeys.length, 1);
  });

  it('supports PATCH /domain to set PENDING_DNS with CNAME metadata and clear back to NONE', async () => {
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({ provisioner: spy.port });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });

    const setRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/domain`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ custom_domain: 'www.anami-masoterapia.cl' }),
    });
    assert.equal(setRes.status, 200);
    const setJson = (await setRes.json()) as { data: TenantDeployment };
    assert.equal(setJson.data.custom_domain, 'www.anami-masoterapia.cl');
    assert.equal(setJson.data.custom_domain_status, 'PENDING_DNS');

    const clearRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/domain`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ custom_domain: null }),
    });
    assert.equal(clearRes.status, 200);
    const clearJson = (await clearRes.json()) as { data: TenantDeployment };
    assert.equal(clearJson.data.custom_domain, null);
    assert.equal(clearJson.data.custom_domain_status, 'NONE');
  });
});

describe('FileOrGitHubCatalogClient — Local Reads, Zod Validation & SSRF Allowlist', () => {
  it('reads and caches catalog.manifest.json and blueprint from local directory', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kropy-catalog-test-'));
    try {
      await writeFile(
        path.join(tmpDir, 'catalog.manifest.json'),
        JSON.stringify({ schema_version: 1, sites: [STATIC_SITE_MANIFEST] }),
        'utf8',
      );
      await writeFile(
        path.join(tmpDir, 'services-meadow.blueprint.json'),
        JSON.stringify(SAMPLE_BLUEPRINT),
        'utf8',
      );

      const client = new FileOrGitHubCatalogClient({ source: tmpDir, cacheTtlMs: 30_000 });
      const catalog = await client.listCatalog();
      assert.equal(catalog.sites.length, 1);
      assert.equal(catalog.sites[0]?.id, 'services-meadow');

      const site = await client.getSiteById('services-meadow');
      assert.ok(site);
      const bp = await client.getBlueprint(site);
      assert.equal(bp?.sections.length, 1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses canonical kropy-tenants catalog.manifest.json format (rel_dir, themes object, modules.supported, exported_at, without name)', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kropy-canonical-catalog-'));
    try {
      const canonicalManifest = {
        schema_version: 1,
        exported_at: '2026-12-30T02:00:00Z',
        sites: [
          {
            id: 'anami-masoterapia',
            package_name: '@kropy/anami-masoterapia',
            worker_name_default: 'anami-masoterapia',
            tier: 'semi-custom',
            rel_dir: 'apps/anami-masoterapia',
            runtime: {
              mode: 'hybrid-worker',
              hybrid_features: ['bookings'],
            },
            themes: {
              default: 'botanical',
              available: ['botanical', 'meadow'],
              supports_color_mode_toggle: true,
            },
            modules: {
              supported: ['site_sections', 'blog', 'catalog', 'bookings'],
            },
            blueprint_file: 'anami-masoterapia.blueprint.json',
          },
          {
            id: 'base',
            package_name: '@kropy/site-base',
            worker_name_default: 'kropy-base',
            tier: 'template',
            rel_dir: 'templates/base',
            runtime: {
              mode: 'static-only',
            },
            themes: {
              default: 'default',
              available: ['default', 'slate'],
              supports_color_mode_toggle: false,
            },
            modules: {
              supported: ['site_sections', 'blog'],
            },
          },
        ],
      };

      await writeFile(
        path.join(tmpDir, 'catalog.manifest.json'),
        JSON.stringify(canonicalManifest),
        'utf8',
      );

      const client = new FileOrGitHubCatalogClient({ source: tmpDir, cacheTtlMs: 30_000 });
      const catalog = await client.listCatalog();

      assert.equal(catalog.schema_version, 1);
      assert.equal(catalog.generated_at, '2026-12-30T02:00:00Z');
      assert.equal(catalog.sites.length, 2);

      const anami = catalog.sites[0];
      assert.ok(anami);
      assert.equal(anami.id, 'anami-masoterapia');
      assert.equal(anami.name, 'Anami Masoterapia');
      assert.equal(anami.package_path, 'apps/anami-masoterapia');
      assert.equal(anami.default_theme, 'botanical');
      assert.deepEqual(anami.themes, ['botanical', 'meadow']);
      assert.equal(anami.supports_color_mode_toggle, true);
      assert.deepEqual(anami.supported_modules, ['site_sections', 'blog', 'catalog', 'bookings']);
      assert.equal(anami.runtime.mode, 'hybrid-worker');

      const base = catalog.sites[1];
      assert.ok(base);
      assert.equal(base.id, 'base');
      assert.equal(base.name, 'Kropy Base');
      assert.equal(base.package_path, 'templates/base');
      assert.equal(base.default_theme, 'default');
      assert.deepEqual(base.themes, ['default', 'slate']);
      assert.deepEqual(base.supported_modules, ['site_sections', 'blog']);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects non-allowlisted remote catalog hosts (anti-SSRF)', async () => {
    const client = new FileOrGitHubCatalogClient({
      source: 'https://evil.internal.example/blueprints',
    });
    await assert.rejects(
      () => client.listCatalog(),
      (err: unknown) => err instanceof ProvisioningError && err.code === 'INVALID_CATALOG_SOURCE',
    );
  });
});

describe('Site Provisioning — Module Intersection, Subdomain Safety & Deprovisioning', () => {
  it('provisions services-meadow with offers:false without requesting offers:read, returns warnings/skipped_modules, and rotates key on sync when offers:true', async () => {
    const meadowWithOffers: SiteManifestItem = {
      ...STATIC_SITE_MANIFEST,
      supported_modules: ['site_sections', 'blog', 'catalog', 'offers'],
    };
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({
      tenant: makeTenant({
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            offers: false,
            bookings: false,
          },
        },
      }),
      provisioner: spy.port,
      sites: [meadowWithOffers],
    });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // 1. Provision with offers disabled
    const provRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(provRes.status, 201);
    const provJson = (await provRes.json()) as {
      data: TenantDeployment;
      warnings: string[];
      skipped_modules: string[];
    };
    assert.equal(provJson.data.provisioning_status, 'ACTIVE');
    assert.deepEqual(provJson.skipped_modules, ['offers']);
    assert.equal(provJson.warnings.length, 1);

    // Must NOT have requested offers:read or registered offer_webhooks
    assert.equal(env.createdApiKeys.length, 1);
    assert.equal(env.createdApiKeys[0]?.scopes.includes('offers:read'), false);
    assert.ok(env.createdApiKeys[0]?.scopes.includes('catalog:read'));
    assert.equal(env.offerWebhooks.length, 0);
    assert.equal(env.catalogWebhooks.length, 1);

    // 2. Enable offers on the tenant and call sync -> rotates API Key with offers:read, revokes old key, registers offer webhook
    env.setTenant(
      makeTenant({
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            offers: true,
            bookings: false,
          },
        },
      }),
    );

    const syncRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as {
      data: TenantDeployment;
      warnings: string[];
      skipped_modules: string[];
    };
    assert.deepEqual(syncJson.skipped_modules, []);
    assert.equal(syncJson.warnings.length, 0);

    // New key minted with offers:read, previous key revoked, build vars updated, offer webhook registered
    assert.equal(env.createdApiKeys.length, 2);
    assert.ok(env.createdApiKeys[1]?.scopes.includes('offers:read'));
    assert.deepEqual(env.revokedApiKeys, [env.createdApiKeys[0]?.id]);
    assert.equal(env.offerWebhooks.length, 1);
    assert.ok(
      spy.buildVars[1]?.some((v) => v.key === 'IKEDA_API_KEY' && v.isSecret),
      'Rotated API key must be synced to Cloudflare build variables',
    );
    assert.equal(spy.triggeredBuilds.length, 2);
  });

  it('rejects kropy-platform & reserved prefixes, applies CLOUDFLARE_DOMAIN_SUFFIX="-qa", suggests deterministic suffix, and aligns default_domain to worker_name/subdomain', async () => {
    for (const blocked of [
      'kropy-platform',
      'kropy-bff',
      'kropy-tenants',
      'ikeda',
      'platform-demo',
      'api-client',
      'bff-custom',
      'portal-cliente',
    ]) {
      assert.throws(
        () => validateWorkerName(blocked),
        (err: unknown) => err instanceof ProvisioningError && err.code === 'RESERVED_SUBDOMAIN',
        `Expected ${blocked} to be rejected`,
      );
    }

    // Deterministic suggestion for reserved slug in QA
    const suggested = suggestSafeSubdomain('kropy-platform', TENANT_A_ID, '-qa');
    assert.equal(suggested, 'kropy-platform-1111-qa');
    assert.equal(
      suggestSafeSubdomain('kropy-platform', TENANT_A_ID, '-qa'),
      suggested,
      'Suggestion must be deterministic across retries',
    );

    // Provision in QA environment with CLOUDFLARE_DOMAIN_SUFFIX="-qa" and custom worker_name/subdomain
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({
      tenant: makeTenant({ slug: 'mi-negocio' }),
      provisioner: spy.port,
      domainSuffix: '-qa',
    });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // Default uses <slug>-qa
    const res1 = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(res1.status, 201);
    const json1 = (await res1.json()) as { data: TenantDeployment };
    assert.equal(json1.data.worker_name, 'mi-negocio-qa');
    assert.equal(json1.data.default_domain, 'mi-negocio-qa.ikedadev.com');

    // Changing worker_name aligns default_domain instead of sticking to tenant.slug
    env.setStoredDeployment(null);
    const res2 = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        template_id: 'services-meadow',
        worker_name: 'mi-negocio-v2-qa',
      }),
    });
    assert.equal(res2.status, 201);
    const json2 = (await res2.json()) as { data: TenantDeployment };
    assert.equal(json2.data.worker_name, 'mi-negocio-v2-qa');
    assert.equal(json2.data.default_domain, 'mi-negocio-v2-qa.ikedadev.com');

    // Explicit subdomain overrides default_domain independently of worker_name
    env.setStoredDeployment(null);
    const res3 = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        template_id: 'services-meadow',
        worker_name: 'mi-negocio-worker-qa',
        subdomain: 'tienda-qa',
      }),
    });
    assert.equal(res3.status, 201);
    const json3 = (await res3.json()) as { data: TenantDeployment };
    assert.equal(json3.data.worker_name, 'mi-negocio-worker-qa');
    assert.equal(json3.data.default_domain, 'tienda-qa.ikedadev.com');
  });

  it('DELETE /deployment performs full idempotent cleanup, preserves manual webhooks, revokes key, soft-deletes record, and emits audit event', async () => {
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({ provisioner: spy.port });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // Provision first
    const provRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(provRes.status, 201);

    // Add manual client webhooks that MUST NOT be deleted
    env.identityWebhooks.push({
      id: 'manual-id-hook',
      tenant_id: TENANT_A_ID,
      name: 'Client Zapier Hook',
      target_url: 'https://hooks.zapier.com/manual/123',
      events: ['tenant.status.updated'],
      is_active: true,
      trigger_mode: 'MANUAL',
      cooldown_seconds: 90,
      pending_changes_count: 0,
      pending_since: null,
      last_triggered_at: null,
      last_status_code: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });
    env.contentWebhooks.push({
      id: 'manual-content-hook',
      tenant_id: TENANT_A_ID,
      name: 'Client Custom Webhook',
      target_url: 'https://cliente.ejemplo.cl/webhook',
      events: [],
      is_active: true,
      trigger_mode: 'MANUAL',
      cooldown_seconds: 60,
      pending_changes_count: 0,
      pending_since: null,
      last_triggered_at: null,
      last_status_code: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });

    assert.equal(env.identityWebhooks.length, 2);
    assert.equal(env.contentWebhooks.length, 2);

    // Delete deployment
    const delRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);

    // Cloudflare deprovision invoked with exact worker & domain
    assert.equal(spy.deprovisionedWorkers.length, 1);
    assert.equal(spy.deprovisionedWorkers[0]?.workerName, 'anami-studio');
    assert.equal(spy.deprovisionedWorkers[0]?.defaultDomain, 'anami-studio.ikedadev.com');

    // Orchestrator webhooks deleted, manual webhooks preserved!
    assert.deepEqual(
      env.identityWebhooks.map((h) => h.id),
      ['manual-id-hook'],
    );
    assert.deepEqual(
      env.contentWebhooks.map((h) => h.id),
      ['manual-content-hook'],
    );
    assert.equal(env.catalogWebhooks.length, 0);

    // Provisioned API key revoked, deployment soft-deleted, AUDIT event emitted
    assert.equal(env.revokedApiKeys.length, 1);
    assert.equal(env.getStoredDeployment(), null);
    assert.ok(env.auditEvents.some((e) => e.event_name === 'platform.tenant.deployment.deleted'));
  });

  it('DELETE /deployment rejects protected platform Workers with 403 PROTECTED_WORKER and CloudflareWorkersProvisioner tolerates 404s idempotently', async () => {
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({ provisioner: spy.port });
    env.setStoredDeployment({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      tenant_id: TENANT_A_ID,
      deployment_mode: 'DEDICATED_WORKER',
      template_id: 'services-meadow',
      site_tier: 'template',
      runtime_mode: 'static-only',
      worker_name: 'kropy-templates',
      site_theme: 'default',
      default_domain: 'kropy-templates.ikedadev.com',
      custom_domain: null,
      custom_domain_status: 'NONE',
      custom_hostname_id: null,
      custom_domain_verification: null,
      cloudflare_trigger_uuid: 'trig-protected',
      provisioned_api_key_id: null,
      provisioning_status: 'ACTIVE',
      last_provisioned_at: new Date().toISOString(),
      last_error: null,
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });

    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);
    const res = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment`, {
      method: 'DELETE',
    });
    assert.equal(res.status, 403);
    const json = (await res.json()) as { code: string };
    assert.equal(json.code, 'PROTECTED_WORKER');
    assert.equal(spy.deprovisionedWorkers.length, 0);
    assert.notEqual(env.getStoredDeployment(), null);

    // CloudflareWorkersProvisioner.deprovisionWorker guard & 404 idempotency
    const calls: Array<{ method: string; url: string }> = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url });
      if (method === 'GET' && url.endsWith('/workers/domains')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'dom-1', hostname: 'anami-studio.ikedadev.com', service: 'anami-studio' }],
          }),
          { status: 200 },
        );
      }
      // Return 404 for deletes/hooks to verify idempotency
      return new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: 'Not found' }] }), {
        status: 404,
      });
    }) as typeof fetch;

    const cf = new CloudflareWorkersProvisioner({
      apiToken: SECRET_CF_TOKEN,
      accountId: 'acc-1',
      zoneId: 'zone-1',
      repoConnectionUuid: 'repo-1',
      buildTokenUuid: 'bt-1',
    });

    // Protected worker rejected directly in CloudflareWorkersProvisioner too
    await assert.rejects(
      () =>
        cf.deprovisionWorker({
          workerName: 'anami-web',
          expectedWorkerName: 'anami-web',
        }),
      (err: unknown) =>
        err instanceof ProvisioningError && err.status === 403 && err.code === 'PROTECTED_WORKER',
    );

    // Normal worker succeeds cleanly even when Cloudflare returns 404 on already-removed resources
    await cf.deprovisionWorker({
      workerName: 'anami-studio',
      expectedWorkerName: 'anami-studio',
      defaultDomain: 'anami-studio.ikedadev.com',
      triggerUuid: 'trig-1',
    });
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/workers/domains/dom-1')));
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/builds/triggers/trig-1')));
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/workers/scripts/anami-studio')));
  });

  it('uses cf@1.4.0 prebuilt deploy + CLOUDFLARE_WORKER_NAME for hybrid-worker (provision & sync) and wrangler deploy for static-only', async () => {
    // 1. hybrid-worker (e.g. apps/anami-masoterapia) -> cf deploy + CLOUDFLARE_WORKER_NAME in provision & sync
    const hybridSpy = createProvisionerSpy();
    const hybridEnv = createFakeOrchestratorEnv({
      tenant: makeTenant({ slug: 'kropy-platform-admin' }),
      provisioner: hybridSpy.port,
      domainSuffix: '-qa',
    });
    const hybridApp = mountAppWithRole(hybridEnv.orchestrator, ['platform:admin']);

    const provHybridRes = await hybridApp.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/provision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: 'anami-masoterapia' }),
      },
    );
    assert.equal(provHybridRes.status, 201);

    assert.equal(hybridSpy.triggers.length, 1);
    assert.equal(hybridSpy.triggers[0]?.buildCommand, 'pnpm --dir apps/anami-masoterapia build');
    assert.equal(
      hybridSpy.triggers[0]?.deployCommand,
      'pnpm --dir apps/anami-masoterapia exec cf deploy --prebuilt --no-provision --force',
    );
    assert.deepEqual(
      hybridSpy.buildVars[0]?.find((v) => v.key === 'CLOUDFLARE_WORKER_NAME'),
      {
        key: 'CLOUDFLARE_WORKER_NAME',
        value: 'kropy-platform-admin-qa',
        isSecret: false,
      },
    );

    // Calling sync updates build_command, deploy_command, and CLOUDFLARE_WORKER_NAME on existing trigger
    const syncHybridRes = await hybridApp.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/sync`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(syncHybridRes.status, 200);
    assert.equal(hybridSpy.triggers.length, 2);
    assert.equal(hybridSpy.triggers[1]?.existingTriggerUuid, 'trig-uuid-1');
    assert.equal(hybridSpy.triggers[1]?.buildCommand, 'pnpm --dir apps/anami-masoterapia build');
    assert.equal(
      hybridSpy.triggers[1]?.deployCommand,
      'pnpm --dir apps/anami-masoterapia exec cf deploy --prebuilt --no-provision --force',
    );
    assert.deepEqual(
      hybridSpy.buildVars[1]?.find((v) => v.key === 'CLOUDFLARE_WORKER_NAME'),
      {
        key: 'CLOUDFLARE_WORKER_NAME',
        value: 'kropy-platform-admin-qa',
        isSecret: false,
      },
    );

    // 2. static-only (e.g. sites/services-meadow with bookings: false) -> wrangler deploy without CLOUDFLARE_WORKER_NAME
    const staticSpy = createProvisionerSpy();
    const staticEnv = createFakeOrchestratorEnv({
      tenant: makeTenant({
        slug: 'studio-base',
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            bookings: false,
          },
        },
      }),
      provisioner: staticSpy.port,
    });
    const staticApp = mountAppWithRole(staticEnv.orchestrator, ['platform:admin']);

    const provStaticRes = await staticApp.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/provision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: 'services-meadow' }),
      },
    );
    assert.equal(provStaticRes.status, 201);
    assert.equal(staticSpy.triggers.length, 1);
    assert.equal(staticSpy.triggers[0]?.buildCommand, 'pnpm --dir sites/services-meadow build');
    assert.equal(
      staticSpy.triggers[0]?.deployCommand,
      'npx wrangler deploy --config sites/services-meadow/wrangler.jsonc --name studio-base',
    );
    assert.equal(
      staticSpy.buildVars[0]?.some((v) => v.key === 'CLOUDFLARE_WORKER_NAME'),
      false,
    );
  });

  it('always grants content:sections:read when site_sections is enabled (even with aliased/omitted manifest modules) and rotates stale keys on sync', async () => {
    const aliasedEnterpriseManifest: SiteManifestItem = {
      ...HYBRID_SITE_MANIFEST,
      id: 'anami-masoterapia',
      // Manifest omits explicit "site_sections" and uses aliases like "sections" / "catalog" / "bookings"
      supported_modules: ['catalog', 'bookings', 'customer-auth'],
    };
    const spy = createProvisionerSpy();
    const env = createFakeOrchestratorEnv({
      tenant: makeTenant({
        config: {
          features: {
            site_sections: true,
            blog: true,
            catalog: true,
            bookings: true,
            events: true,
            media: true,
            customer_auth: true,
            offers: false,
          },
        },
      }),
      provisioner: spy.port,
      sites: [aliasedEnterpriseManifest],
    });
    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // 1. Provision must include content:sections:read, catalog:read, bookings:read, events:read, media:read, customer_auth:read (and NOT offers:read)
    const provRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'anami-masoterapia' }),
    });
    assert.equal(provRes.status, 201);
    assert.equal(env.createdApiKeys.length, 1);
    const mintedScopes = env.createdApiKeys[0]?.scopes ?? [];
    assert.ok(mintedScopes.includes('content:sections:read'));
    assert.ok(mintedScopes.includes('catalog:read'));
    assert.ok(mintedScopes.includes('bookings:read'));
    assert.ok(mintedScopes.includes('events:read'));
    assert.ok(mintedScopes.includes('media:read'));
    assert.ok(mintedScopes.includes('customer_auth:read'));
    assert.equal(mintedScopes.includes('offers:read'), false);

    // 2. Simulate an older QA API key missing content:sections:read (without changing tenant feature toggles)
    env.createdApiKeys[0]!.scopes = ['catalog:read', 'media:read'];

    const syncRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(syncRes.status, 200);

    // Sync must detect scope drift, mint a new key with content:sections:read, revoke old key, and push IKEDA_API_KEY to Cloudflare
    assert.equal(env.createdApiKeys.length, 2);
    assert.ok(env.createdApiKeys[1]?.scopes.includes('content:sections:read'));
    assert.deepEqual(env.revokedApiKeys, [env.createdApiKeys[0]?.id]);
    assert.ok(
      spy.buildVars[1]?.some((v) => v.key === 'IKEDA_API_KEY' && v.isSecret),
      'Rotated IKEDA_API_KEY must be synced to Cloudflare build variables',
    );
    assert.ok(
      Boolean(spy.runtimeSecretsCalls[1]?.secrets.IKEDA_API_KEY),
      'Rotated IKEDA_API_KEY must be synced to Cloudflare runtime secrets for hybrid-worker',
    );
  });

  it('prevents double deploys: provision imports blueprint before registering content webhook with skip_webhooks=true, and sync skips triggerBuild only when queued (not running)', async () => {
    const callOrder: string[] = [];
    const importedPayloads: Array<{ skip_webhooks?: boolean }> = [];
    let queuedState: { queued: boolean; buildUuid?: string } = { queued: false };

    const spy = createProvisionerSpy();
    spy.port.hasActiveBuild = async () => queuedState;

    const env = createFakeOrchestratorEnv({ provisioner: spy.port });
    // Instrument ordering between importSections and createWebhook on the fake orchestrator deps
    const originalCreateWebhook = env.deps.content.createWebhook;
    env.deps.content.createWebhook = async (payload, ctx) => {
      callOrder.push('content.createWebhook');
      return originalCreateWebhook(payload, ctx);
    };
    const originalImportSections = env.deps.content.importSections;
    env.deps.content.importSections = async (payload, ctx) => {
      callOrder.push('content.importSections');
      importedPayloads.push({ skip_webhooks: payload.skip_webhooks });
      return originalImportSections(payload, ctx);
    };

    const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

    // 1. Provision: importSections must run BEFORE createWebhook, with skip_webhooks=true, and trigger exactly 1 build
    const provRes = await app.request(`/api/platform/tenants/${TENANT_A_ID}/deployment/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: 'services-meadow' }),
    });
    assert.equal(provRes.status, 201);
    assert.deepEqual(callOrder, ['content.importSections', 'content.createWebhook']);
    assert.equal(importedPayloads[0]?.skip_webhooks, true);
    assert.equal(spy.triggeredBuilds.length, 1);

    // 2. Sync with reimport_blueprint=true when NO build is queued (or a build is already running -> queued: false):
    // must pass skip_webhooks=true and trigger exactly 1 new build
    queuedState = { queued: false };
    const syncRunningRes = await app.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/sync`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reimport_blueprint: true }),
      },
    );
    assert.equal(syncRunningRes.status, 200);
    assert.equal(importedPayloads[1]?.skip_webhooks, true);
    assert.equal(spy.triggeredBuilds.length, 2);

    // 3. Sync when a build is already in `queued` state: must NOT enqueue a duplicate build
    queuedState = { queued: true, buildUuid: 'already-queued-uuid' };
    const syncQueuedRes = await app.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/sync`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(syncQueuedRes.status, 200);
    assert.equal(spy.triggeredBuilds.length, 2);
    const syncQueuedBody = (await syncQueuedRes.json()) as {
      data: { metadata?: { last_build_uuid?: string } };
    };
    assert.equal(syncQueuedBody.data.metadata?.last_build_uuid, 'already-queued-uuid');
  });

  it('CloudflareWorkersProvisioner.hasActiveBuild returns queued=true only for queued builds and false for running builds', async () => {
    const provisioner = new CloudflareWorkersProvisioner({
      apiToken: SECRET_CF_TOKEN,
      accountId: 'acc-123',
      zoneId: 'zone-123',
      repoConnectionUuid: 'repo-123',
      buildTokenUuid: 'tok-123',
    });

    // Running build -> queued: false (so sync will still enqueue a fresh build)
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: [{ build_uuid: 'b-running', status: 'running' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const runningCheck = await provisioner.hasActiveBuild('tag-1');
    assert.deepEqual(runningCheck, { queued: false });

    // Queued build -> queued: true with buildUuid
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: [{ build_uuid: 'b-queued', status: 'queued' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const queuedCheck = await provisioner.hasActiveBuild('tag-1');
    assert.deepEqual(queuedCheck, { queued: true, buildUuid: 'b-queued' });
  });

  it('normalizes aliased manifest modules to canonical deduplicated keys at the catalog boundary (GET /api/platform/site-catalog)', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kropy-catalog-canonical-'));
    try {
      await writeFile(
        path.join(tmpDir, 'catalog.manifest.json'),
        JSON.stringify({
          schema_version: 1,
          exported_at: '2026-04-20T00:00:00Z',
          sites: [
            {
              id: 'anami-web',
              name: 'Anami Web',
              tier: 'enterprise',
              rel_dir: 'sites/anami-web',
              runtime: { mode: 'static-only', hybrid_features: ['booking', 'customer-auth'] },
              modules: {
                supported: ['catalog', 'offers', 'articles', 'customer-auth', 'sections', 'booking', 'site-sections'],
              },
              themes: ['default'],
            },
            {
              id: 'portfolio-darkroom',
              name: 'Kropy Tpl Portfolio Darkroom',
              tier: 'template',
              rel_dir: 'sites/portfolio-darkroom',
              runtime: { mode: 'static-only' },
              supported_modules: ['catalog', 'blog', 'galleries', 'sections'],
              themes: ['darkroom'],
            },
          ],
        }),
      );

      const client = new FileOrGitHubCatalogClient({ source: tmpDir });
      const env = createFakeOrchestratorEnv({ catalog: client });
      const app = mountAppWithRole(env.orchestrator, ['platform:admin']);

      const res = await app.request('/api/platform/site-catalog');
      assert.equal(res.status, 200);
      const body = (await res.json()) as { data: SiteCatalogManifest };
      assert.equal(body.data.sites.length, 2);

      const anami = body.data.sites[0]!;
      assert.deepEqual(anami.supported_modules, [
        'catalog',
        'offers',
        'blog',
        'customer_auth',
        'site_sections',
        'bookings',
      ]);
      assert.deepEqual(anami.runtime.hybrid_features, ['bookings', 'customer_auth']);

      const darkroom = body.data.sites[1]!;
      assert.deepEqual(darkroom.supported_modules, ['catalog', 'blog', 'gallery', 'site_sections']);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolves template module aliases and enforces strict per-module scopes (bookings without events, site_sections without blog)', async () => {
    const allEnabledFeatures = {
      crm: true,
      catalog: true,
      events: true,
      bookings: true,
      blog: true,
      site_sections: true,
      gallery: true,
      media: true,
      telemetry: true,
      billing: true,
      notifications: true,
      offers: true,
      inventory: true,
      customer_auth: true,
    };
    const allEnabledTenant = makeTenant({
      config: {
        features: allEnabledFeatures,
      },
    });

    const aliasedManifest: SiteManifestItem = {
      ...HYBRID_SITE_MANIFEST,
      id: 'anami-web',
      supported_modules: ['catalog', 'offers', 'blog', 'customer_auth', 'sections', 'booking'],
    };

    const breakdown = resolveTemplateModuleBreakdown(aliasedManifest, allEnabledTenant);
    assert.deepEqual(breakdown.activeModules, [
      'catalog',
      'offers',
      'blog',
      'customer_auth',
      'site_sections',
      'bookings',
    ]);
    assert.deepEqual(breakdown.skippedModules, []);
    assert.deepEqual(breakdown.warnings, []);

    const fullScopes = deriveReadOnlySiteScopes(allEnabledTenant, aliasedManifest);
    assert.ok(fullScopes.includes('content:sections:read'));
    assert.ok(fullScopes.includes('bookings:read'));
    assert.ok(fullScopes.includes('events:read'));
    assert.ok(fullScopes.includes('customer_auth:read'));
    assert.ok(fullScopes.includes('offers:read'));

    // 1. When bookings is false (even if events is true), "bookings" must be skipped
    const noBookingsTenant = makeTenant({
      config: {
        features: {
          ...allEnabledFeatures,
          bookings: false,
          events: true,
        },
      },
    });
    const noBookingsBreakdown = resolveTemplateModuleBreakdown(aliasedManifest, noBookingsTenant);
    assert.deepEqual(noBookingsBreakdown.skippedModules, ['bookings']);
    assert.equal(noBookingsBreakdown.activeModules.includes('bookings'), false);

    // 2. Provisioning with bookings: true, events: false -> requests bookings:read and NEVER events:read
    const bookingsNoEventsSpy = createProvisionerSpy();
    const bookingsNoEventsEnv = createFakeOrchestratorEnv({
      tenant: makeTenant({
        config: {
          features: {
            ...allEnabledFeatures,
            bookings: true,
            events: false,
          },
        },
      }),
      provisioner: bookingsNoEventsSpy.port,
      sites: [aliasedManifest],
    });
    const bookingsNoEventsApp = mountAppWithRole(bookingsNoEventsEnv.orchestrator, ['platform:admin']);
    const provBookingsRes = await bookingsNoEventsApp.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/provision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: 'anami-web' }),
      },
    );
    assert.equal(provBookingsRes.status, 201);
    const bookingsScopes = bookingsNoEventsEnv.createdApiKeys[0]?.scopes ?? [];
    assert.ok(bookingsScopes.includes('bookings:read'));
    assert.equal(bookingsScopes.includes('events:read'), false);

    // 3. Provisioning with legacy "content" alias when site_sections: true, blog: false
    //    -> requests content:sections:read and NEVER content:blog:read or content:read
    const legacyContentManifest: SiteManifestItem = {
      ...STATIC_SITE_MANIFEST,
      id: 'legacy-content-site',
      supported_modules: ['content', 'catalog'],
    };
    const sectionsOnlySpy = createProvisionerSpy();
    const sectionsOnlyEnv = createFakeOrchestratorEnv({
      tenant: makeTenant({
        config: {
          features: {
            ...allEnabledFeatures,
            site_sections: true,
            blog: false,
            bookings: false,
          },
        },
      }),
      provisioner: sectionsOnlySpy.port,
      sites: [legacyContentManifest],
    });
    const sectionsOnlyApp = mountAppWithRole(sectionsOnlyEnv.orchestrator, ['platform:admin']);
    const provContentRes = await sectionsOnlyApp.request(
      `/api/platform/tenants/${TENANT_A_ID}/deployment/provision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: 'legacy-content-site' }),
      },
    );
    assert.equal(provContentRes.status, 201);
    const contentScopes = sectionsOnlyEnv.createdApiKeys[0]?.scopes ?? [];
    assert.ok(contentScopes.includes('content:sections:read'));
    assert.equal(contentScopes.includes('content:blog:read'), false);
    assert.equal(contentScopes.includes('content:read'), false);
  });
});
