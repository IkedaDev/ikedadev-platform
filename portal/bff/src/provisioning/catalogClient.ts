import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ProvisioningError,
  sanitizeSecrets,
  siteBlueprintSchema,
  siteCatalogManifestSchema,
  type SiteBlueprint,
  type SiteCatalogManifest,
  type SiteManifestItem,
} from './types.js';

const ALLOWED_REMOTE_HOSTS = new Set<string>(['raw.githubusercontent.com', 'api.github.com']);
const DEFAULT_CACHE_TTL_MS = 60_000;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;

export interface SiteCatalogPort {
  listCatalog(): Promise<SiteCatalogManifest>;
  getSiteById(templateId: string): Promise<SiteManifestItem | null>;
  getBlueprint(site: SiteManifestItem): Promise<SiteBlueprint | null>;
  clearCache(): void;
}

export interface CatalogClientOptions {
  source?: string;
  githubToken?: string;
  cacheTtlMs?: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

function assertAllowedRemoteUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ProvisioningError(
      500,
      'INVALID_CATALOG_SOURCE',
      'KROPY_CATALOG_SOURCE contiene una URL inválida.',
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new ProvisioningError(
      400,
      'INVALID_CATALOG_SOURCE',
      'KROPY_CATALOG_SOURCE remoto debe usar HTTPS.',
    );
  }
  if (!ALLOWED_REMOTE_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new ProvisioningError(
      400,
      'INVALID_CATALOG_SOURCE',
      `Host de catálogo no permitido: "${parsed.hostname}". Solo se permiten raw.githubusercontent.com y api.github.com.`,
    );
  }
  return parsed;
}

function isRemoteSource(source: string): boolean {
  return /^https?:\/\//i.test(source.trim());
}

function resolveSafeLocalFile(baseDir: string, relativeFile: string): string {
  const normalizedBase = path.resolve(baseDir);
  const candidate = path.resolve(normalizedBase, relativeFile);
  if (candidate !== normalizedBase && !candidate.startsWith(`${normalizedBase}${path.sep}`)) {
    throw new ProvisioningError(
      400,
      'INVALID_CATALOG_PATH',
      'Ruta de archivo de catálogo fuera del directorio permitido.',
    );
  }
  return candidate;
}

export class FileOrGitHubCatalogClient implements SiteCatalogPort {
  private readonly source?: string;
  private readonly githubToken?: string;
  private readonly cacheTtlMs: number;
  private catalogCache: CacheEntry<SiteCatalogManifest> | null = null;
  private readonly blueprintCache = new Map<string, CacheEntry<SiteBlueprint | null>>();

  constructor(options: CatalogClientOptions) {
    this.source = options.source?.trim() || undefined;
    this.githubToken = options.githubToken?.trim() || undefined;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  public clearCache(): void {
    this.catalogCache = null;
    this.blueprintCache.clear();
  }

  private requireSource(): string {
    if (!this.source) {
      throw new ProvisioningError(
        503,
        'PROVISIONING_NOT_CONFIGURED',
        'El catálogo de sitios (KROPY_CATALOG_SOURCE) no está configurado en el servidor.',
      );
    }
    return this.source;
  }

  private async readJsonFromSource(relativeFile: string): Promise<unknown> {
    const source = this.requireSource();

    if (isRemoteSource(source)) {
      const baseUrl = assertAllowedRemoteUrl(source);
      const baseHref = baseUrl.href.endsWith('/') ? baseUrl.href : `${baseUrl.href}/`;
      const targetUrl = assertAllowedRemoteUrl(new URL(relativeFile, baseHref).toString());

      const headers: Record<string, string> = {
        Accept:
          targetUrl.hostname.toLowerCase() === 'api.github.com'
            ? 'application/vnd.github.raw+json'
            : 'application/json',
        'User-Agent': 'ikedadev-portal-bff',
      };
      if (this.githubToken) {
        headers.Authorization = `Bearer ${this.githubToken}`;
      }

      let res: Response;
      try {
        res = await fetch(targetUrl.toString(), {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
        });
      } catch (err) {
        const reason = sanitizeSecrets(err instanceof Error ? err.message : String(err), [
          this.githubToken,
        ]);
        console.error(`[SiteCatalog] Failed to fetch "${relativeFile}": ${reason}`);
        throw new ProvisioningError(
          503,
          'CATALOG_FETCH_FAILED',
          `No se pudo descargar "${relativeFile}" desde el catálogo remoto: ${reason}`,
        );
      }

      if (res.status === 404) {
        return null;
      }

      if (!res.ok) {
        console.error(
          `[SiteCatalog] Remote catalog returned HTTP ${res.status} for "${relativeFile}"`,
        );
        throw new ProvisioningError(
          503,
          'CATALOG_FETCH_FAILED',
          `El catálogo remoto respondió HTTP ${res.status} al leer "${relativeFile}".`,
        );
      }

      try {
        return await res.json();
      } catch {
        console.error(`[SiteCatalog] Invalid JSON in remote "${relativeFile}"`);
        throw new ProvisioningError(
          422,
          'INVALID_CATALOG_JSON',
          `El archivo "${relativeFile}" del catálogo no contiene JSON válido.`,
        );
      }
    }

    // Local directory source
    const fullPath = resolveSafeLocalFile(source, relativeFile);
    let rawText: string;
    try {
      rawText = await readFile(fullPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw new ProvisioningError(
        500,
        'CATALOG_READ_FAILED',
        `No se pudo leer el archivo local "${relativeFile}" del catálogo.`,
      );
    }

    try {
      return JSON.parse(rawText) as unknown;
    } catch {
      throw new ProvisioningError(
        500,
        'INVALID_CATALOG_JSON',
        `El archivo local "${relativeFile}" del catálogo no contiene JSON válido.`,
      );
    }
  }

  public async listCatalog(): Promise<SiteCatalogManifest> {
    const now = Date.now();
    if (this.catalogCache && this.catalogCache.expiresAt > now) {
      return this.catalogCache.value;
    }

    const raw = await this.readJsonFromSource('catalog.manifest.json');
    if (raw === null) {
      console.error('[SiteCatalog] catalog.manifest.json not found in KROPY_CATALOG_SOURCE');
      throw new ProvisioningError(
        503,
        'CATALOG_NOT_FOUND',
        'No se encontró catalog.manifest.json en KROPY_CATALOG_SOURCE.',
      );
    }

    const parsed = siteCatalogManifestSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(
        '[SiteCatalog] catalog.manifest.json schema validation failed:',
        JSON.stringify(parsed.error.flatten().fieldErrors),
      );
      throw new ProvisioningError(
        422,
        'INVALID_CATALOG_SCHEMA',
        'catalog.manifest.json no cumple con el contrato SiteManifest (schema_version: 1).',
        parsed.error.flatten().fieldErrors,
      );
    }

    this.catalogCache = {
      value: parsed.data,
      expiresAt: now + this.cacheTtlMs,
    };
    return parsed.data;
  }

  public async getSiteById(templateId: string): Promise<SiteManifestItem | null> {
    const normalized = templateId.trim().toLowerCase();
    const catalog = await this.listCatalog();
    return catalog.sites.find((s) => s.id === normalized) ?? null;
  }

  public async getBlueprint(site: SiteManifestItem): Promise<SiteBlueprint | null> {
    const relativeFile = site.blueprint_file ?? `${site.id}.blueprint.json`;
    const now = Date.now();
    const cached = this.blueprintCache.get(relativeFile);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const raw = await this.readJsonFromSource(relativeFile);
    if (raw === null) {
      this.blueprintCache.set(relativeFile, { value: null, expiresAt: now + this.cacheTtlMs });
      return null;
    }

    const parsed = siteBlueprintSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(
        `[SiteCatalog] Blueprint "${relativeFile}" schema validation failed:`,
        JSON.stringify(parsed.error.flatten().fieldErrors),
      );
      throw new ProvisioningError(
        422,
        'INVALID_BLUEPRINT_SCHEMA',
        `El blueprint "${relativeFile}" no cumple con el esquema válido (schema_version: 1).`,
        parsed.error.flatten().fieldErrors,
      );
    }

    this.blueprintCache.set(relativeFile, {
      value: parsed.data,
      expiresAt: now + this.cacheTtlMs,
    });
    return parsed.data;
  }
}
