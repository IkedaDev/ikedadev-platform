import type { IkedaClient } from '../client.js';
import type { GetSiteStatusOptions, SiteStatusResult } from '../types/identity.js';
import { deriveTenantScope } from './cache.js';

export interface AstroSiteStatusOptions extends GetSiteStatusOptions {
  /**
   * Enables in-process memoization per `IkedaClient` instance + resolved SHA-256 `tenantScope`
   * during an Astro SSG build (default: `true`).
   *
   * Automatically disabled when the client uses dynamic `bearer` authentication (`() => ...`)
   * or `auth: { type: 'none' }` to prevent any cross-tenant state sharing in SSR servers.
   * Transient `'ERROR'` results are never retained in cache.
   */
  cache?: boolean;
}

const clientStatusCache = new WeakMap<IkedaClient, Map<string, Promise<SiteStatusResult>>>();

function buildProbeKey(options?: GetSiteStatusOptions): string {
  if (options?.tenantId !== undefined) {
    return `identity:${options.tenantId.trim().toLowerCase()}`;
  }
  const service = options?.probe?.service ?? 'content';
  const path = options?.probe?.path ?? (service === 'catalog' ? '/v1/categories' : '/v1/sections');
  return `probe:${service}:${path}`;
}

/**
 * Clears any memoized Astro site status entries for a specific `IkedaClient` instance.
 */
export function clearAstroSiteStatusCache(client: IkedaClient): void {
  clientStatusCache.delete(client);
}

/**
 * Astro SSG/SSR helper wrapping `client.getSiteStatus(options)`.
 *
 * - Uses `WeakMap<IkedaClient, Map<tenantScope::probeKey, Promise<SiteStatusResult>>>` so
 *   `Layout.astro`, `getStaticPaths()`, and `404.astro` share one status probe per build.
 * - Automatically bypasses memoization for dynamic `bearer` auth (`() => ...`) or unauthenticated
 *   clients, guaranteeing zero cross-tenant state leakage in multi-tenant SSR deployments.
 * - Never retains `'ERROR'` results in memory so transient outages recover immediately.
 */
export async function getAstroSiteStatus(
  client: IkedaClient,
  options?: AstroSiteStatusOptions,
): Promise<SiteStatusResult> {
  const shouldMemoize = options?.cache !== false && !client.http.isDynamicBearerAuth();
  if (!shouldMemoize) {
    return client.getSiteStatus(options);
  }

  const cred = await client.http.resolveAuthCredential();
  if (cred.type === 'none' || !cred.secret) {
    return client.getSiteStatus(options);
  }

  const tenantScope = await deriveTenantScope(`${cred.type}:${cred.secret}`);
  const cacheKey = `${tenantScope}::${buildProbeKey(options)}`;

  let perClientMap = clientStatusCache.get(client);
  if (!perClientMap) {
    perClientMap = new Map<string, Promise<SiteStatusResult>>();
    clientStatusCache.set(client, perClientMap);
  }

  const existing = perClientMap.get(cacheKey);
  if (existing) {
    return existing;
  }

  const mapRef = perClientMap;
  const pending = client
    .getSiteStatus(options)
    .then((result) => {
      // Never cache transient errors so subsequent calls can recover
      if (result.status === 'ERROR') {
        mapRef.delete(cacheKey);
      }
      return result;
    })
    .catch((err) => {
      mapRef.delete(cacheKey);
      throw err;
    });

  mapRef.set(cacheKey, pending);
  return pending;
}
