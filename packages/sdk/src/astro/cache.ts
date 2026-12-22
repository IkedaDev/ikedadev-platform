import type { IkedaClient } from '../client.js';
import { IkedaValidationError } from '../errors.js';
import { encodePathSegment } from '../http.js';
import type {
  GalleryConditionalResult,
  GalleryRequestOptions,
  ListGalleriesParams,
  ListSectionsParams,
} from '../modules/content.js';
import type { Article, Gallery, SiteSection } from '../types/content.js';
import type { ConditionalResult, RequestOptions } from '../types/core.js';
import type {
  ActiveOffersConditionalResult,
  ActiveOffersRequestOptions,
  PublicActiveOffer,
} from '../types/offers.js';

export interface LruEtagCacheOptions {
  /** Maximum number of entries retained in memory before LRU eviction (default: 200). */
  maxEntries?: number;
  /** Optional local TTL in milliseconds before triggering conditional revalidation. */
  defaultTtlMs?: number;
}

export interface CacheEntry<T = unknown> {
  data: T;
  etag?: string;
  cacheControl?: string;
  storedAt: number;
  expiresAt?: number;
}

export interface CachedRequestOptions extends Omit<RequestOptions, 'ifNoneMatch'> {
  /**
   * Optional explicit tenant isolation scope.
   * When omitted, automatically derived via SHA-256 from the resolved request credential.
   * Never falls back to a shared/global scope.
   */
  tenantScope?: string;
  /** Per-call TTL override in milliseconds. */
  ttlMs?: number;
  /** Forces conditional revalidation (`If-None-Match`) even if a local TTL is still fresh. */
  forceRevalidate?: boolean;
}

export interface CachedResult<T> {
  data: T;
  fromCache: boolean;
  revalidated: boolean;
  etag?: string;
  cacheControl?: string;
  requestId?: string;
  /** Present and `true` when degraded gracefully from `403 MODULE_DISABLED` (never cached). */
  moduleDisabled?: boolean;
}

const DEFAULT_MAX_ENTRIES = 200;

/**
 * Derives a non-reversible, non-sensitive SHA-256 tenant scope identifier
 * using Web Standards `crypto.subtle.digest`.
 *
 * Raw API keys and bearer tokens are NEVER stored in cache keys or logs.
 */
export async function deriveTenantScope(secretOrIdentifier: string): Promise<string> {
  const trimmed = secretOrIdentifier.trim();
  if (trimmed.length === 0) {
    throw new IkedaValidationError('Cannot derive tenantScope from an empty identifier', {
      field: 'tenantScope',
      code: 'MISSING_TENANT_SCOPE',
    });
  }

  const encoded = new TextEncoder().encode(trimmed);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `t_${hex}`;
}

function hasNoStoreDirective(cacheControl?: string): boolean {
  if (!cacheControl) return false;
  return cacheControl
    .toLowerCase()
    .split(',')
    .some((directive) => directive.trim() === 'no-store');
}

function isPreviewUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname.includes('/preview');
  } catch {
    return url.includes('/preview');
  }
}

function buildCacheKey(tenantScope: string, method: string, fullUrl: string): string {
  const cleanScope = tenantScope.trim();
  if (cleanScope.length === 0) {
    throw new IkedaValidationError('tenantScope is required for multi-tenant cache isolation', {
      field: 'tenantScope',
      code: 'MISSING_TENANT_SCOPE',
    });
  }
  return `${cleanScope}::${method.toUpperCase()}::${fullUrl}`;
}

async function resolveTenantScopeForRequest(
  client: IkedaClient,
  explicitScope?: string,
): Promise<string> {
  if (explicitScope !== undefined) {
    const trimmed = explicitScope.trim();
    if (trimmed.length === 0) {
      throw new IkedaValidationError('tenantScope cannot be empty', {
        field: 'tenantScope',
        code: 'MISSING_TENANT_SCOPE',
      });
    }
    return deriveTenantScope(`scope:${trimmed}`);
  }

  const cred = await client.http.resolveAuthCredential();
  if ((cred.type === 'apiKey' || cred.type === 'bearer') && cred.secret) {
    return deriveTenantScope(`${cred.type}:${cred.secret}`);
  }

  throw new IkedaValidationError(
    'Multi-tenant cache requires an explicit tenantScope when using auth.type = "none".',
    { field: 'tenantScope', code: 'MISSING_TENANT_SCOPE' },
  );
}

/**
 * Bounded in-memory LRU cache with HTTP `ETag` / `304 Not Modified` support
 * and strict SHA-256 multi-tenant isolation for Astro SSR / Node / edge servers.
 *
 * Cache-Control policy:
 * - Strictly respects `no-store` (never cached) and never caches `/preview` URLs.
 * - Allows caching `private` responses because entries live server-side and are
 *   strictly partitioned by `tenantScope`.
 */
export class LruEtagCache {
  private readonly maxEntries: number;
  private readonly defaultTtlMs?: number;
  private readonly entries = new Map<string, CacheEntry>();

  constructor(options?: LruEtagCacheOptions) {
    const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new IkedaValidationError('LruEtagCache maxEntries must be an integer >= 1', {
        field: 'maxEntries',
        code: 'INVALID_CONFIG',
      });
    }
    if (
      options?.defaultTtlMs !== undefined &&
      (!Number.isFinite(options.defaultTtlMs) || options.defaultTtlMs < 0)
    ) {
      throw new IkedaValidationError('LruEtagCache defaultTtlMs must be a non-negative number', {
        field: 'defaultTtlMs',
        code: 'INVALID_CONFIG',
      });
    }
    this.maxEntries = maxEntries;
    this.defaultTtlMs = options?.defaultTtlMs;
  }

  public get size(): number {
    return this.entries.size;
  }

  public clear(): void {
    this.entries.clear();
  }

  /**
   * Retrieves an entry and promotes it as most-recently-used (MRU).
   */
  public get<T>(tenantScope: string, method: string, fullUrl: string): CacheEntry<T> | undefined {
    const key = buildCacheKey(tenantScope, method, fullUrl);
    const entry = this.entries.get(key) as CacheEntry<T> | undefined;
    if (!entry) return undefined;

    // Promote to MRU by re-inserting
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * Stores an entry with LRU eviction when exceeding `maxEntries`.
   */
  public set<T>(
    tenantScope: string,
    method: string,
    fullUrl: string,
    entry: CacheEntry<T>,
  ): void {
    if (isPreviewUrl(fullUrl) || hasNoStoreDirective(entry.cacheControl)) {
      return;
    }

    const key = buildCacheKey(tenantScope, method, fullUrl);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, entry);

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  /**
   * Deletes a single cached entry.
   */
  public delete(tenantScope: string, method: string, fullUrl: string): boolean {
    const key = buildCacheKey(tenantScope, method, fullUrl);
    return this.entries.delete(key);
  }

  /**
   * Executes a conditional request backed by this LRU ETag cache.
   */
  public async fetchConditional<T>(params: {
    client: IkedaClient;
    method: string;
    fullUrl: string;
    options?: CachedRequestOptions;
    fetcher: (ifNoneMatch?: string) => Promise<ConditionalResult<T> & { moduleDisabled?: boolean }>;
  }): Promise<CachedResult<T>> {
    const { client, method, fullUrl, options, fetcher } = params;

    // Preview URLs always bypass cache completely
    if (isPreviewUrl(fullUrl)) {
      const fresh = await fetcher(undefined);
      if (fresh.notModified) {
        throw new IkedaValidationError('Unexpected 304 response for non-cacheable preview request');
      }
      return {
        data: fresh.data,
        fromCache: false,
        revalidated: false,
        etag: fresh.etag,
        cacheControl: fresh.cacheControl,
        requestId: fresh.requestId,
      };
    }

    const tenantScope = await resolveTenantScopeForRequest(client, options?.tenantScope);
    const now = Date.now();
    const existing = this.get<T>(tenantScope, method, fullUrl);

    if (
      existing &&
      !options?.forceRevalidate &&
      existing.expiresAt !== undefined &&
      existing.expiresAt > now
    ) {
      return {
        data: existing.data,
        fromCache: true,
        revalidated: false,
        etag: existing.etag,
        cacheControl: existing.cacheControl,
      };
    }

    const response = await fetcher(existing?.etag);
    const ttlMs = options?.ttlMs ?? this.defaultTtlMs;
    const expiresAt = ttlMs !== undefined && ttlMs > 0 ? Date.now() + ttlMs : undefined;

    if (response.moduleDisabled) {
      // Never cache 403 MODULE_DISABLED responses; evict any previously cached entry.
      this.delete(tenantScope, method, fullUrl);
      if (response.notModified) {
        throw new IkedaValidationError('Unexpected 304 response for disabled module');
      }
      return {
        data: response.data,
        fromCache: false,
        revalidated: false,
        moduleDisabled: true,
        requestId: response.requestId,
      };
    }

    if (response.notModified) {
      if (!existing) {
        throw new IkedaValidationError(
          'Received 304 Not Modified without a local cached entry',
          { code: 'CACHE_DESYNC' },
        );
      }
      const updatedEntry: CacheEntry<T> = {
        data: existing.data,
        etag: response.etag ?? existing.etag,
        cacheControl: response.cacheControl ?? existing.cacheControl,
        storedAt: Date.now(),
        expiresAt,
      };
      this.set(tenantScope, method, fullUrl, updatedEntry);
      return {
        data: existing.data,
        fromCache: true,
        revalidated: true,
        etag: updatedEntry.etag,
        cacheControl: updatedEntry.cacheControl,
        requestId: response.requestId,
      };
    }

    const newEntry: CacheEntry<T> = {
      data: response.data,
      etag: response.etag,
      cacheControl: response.cacheControl,
      storedAt: Date.now(),
      expiresAt,
    };

    if (!hasNoStoreDirective(response.cacheControl)) {
      this.set(tenantScope, method, fullUrl, newEntry);
    }

    return {
      data: response.data,
      fromCache: false,
      revalidated: false,
      etag: response.etag,
      cacheControl: response.cacheControl,
      requestId: response.requestId,
    };
  }

  /**
   * Cached wrapper for `client.content.listSections()`.
   */
  public async getSections<TContent extends Record<string, unknown> = Record<string, unknown>>(
    client: IkedaClient,
    params?: ListSectionsParams,
    options?: CachedRequestOptions,
  ): Promise<CachedResult<SiteSection<TContent>[]>> {
    const status = params?.status ?? 'PUBLISHED';
    const fullUrl = client.http.buildUrl('content', '/v1/sections', { status });
    return this.fetchConditional<SiteSection<TContent>[]>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch) =>
        client.content.listSections<TContent>({ status }, { ...options, ifNoneMatch }),
    });
  }

  /**
   * Cached wrapper for `client.content.getSectionByKey()`.
   */
  public async getSectionByKey<
    TContent extends Record<string, unknown> = Record<string, unknown>,
  >(
    client: IkedaClient,
    key: string,
    options?: CachedRequestOptions,
  ): Promise<CachedResult<SiteSection<TContent>>> {
    const encodedKey = encodePathSegment(key, 'key');
    const fullUrl = client.http.buildUrl('content', `/v1/sections/by-key/${encodedKey}`);
    return this.fetchConditional<SiteSection<TContent>>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch) =>
        client.content.getSectionByKey<TContent>(key, { ...options, ifNoneMatch }),
    });
  }

  /**
   * Cached wrapper for `client.content.getArticleBySlug()`.
   */
  public async getArticleBySlug(
    client: IkedaClient,
    slug: string,
    options?: CachedRequestOptions,
  ): Promise<CachedResult<Article>> {
    const encodedSlug = encodePathSegment(slug, 'slug');
    const fullUrl = client.http.buildUrl('content', `/v1/articles/by-slug/${encodedSlug}`);
    return this.fetchConditional<Article>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch) =>
        client.content.getArticleBySlug(slug, { ...options, ifNoneMatch }),
    });
  }

  /**
   * Cached wrapper for `client.content.getGalleries()`.
   * Never caches `403 MODULE_DISABLED` or `401 Unauthorized` responses.
   */
  public async getGalleries(
    client: IkedaClient,
    params?: ListGalleriesParams,
    options?: CachedRequestOptions & Pick<GalleryRequestOptions, 'onModuleDisabled'>,
  ): Promise<CachedResult<Gallery[]>> {
    const status = params?.status ?? 'PUBLISHED';
    const query: Record<string, string | number | boolean | undefined> = { status };
    if (params?.category) {
      query.category = params.category;
    }
    if (params?.tag) {
      query.tag = params.tag;
    }
    if (params?.featured !== undefined) {
      query.featured = params.featured;
    }
    if (params?.year !== undefined) {
      query.year = params.year;
    }
    if (params?.includeItems) {
      query.include_items = true;
    }
    const fullUrl = client.http.buildUrl('content', '/v1/galleries', query);
    return this.fetchConditional<Gallery[]>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch): Promise<GalleryConditionalResult<Gallery[]>> =>
        client.content.getGalleries(params, { ...options, ifNoneMatch }),
    });
  }

  /**
   * Cached wrapper for `client.content.getGalleryBySlug()`.
   * Never caches `403 MODULE_DISABLED` or `401 Unauthorized` responses.
   */
  public async getGalleryBySlug(
    client: IkedaClient,
    slug: string,
    options?: CachedRequestOptions & Pick<GalleryRequestOptions, 'onModuleDisabled'>,
  ): Promise<CachedResult<Gallery | null>> {
    const encodedSlug = encodePathSegment(slug, 'slug');
    const fullUrl = client.http.buildUrl('content', `/v1/galleries/by-slug/${encodedSlug}`);
    return this.fetchConditional<Gallery | null>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch): Promise<GalleryConditionalResult<Gallery | null>> =>
        client.content.getGalleryBySlug(slug, { ...options, ifNoneMatch }),
    });
  }

  /**
   * Cached wrapper for `client.offers.getActiveOffers()`.
   * Never caches `403 MODULE_DISABLED` or `401 Unauthorized` responses.
   */
  public async getActiveOffers(
    client: IkedaClient,
    options?: CachedRequestOptions & Pick<ActiveOffersRequestOptions, 'onModuleDisabled'>,
  ): Promise<CachedResult<PublicActiveOffer[]>> {
    const fullUrl = client.http.buildUrl('offers', '/v1/offers/active');
    return this.fetchConditional<PublicActiveOffer[]>({
      client,
      method: 'GET',
      fullUrl,
      options,
      fetcher: (ifNoneMatch): Promise<ActiveOffersConditionalResult> =>
        client.offers.getActiveOffers({ ...options, ifNoneMatch }),
    });
  }
}
