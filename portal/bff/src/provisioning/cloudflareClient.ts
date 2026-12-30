import {
  isProtectedWorkerName,
  ProvisioningError,
  sanitizeSecrets,
  type RuntimeMode,
} from './types.js';

const DEFAULT_CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const DEFAULT_CF_TIMEOUT_MS = 15_000;
const MAX_DEPLOY_HOOK_NAME_LENGTH = 58;

export interface BuildEnvVarEntry {
  key: string;
  value: string;
  isSecret: boolean;
}

export interface UpsertBuildTriggerParams {
  scriptTag: string;
  workerName: string;
  existingTriggerUuid?: string | null;
  triggerName: string;
  branch: string;
  rootDirectory: string;
  buildCommand: string;
  deployCommand: string;
  packagePath: string;
}

export interface SyncRuntimeSecretsOptions {
  cleanupOnStatic?: boolean;
  secretNamesToClean?: string[];
}

export interface DeprovisionWorkerParams {
  workerName: string;
  expectedWorkerName: string;
  defaultDomain?: string | null;
  triggerUuid?: string | null;
}

/**
 * Clean port encapsulating Cloudflare Workers Builds, Secrets, Deploy Hooks, and Domains.
 * Designed for deterministic mocks in tests and future Cloudflare for SaaS / SHARED_EDGE_ENGINE extensions.
 */
export interface SiteProvisionerPort {
  ensureWorker(workerName: string): Promise<{ scriptTag: string }>;
  upsertBuildTrigger(params: UpsertBuildTriggerParams): Promise<{ triggerUuid: string }>;
  syncBuildVariables(triggerUuid: string, variables: BuildEnvVarEntry[]): Promise<void>;
  syncRuntimeSecrets(
    workerName: string,
    runtimeMode: RuntimeMode,
    secrets: Record<string, string>,
    options?: SyncRuntimeSecretsOptions,
  ): Promise<void>;
  attachCustomDomain(
    workerName: string,
    hostname: string,
  ): Promise<{ domainId: string; hostname: string }>;
  ensureDeployHook(
    workerName: string,
    branch: string,
    hookName: string,
  ): Promise<{ hookUuid: string; hookUrl: string }>;
  /**
   * Checks whether the Worker already has a build in `queued` state (not yet started,
   * so it will pick up newly updated env vars / secrets). Returns `queued: false` if
   * the active build is already `running` so callers enqueue a fresh build.
   */
  hasActiveBuild?(scriptTag: string): Promise<{ queued: boolean; buildUuid?: string }>;
  triggerBuild(triggerUuid: string, branch?: string): Promise<{ buildUuid: string }>;
  deprovisionWorker(params: DeprovisionWorkerParams): Promise<void>;
}

/**
 * Builds Cloudflare Workers Builds watch paths for a monorepo package.
 * Strictly NEVER includes `pnpm-lock.yaml` in `pathIncludes` and explicitly excludes it in `pathExcludes`.
 */
export function buildSafeWatchPaths(packagePath: string): {
  pathIncludes: string[];
  pathExcludes: string[];
} {
  const cleanPkg = packagePath.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanPkg || cleanPkg.includes('..') || cleanPkg.includes('pnpm-lock.yaml')) {
    throw new ProvisioningError(
      422,
      'INVALID_PACKAGE_PATH',
      'package_path inválido para configurar Watch Paths.',
    );
  }
  const pathIncludes = [`${cleanPkg}/**`, 'packages/**', 'pnpm-workspace.yaml'].filter(
    (entry) => !entry.includes('pnpm-lock.yaml'),
  );
  return {
    pathIncludes,
    pathExcludes: ['pnpm-lock.yaml'],
  };
}

export interface CloudflareProvisionerConfig {
  apiToken: string;
  accountId: string;
  zoneId: string;
  repoConnectionUuid: string;
  buildTokenUuid: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

interface CfEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

export class CloudflareWorkersProvisioner implements SiteProvisionerPort {
  private readonly apiToken: string;
  private readonly accountId: string;
  private readonly zoneId: string;
  private readonly repoConnectionUuid: string;
  private readonly buildTokenUuid: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;

  constructor(cfg: CloudflareProvisionerConfig) {
    this.apiToken = cfg.apiToken;
    this.accountId = cfg.accountId;
    this.zoneId = cfg.zoneId;
    this.repoConnectionUuid = cfg.repoConnectionUuid;
    this.buildTokenUuid = cfg.buildTokenUuid;
    this.apiBaseUrl = (cfg.apiBaseUrl ?? DEFAULT_CF_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? DEFAULT_CF_TIMEOUT_MS;
  }

  private async cfRequest<T>(
    step: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    opts?: {
      body?: unknown;
      rawBody?: BodyInit;
      contentType?: string | null;
      secretsToRedact?: string[];
      allowNotFound?: boolean;
    },
  ): Promise<{ status: number; data: CfEnvelope<T> | null }> {
    const url = `${this.apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      Accept: 'application/json',
    };
    if (opts?.contentType !== null) {
      if (opts?.contentType) {
        headers['Content-Type'] = opts.contentType;
      } else if (opts?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const redactList = [this.apiToken, ...(opts?.secretsToRedact ?? [])];
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body:
          opts?.rawBody !== undefined
            ? opts.rawBody
            : opts?.body !== undefined
              ? JSON.stringify(opts.body)
              : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const safeReason = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        redactList,
      );
      throw new ProvisioningError(
        503,
        'CLOUDFLARE_UNREACHABLE',
        `[${step}] Error de red comunicando con Cloudflare API (${method} ${path}): ${safeReason}`,
        { step, endpoint: `${method} ${path}` },
      );
    }

    const text = await res.text().catch(() => '');
    let parsed: CfEnvelope<T> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as CfEnvelope<T>;
      } catch {
        parsed = null;
      }
    }

    if (res.status === 404 && opts?.allowNotFound) {
      return { status: 404, data: parsed };
    }

    if (!res.ok || (parsed && parsed.success === false)) {
      const cfErrors = Array.isArray(parsed?.errors)
        ? parsed.errors.map((e) => ({
            code: e.code,
            message: sanitizeSecrets(e.message ?? '', redactList),
          }))
        : [];
      const firstErr = cfErrors[0];
      const formattedErrors =
        cfErrors.length > 0
          ? cfErrors
              .map((e) => (e.code !== undefined ? `[${e.code}] ${e.message}` : e.message))
              .join('; ')
          : sanitizeSecrets(
              text ? text.slice(0, 300) : `Cloudflare API respondió HTTP ${res.status}`,
              redactList,
            );

      const details = {
        step,
        endpoint: `${method} ${path}`,
        cloudflare_status: res.status,
        cloudflare_errors: cfErrors,
      };

      console.error('[CloudflareProvisioner] API error', details);

      if (res.status === 409 || firstErr?.code === 100116) {
        throw new ProvisioningError(
          409,
          'CLOUDFLARE_CONFLICT',
          `[${step}] Conflicto en Cloudflare: ${formattedErrors}`,
          details,
        );
      }

      // Map Cloudflare 4xx to 422 (never 502) so Cloudflare Proxy never strips CORS or body
      if (res.status >= 400 && res.status < 500) {
        throw new ProvisioningError(
          422,
          'CLOUDFLARE_BAD_REQUEST',
          `[${step}] Cloudflare rechazó la solicitud (HTTP ${res.status}): ${formattedErrors}`,
          details,
        );
      }

      // Map Cloudflare 5xx to 503 (never 502) so Cloudflare Proxy passes JSON + CORS cleanly
      throw new ProvisioningError(
        503,
        'CLOUDFLARE_API_ERROR',
        `[${step}] Error de Cloudflare API (HTTP ${res.status}): ${formattedErrors}`,
        details,
      );
    }

    return { status: res.status, data: parsed };
  }

  public async ensureWorker(workerName: string): Promise<{ scriptTag: string }> {
    // List scripts to locate an existing Worker and obtain its immutable 32-hex `tag`
    // (`GET /workers/scripts/{name}` returns raw JS source rather than JSON metadata).
    const listRes = await this.cfRequest<Array<{ id?: string; tag?: string }>>(
      'ensureWorker.list',
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts`,
    );

    const scripts = Array.isArray(listRes.data?.result) ? listRes.data.result : [];
    const existing = scripts.find((s) => s.id === workerName);
    if (existing?.tag) {
      return { scriptTag: existing.tag };
    }

    // Create minimal placeholder ES module Worker so we obtain its immutable `tag` (`external_script_id`)
    // before attaching the Git Build Trigger and Custom Domain.
    const form = new FormData();
    const stubModule = new Blob(
      [
        'export default { fetch() { return new Response("Site provisioning in progress", { status: 503 }); } };',
      ],
      { type: 'application/javascript+module' },
    );
    form.append('worker.js', stubModule, 'worker.js');
    form.append(
      'metadata',
      new Blob(
        [
          JSON.stringify({
            main_module: 'worker.js',
            compatibility_date: '2025-01-01',
          }),
        ],
        { type: 'application/json' },
      ),
    );

    const created = await this.cfRequest<{ id?: string; tag?: string }>(
      'ensureWorker.create',
      'PUT',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(workerName)}`,
      {
        rawBody: form,
        contentType: null, // Let fetch set multipart boundary
      },
    );

    const scriptTag = created.data?.result?.tag;
    if (!scriptTag) {
      throw new ProvisioningError(
        503,
        'CLOUDFLARE_API_ERROR',
        '[ensureWorker.create] Cloudflare no devolvió el script tag (external_script_id) del Worker.',
        { step: 'ensureWorker.create' },
      );
    }
    return { scriptTag };
  }

  public async upsertBuildTrigger(
    params: UpsertBuildTriggerParams,
  ): Promise<{ triggerUuid: string }> {
    const { pathIncludes, pathExcludes } = buildSafeWatchPaths(params.packagePath);
    const mutablePayload = {
      trigger_name: params.triggerName,
      build_token_uuid: this.buildTokenUuid,
      build_command: params.buildCommand,
      deploy_command: params.deployCommand,
      root_directory: params.rootDirectory,
      branch_includes: [params.branch],
      branch_excludes: [] as string[],
      path_includes: pathIncludes,
      path_excludes: pathExcludes,
      build_caching_enabled: true,
    };

    let triggerUuid = params.existingTriggerUuid ?? null;

    if (!triggerUuid) {
      const listRes = await this.cfRequest<
        Array<{ trigger_uuid?: string; trigger_name?: string }>
      >(
        'upsertBuildTrigger.list',
        'GET',
        `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(params.scriptTag)}/triggers`,
        { allowNotFound: true },
      );
      const triggers = Array.isArray(listRes.data?.result) ? listRes.data.result : [];
      const matched =
        triggers.find((t) => t.trigger_name === params.triggerName) ?? triggers[0];
      if (matched?.trigger_uuid) {
        triggerUuid = matched.trigger_uuid;
      }
    }

    if (triggerUuid) {
      // PATCH /builds/triggers/{uuid} accepts ONLY mutable fields (omits external_script_id & repo_connection_uuid)
      const updated = await this.cfRequest<{ trigger_uuid?: string }>(
        'upsertBuildTrigger.update',
        'PATCH',
        `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers/${encodeURIComponent(triggerUuid)}`,
        { body: mutablePayload },
      );
      return {
        triggerUuid: updated.data?.result?.trigger_uuid ?? triggerUuid,
      };
    }

    const createPayload = {
      ...mutablePayload,
      external_script_id: params.scriptTag,
      repo_connection_uuid: this.repoConnectionUuid,
    };

    const created = await this.cfRequest<{ trigger_uuid?: string }>(
      'upsertBuildTrigger.create',
      'POST',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers`,
      { body: createPayload },
    );

    const newUuid = created.data?.result?.trigger_uuid;
    if (!newUuid) {
      throw new ProvisioningError(
        503,
        'CLOUDFLARE_API_ERROR',
        '[upsertBuildTrigger.create] Cloudflare no devolvió trigger_uuid al crear el Build Trigger.',
        { step: 'upsertBuildTrigger.create' },
      );
    }
    return { triggerUuid: newUuid };
  }

  public async syncBuildVariables(
    triggerUuid: string,
    variables: BuildEnvVarEntry[],
  ): Promise<void> {
    if (variables.length === 0) return;

    const body: Record<string, { value: string; is_secret: boolean }> = {};
    const secretsToRedact: string[] = [];
    for (const entry of variables) {
      body[entry.key] = {
        value: entry.value,
        is_secret: entry.isSecret,
      };
      if (entry.isSecret) {
        secretsToRedact.push(entry.value);
      }
    }

    await this.cfRequest<Record<string, unknown>>(
      'syncBuildVariables',
      'PATCH',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers/${encodeURIComponent(triggerUuid)}/environment_variables`,
      { body, secretsToRedact },
    );
  }

  public async syncRuntimeSecrets(
    workerName: string,
    runtimeMode: RuntimeMode,
    secrets: Record<string, string>,
    options?: SyncRuntimeSecretsOptions,
  ): Promise<void> {
    if (runtimeMode !== 'hybrid-worker') {
      // Strictly NEVER inject runtime secrets on `static-only` sites.
      // When transitioning from `hybrid-worker` to `static-only` during sync, clean them up.
      if (options?.cleanupOnStatic) {
        const names = options.secretNamesToClean ?? Object.keys(secrets);
        for (const name of names) {
          await this.cfRequest<unknown>(
            'syncRuntimeSecrets.delete',
            'DELETE',
            `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(workerName)}/secrets/${encodeURIComponent(name)}`,
            { allowNotFound: true },
          );
        }
      }
      return;
    }

    const secretValues = Object.values(secrets);
    for (const [name, text] of Object.entries(secrets)) {
      if (!text) continue;
      await this.cfRequest<unknown>(
        'syncRuntimeSecrets.put',
        'PUT',
        `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(workerName)}/secrets`,
        {
          body: { name, text, type: 'secret_text' },
          secretsToRedact: secretValues,
        },
      );
    }
  }

  public async attachCustomDomain(
    workerName: string,
    hostname: string,
  ): Promise<{ domainId: string; hostname: string }> {
    // Strictly omit `override_existing_origin: true` so Cloudflare enforces anti-hijack (409 / 100116)
    const res = await this.cfRequest<{ id?: string; hostname?: string }>(
      'attachCustomDomain',
      'PUT',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/domains`,
      {
        body: {
          hostname,
          service: workerName,
          zone_id: this.zoneId,
        },
      },
    );

    return {
      domainId: res.data?.result?.id ?? hostname,
      hostname: res.data?.result?.hostname ?? hostname,
    };
  }

  public async ensureDeployHook(
    workerName: string,
    branch: string,
    hookName: string,
  ): Promise<{ hookUuid: string; hookUrl: string }> {
    const safeHookName = hookName.trim().slice(0, MAX_DEPLOY_HOOK_NAME_LENGTH) || 'ikeda-rebuild';

    const listRes = await this.cfRequest<
      Array<{
        deploy_hook_uuid?: string;
        id?: string;
        deploy_hook_name?: string;
        name?: string;
        branch?: string;
        url?: string;
      }>
    >(
      'ensureDeployHook.list',
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(workerName)}/deploy_hooks`,
      { allowNotFound: true },
    );

    const existingHooks = Array.isArray(listRes.data?.result) ? listRes.data.result : [];
    const matched = existingHooks.find(
      (h) =>
        h.deploy_hook_name === safeHookName ||
        h.name === safeHookName ||
        (h.branch === branch && Boolean(h.deploy_hook_uuid ?? h.id)),
    );

    if (matched) {
      const hookUuid = matched.deploy_hook_uuid ?? matched.id ?? '';
      if (hookUuid) {
        return {
          hookUuid,
          hookUrl:
            matched.url ??
            `${this.apiBaseUrl}/workers/builds/deploy_hooks/${encodeURIComponent(hookUuid)}`,
        };
      }
    }

    // Cloudflare OpenAPI requires `deploy_hook_name` (1..58 chars) and `branch`
    const created = await this.cfRequest<{
      deploy_hook_uuid?: string;
      id?: string;
      url?: string;
    }>(
      'ensureDeployHook.create',
      'POST',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(workerName)}/deploy_hooks`,
      {
        body: {
          deploy_hook_name: safeHookName,
          branch,
        },
      },
    );

    const hookUuid = created.data?.result?.deploy_hook_uuid ?? created.data?.result?.id;
    if (!hookUuid) {
      throw new ProvisioningError(
        503,
        'CLOUDFLARE_API_ERROR',
        '[ensureDeployHook.create] Cloudflare no devolvió deploy_hook_uuid al crear el Deploy Hook.',
        { step: 'ensureDeployHook.create' },
      );
    }

    return {
      hookUuid,
      hookUrl:
        created.data?.result?.url ??
        `${this.apiBaseUrl}/workers/builds/deploy_hooks/${encodeURIComponent(hookUuid)}`,
    };
  }

  public async hasActiveBuild(
    scriptTag: string,
  ): Promise<{ queued: boolean; buildUuid?: string }> {
    const res = await this.cfRequest<Array<{ build_uuid?: string; status?: string }>>(
      'hasActiveBuild',
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(scriptTag)}/builds?per_page=3`,
      { allowNotFound: true },
    );

    const builds = Array.isArray(res.data?.result) ? res.data.result : [];
    const queuedBuild = builds.find(
      (b) => typeof b.status === 'string' && b.status.toLowerCase() === 'queued',
    );
    if (queuedBuild?.build_uuid) {
      return { queued: true, buildUuid: queuedBuild.build_uuid };
    }
    return { queued: false };
  }

  public async triggerBuild(
    triggerUuid: string,
    branch = 'main',
  ): Promise<{ buildUuid: string }> {
    const res = await this.cfRequest<{ build_uuid?: string; id?: string }>(
      'triggerBuild',
      'POST',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers/${encodeURIComponent(triggerUuid)}/builds`,
      {
        body: { branch },
      },
    );

    return {
      buildUuid: res.data?.result?.build_uuid ?? res.data?.result?.id ?? 'triggered',
    };
  }

  public async deprovisionWorker(params: DeprovisionWorkerParams): Promise<void> {
    const normalizedWorker = params.workerName.trim().toLowerCase();
    const normalizedExpected = params.expectedWorkerName.trim().toLowerCase();

    // 1. Strict anti-deletion guard against protected platform Workers or mismatched records
    if (
      !normalizedWorker ||
      normalizedWorker !== normalizedExpected ||
      isProtectedWorkerName(normalizedWorker)
    ) {
      throw new ProvisioningError(
        403,
        'PROTECTED_WORKER',
        `Operación rechazada: el Worker "${normalizedWorker || params.workerName}" está protegido o no coincide con el registro del negocio.`,
        { step: 'deprovisionWorker.guard', worker_name: normalizedWorker },
      );
    }

    // 2. Detach Custom Domain matching hostname + service === workerName (tolerate 404)
    if (params.defaultDomain) {
      const normalizedHostname = params.defaultDomain.trim().toLowerCase();
      const domainsRes = await this.cfRequest<
        Array<{ id?: string; hostname?: string; service?: string }>
      >(
        'deprovisionWorker.listDomains',
        'GET',
        `/accounts/${encodeURIComponent(this.accountId)}/workers/domains`,
        { allowNotFound: true },
      );
      const domains = Array.isArray(domainsRes.data?.result) ? domainsRes.data.result : [];
      const matchingDomains = domains.filter(
        (d) =>
          d.id &&
          d.hostname?.toLowerCase() === normalizedHostname &&
          d.service?.toLowerCase() === normalizedWorker,
      );
      for (const dom of matchingDomains) {
        await this.cfRequest<unknown>(
          'deprovisionWorker.deleteDomain',
          'DELETE',
          `/accounts/${encodeURIComponent(this.accountId)}/workers/domains/${encodeURIComponent(dom.id as string)}`,
          { allowNotFound: true },
        );
      }
    }

    // 3. Delete Build Trigger & Deploy Hooks associated with the Worker (tolerate 404)
    if (params.triggerUuid) {
      await this.cfRequest<unknown>(
        'deprovisionWorker.deleteBuildTrigger',
        'DELETE',
        `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers/${encodeURIComponent(params.triggerUuid)}`,
        { allowNotFound: true },
      );
    }

    const hooksRes = await this.cfRequest<
      Array<{ deploy_hook_uuid?: string; id?: string }>
    >(
      'deprovisionWorker.listDeployHooks',
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(normalizedWorker)}/deploy_hooks`,
      { allowNotFound: true },
    );
    const hooks = Array.isArray(hooksRes.data?.result) ? hooksRes.data.result : [];
    for (const hook of hooks) {
      const hookUuid = hook.deploy_hook_uuid ?? hook.id;
      if (hookUuid) {
        await this.cfRequest<unknown>(
          'deprovisionWorker.deleteDeployHook',
          'DELETE',
          `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(normalizedWorker)}/deploy_hooks/${encodeURIComponent(hookUuid)}`,
          { allowNotFound: true },
        );
      }
    }

    // 4. Delete Worker script itself (tolerate 404 if already removed)
    await this.cfRequest<unknown>(
      'deprovisionWorker.deleteWorker',
      'DELETE',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(normalizedWorker)}`,
      { allowNotFound: true },
    );
  }
}
