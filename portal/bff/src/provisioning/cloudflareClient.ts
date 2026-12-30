import { ProvisioningError, sanitizeSecrets, type RuntimeMode } from './types.js';

const DEFAULT_CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const DEFAULT_CF_TIMEOUT_MS = 15_000;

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
  triggerBuild(triggerUuid: string, branch?: string): Promise<{ buildUuid: string }>;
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
        502,
        'CLOUDFLARE_UNREACHABLE',
        `Error de red comunicando con Cloudflare API: ${safeReason}`,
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
      const firstErr = parsed?.errors?.[0];
      const errCode = firstErr?.code;
      const rawMsg =
        firstErr?.message ??
        (text ? text.slice(0, 300) : `Cloudflare API respondió HTTP ${res.status}`);
      const safeMsg = sanitizeSecrets(rawMsg, redactList);

      if (res.status === 409 || errCode === 100116) {
        throw new ProvisioningError(
          409,
          'CLOUDFLARE_CONFLICT',
          `Conflicto en Cloudflare: ${safeMsg}`,
        );
      }

      throw new ProvisioningError(
        502,
        'CLOUDFLARE_API_ERROR',
        `Cloudflare API error (HTTP ${res.status}): ${safeMsg}`,
      );
    }

    return { status: res.status, data: parsed };
  }

  public async ensureWorker(workerName: string): Promise<{ scriptTag: string }> {
    const existing = await this.cfRequest<{ id?: string; tag?: string }>(
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(workerName)}`,
      { allowNotFound: true },
    );

    if (existing.status === 200) {
      const scriptTag = existing.data?.result?.tag ?? existing.data?.result?.id ?? workerName;
      return { scriptTag };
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
      JSON.stringify({
        main_module: 'worker.js',
        compatibility_date: '2025-01-01',
      }),
    );

    const created = await this.cfRequest<{ id?: string; tag?: string }>(
      'PUT',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/scripts/${encodeURIComponent(workerName)}`,
      {
        rawBody: form,
        contentType: null, // Let fetch set multipart boundary
      },
    );

    const scriptTag = created.data?.result?.tag ?? created.data?.result?.id ?? workerName;
    return { scriptTag };
  }

  public async upsertBuildTrigger(
    params: UpsertBuildTriggerParams,
  ): Promise<{ triggerUuid: string }> {
    const { pathIncludes, pathExcludes } = buildSafeWatchPaths(params.packagePath);
    const payload = {
      external_script_id: params.scriptTag,
      trigger_name: params.triggerName,
      repo_connection_uuid: this.repoConnectionUuid,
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
      const updated = await this.cfRequest<{ trigger_uuid?: string }>(
        'PATCH',
        `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers/${encodeURIComponent(triggerUuid)}`,
        { body: payload },
      );
      return {
        triggerUuid: updated.data?.result?.trigger_uuid ?? triggerUuid,
      };
    }

    const created = await this.cfRequest<{ trigger_uuid?: string }>(
      'POST',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/triggers`,
      { body: payload },
    );

    const newUuid = created.data?.result?.trigger_uuid;
    if (!newUuid) {
      throw new ProvisioningError(
        502,
        'CLOUDFLARE_API_ERROR',
        'Cloudflare no devolvió trigger_uuid al crear el Build Trigger.',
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
      'PUT',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/domains`,
      {
        body: {
          hostname,
          service: workerName,
          environment: 'production',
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
    const listRes = await this.cfRequest<
      Array<{ deploy_hook_uuid?: string; id?: string; name?: string; branch?: string; url?: string }>
    >(
      'GET',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(workerName)}/deploy_hooks`,
      { allowNotFound: true },
    );

    const existingHooks = Array.isArray(listRes.data?.result) ? listRes.data.result : [];
    const matched = existingHooks.find(
      (h) => h.name === hookName || (h.branch === branch && Boolean(h.deploy_hook_uuid ?? h.id)),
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

    const created = await this.cfRequest<{
      deploy_hook_uuid?: string;
      id?: string;
      url?: string;
    }>(
      'POST',
      `/accounts/${encodeURIComponent(this.accountId)}/builds/workers/${encodeURIComponent(workerName)}/deploy_hooks`,
      {
        body: {
          name: hookName,
          branch,
        },
      },
    );

    const hookUuid = created.data?.result?.deploy_hook_uuid ?? created.data?.result?.id;
    if (!hookUuid) {
      throw new ProvisioningError(
        502,
        'CLOUDFLARE_API_ERROR',
        'Cloudflare no devolvió deploy_hook_uuid al crear el Deploy Hook.',
      );
    }

    return {
      hookUuid,
      hookUrl:
        created.data?.result?.url ??
        `${this.apiBaseUrl}/workers/builds/deploy_hooks/${encodeURIComponent(hookUuid)}`,
    };
  }

  public async triggerBuild(
    triggerUuid: string,
    branch = 'main',
  ): Promise<{ buildUuid: string }> {
    const res = await this.cfRequest<{ build_uuid?: string; id?: string }>(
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
}
