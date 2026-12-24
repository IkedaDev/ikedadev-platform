import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  canManageCatalogWebhooks,
  canManageContentWebhooks,
  canManageOffersWebhooks,
  canReadCatalogWebhooks,
  canReadContentWebhooks,
  canReadOffersWebhooks,
  forbiddenResponse,
  hasAnyFeature,
  hasFeature,
  moduleDisabledResponse,
} from '../auth/permissions.js';
import { catalogClient } from '../clients/catalogClient.js';
import { contentClient } from '../clients/contentClient.js';
import type { RequestContext } from '../clients/http.js';
import { offersClient } from '../clients/offersClient.js';
import { telemetryClient } from '../clients/telemetryClient.js';
import type {
  PublishWebhook,
  WebhookFlushSummary,
} from '../types/platform.js';

export type PublishHookModule = 'content' | 'catalog' | 'offers';

const ALL_MODULES: readonly PublishHookModule[] = ['content', 'catalog', 'offers'];

const BLOG_EVENTS = ['article.published', 'article.updated', 'article.unpublished'] as const;
const SECTION_EVENTS = ['section.published', 'section.updated', 'section.unpublished'] as const;
const GALLERY_EVENTS = ['gallery.published', 'gallery.updated', 'gallery.unpublished'] as const;
const CATALOG_EVENTS = [
  'catalog.item.changed',
  'catalog.category.changed',
  'catalog.variant.changed',
] as const;
const OFFERS_EVENTS = ['offer.created', 'offer.updated', 'offer.deleted'] as const;

const CONTENT_ALL_EVENTS = new Set<string>([
  ...BLOG_EVENTS,
  ...SECTION_EVENTS,
  ...GALLERY_EVENTS,
]);
const CATALOG_ALL_EVENTS = new Set<string>(CATALOG_EVENTS);
const OFFERS_ALL_EVENTS = new Set<string>(OFFERS_EVENTS);

function getCtx(c: Context): RequestContext {
  return {
    authorization: c.get('authorization'),
    tenantId: c.get('tenantId'),
    requestId: c.get('requestId'),
    roles: c.get('roles'),
    features: c.get('features'),
    authMethod: c.get('authMethod'),
  };
}

function isPrivateOrBlockedHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped (::ffff:*)
  if (host.includes(':')) {
    if (
      host === '::1' ||
      host === '::' ||
      host === '0:0:0:0:0:0:0:1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }

  // IPv4 private / loopback / link-local / CGNAT / unspecified
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

/**
 * Validates and normalizes a Deploy Hook target URL for SSRF defense-in-depth
 * and deterministic upsert deduplication across modules.
 */
export function normalizeWebhookTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL inválida');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('La URL del Deploy Hook debe usar https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('La URL del Deploy Hook no puede contener credenciales embebidas');
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error('La URL del Deploy Hook no puede apuntar a hosts locales o privados');
  }

  const normalizedHost = parsed.hostname.toLowerCase();
  const portSegment = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : '';
  const cleanedPath = parsed.pathname.replace(/\/+$/, '') || '/';
  const pathPart = cleanedPath === '/' && !parsed.search ? '' : cleanedPath;
  return `https://${normalizedHost}${portSegment}${pathPart}${parsed.search}`;
}

export interface PublishHooksModuleClient {
  listWebhooks: (ctx?: RequestContext) => Promise<PublishWebhook[]>;
  createWebhook: (payload: Record<string, unknown>, ctx?: RequestContext) => Promise<PublishWebhook>;
  updateWebhook: (
    id: string,
    payload: Record<string, unknown>,
    ctx?: RequestContext,
  ) => Promise<PublishWebhook>;
  flushAllWebhooks: (ctx?: RequestContext) => Promise<WebhookFlushSummary>;
}

export interface PublishHooksDeps {
  contentClient: PublishHooksModuleClient;
  catalogClient: PublishHooksModuleClient;
  offersClient: PublishHooksModuleClient;
  telemetryClient: Pick<typeof telemetryClient, 'emitAuditEventAsync'>;
}

export interface ModulePublishSummary {
  module: PublishHookModule;
  enabled: boolean;
  canRead: boolean;
  canWrite: boolean;
  canFlush: boolean;
  available_events: string[];
  hooks: PublishWebhook[];
  pending_changes_count: number;
  error?: string;
}

export interface PublishHooksSummaryResponse {
  total_pending_changes: number;
  earliest_pending_since: string | null;
  modules: Record<PublishHookModule, ModulePublishSummary>;
}

function resolveAvailableEvents(
  module: PublishHookModule,
  features: string[] | undefined,
): string[] {
  if (module === 'catalog') {
    return hasFeature(features, 'catalog') ? [...CATALOG_EVENTS] : [];
  }
  if (module === 'offers') {
    return hasFeature(features, 'offers') ? [...OFFERS_EVENTS] : [];
  }
  const events: string[] = [];
  if (hasFeature(features, 'blog')) events.push(...BLOG_EVENTS);
  if (hasFeature(features, 'site_sections')) events.push(...SECTION_EVENTS);
  if (hasFeature(features, 'gallery')) events.push(...GALLERY_EVENTS);
  return events;
}

function resolveModuleCapabilities(module: PublishHookModule, ctx: RequestContext) {
  const available_events = resolveAvailableEvents(module, ctx.features);
  switch (module) {
    case 'content': {
      const enabled = hasAnyFeature(ctx.features, ['blog', 'site_sections', 'gallery']);
      const canRead = canReadContentWebhooks(ctx.roles);
      // Parity with routes/content.ts: canManageContentWebhooks includes content:publish & content:webhooks:write
      const canWrite = canManageContentWebhooks(ctx.roles);
      return { enabled, canRead, canWrite, canFlush: canWrite, available_events };
    }
    case 'catalog': {
      const enabled = hasFeature(ctx.features, 'catalog');
      const canRead = canReadCatalogWebhooks(ctx.roles);
      const canWrite = canManageCatalogWebhooks(ctx.roles);
      return { enabled, canRead, canWrite, canFlush: canWrite, available_events };
    }
    case 'offers': {
      const enabled = hasFeature(ctx.features, 'offers');
      const canRead = canReadOffersWebhooks(ctx.roles);
      const canWrite = canManageOffersWebhooks(ctx.roles);
      return { enabled, canRead, canWrite, canFlush: canWrite, available_events };
    }
  }
}

function getModuleClient(
  deps: PublishHooksDeps,
  module: PublishHookModule,
): PublishHooksModuleClient {
  switch (module) {
    case 'content':
      return deps.contentClient;
    case 'catalog':
      return deps.catalogClient;
    case 'offers':
      return deps.offersClient;
  }
}

const syncModuleEntrySchema = z.object({
  module: z.enum(['content', 'catalog', 'offers']),
  events: z.array(z.string().trim().min(1)).min(1, 'Selecciona al menos un evento'),
});

const syncPublishHooksSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  target_url: z.string().trim().min(1, 'La URL es obligatoria').max(2048),
  trigger_mode: z.enum(['DEBOUNCED', 'MANUAL']).default('DEBOUNCED'),
  cooldown_seconds: z.coerce.number().int().min(30).max(3600).default(300),
  is_active: z.boolean().default(true),
  modules: z
    .array(syncModuleEntrySchema)
    .min(1, 'Selecciona al menos un módulo')
    .refine(
      (entries) => new Set(entries.map((e) => e.module)).size === entries.length,
      'No se permiten módulos duplicados en la misma solicitud',
    ),
});

const flushPublishHooksSchema = z
  .object({
    module: z.enum(['content', 'catalog', 'offers']).optional(),
  })
  .optional();

function validateEventsForModule(
  module: PublishHookModule,
  events: string[],
  features: string[] | undefined,
): { ok: true } | { ok: false; status: 403 | 422; code: string; message: string } {
  const allowedUniverse =
    module === 'content'
      ? CONTENT_ALL_EVENTS
      : module === 'catalog'
        ? CATALOG_ALL_EVENTS
        : OFFERS_ALL_EVENTS;

  const unknown = events.filter((ev) => !allowedUniverse.has(ev));
  if (unknown.length > 0) {
    return {
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      message: `Eventos inválidos para ${module}: ${unknown.join(', ')}`,
    };
  }

  if (module === 'content') {
    if (events.some((e) => e.startsWith('article.')) && !hasFeature(features, 'blog')) {
      return {
        ok: false,
        status: 403,
        code: 'MODULE_DISABLED',
        message: 'El módulo "blog" no está activo para este negocio.',
      };
    }
    if (events.some((e) => e.startsWith('section.')) && !hasFeature(features, 'site_sections')) {
      return {
        ok: false,
        status: 403,
        code: 'MODULE_DISABLED',
        message: 'El módulo "site_sections" no está activo para este negocio.',
      };
    }
    if (events.some((e) => e.startsWith('gallery.')) && !hasFeature(features, 'gallery')) {
      return {
        ok: false,
        status: 403,
        code: 'MODULE_DISABLED',
        message: 'El módulo "gallery" no está activo para este negocio.',
      };
    }
  }

  return { ok: true };
}

function summarizePendingChanges(hooks: PublishWebhook[]): {
  pendingCount: number;
  earliestPendingSince: string | null;
} {
  const activePending = hooks.filter((h) => h.is_active && h.pending_changes_count > 0);
  const pendingCount = activePending.reduce((acc, h) => acc + h.pending_changes_count, 0);
  const earliest = activePending
    .map((h) => h.pending_since)
    .filter((v): v is string => Boolean(v))
    .sort()[0];
  return {
    pendingCount,
    earliestPendingSince: earliest ?? null,
  };
}

export function createPublishHooksRoutes(
  deps: PublishHooksDeps = {
    contentClient,
    catalogClient,
    offersClient,
    telemetryClient,
  },
): Hono {
  const routes = new Hono();

  // GET /api/publish-hooks/summary
  routes.get('/summary', async (c) => {
    const ctx = getCtx(c);

    const results = await Promise.all(
      ALL_MODULES.map(async (module): Promise<ModulePublishSummary> => {
        const caps = resolveModuleCapabilities(module, ctx);
        if (!caps.enabled || !caps.canRead) {
          return {
            module,
            ...caps,
            hooks: [],
            pending_changes_count: 0,
          };
        }

        try {
          const hooks = await getModuleClient(deps, module).listWebhooks(ctx);
          const { pendingCount } = summarizePendingChanges(hooks);
          return {
            module,
            ...caps,
            hooks,
            pending_changes_count: pendingCount,
          };
        } catch (err) {
          return {
            module,
            ...caps,
            hooks: [],
            pending_changes_count: 0,
            error:
              err instanceof Error
                ? err.message
                : `No se pudo consultar el estado de publicación de ${module}.`,
          };
        }
      }),
    );

    const modulesMap = {} as Record<PublishHookModule, ModulePublishSummary>;
    let totalPending = 0;
    const earliestCandidates: string[] = [];

    for (const item of results) {
      modulesMap[item.module] = item;
      totalPending += item.pending_changes_count;
      const { earliestPendingSince } = summarizePendingChanges(item.hooks);
      if (earliestPendingSince) {
        earliestCandidates.push(earliestPendingSince);
      }
    }

    earliestCandidates.sort();

    const data: PublishHooksSummaryResponse = {
      total_pending_changes: totalPending,
      earliest_pending_since: earliestCandidates[0] ?? null,
      modules: modulesMap,
    };

    return c.json({ success: true, data });
  });

  // POST /api/publish-hooks/sync
  routes.post('/sync', async (c) => {
    const ctx = getCtx(c);
    const raw = await c.req.json().catch(() => null);
    const parsed = syncPublishHooksSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Datos de sincronización de Deploy Hooks inválidos.',
          details: parsed.error.flatten().fieldErrors,
        },
        422,
      );
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeWebhookTargetUrl(parsed.data.target_url);
    } catch (err) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: err instanceof Error ? err.message : 'URL de Deploy Hook inválida.',
        },
        422,
      );
    }

    // Fail-closed pre-validation across all requested modules before mutating any upstream
    for (const entry of parsed.data.modules) {
      const caps = resolveModuleCapabilities(entry.module, ctx);
      if (!caps.enabled) {
        return moduleDisabledResponse(c, entry.module);
      }
      if (!caps.canWrite) {
        return forbiddenResponse(
          c,
          `No tienes permisos para administrar Deploy Hooks del módulo "${entry.module}".`,
        );
      }
      const eventsCheck = validateEventsForModule(entry.module, entry.events, ctx.features);
      if (!eventsCheck.ok) {
        return c.json(
          {
            success: false,
            code: eventsCheck.code,
            message: eventsCheck.message,
          },
          eventsCheck.status,
        );
      }
    }

    const syncResults = await Promise.all(
      parsed.data.modules.map(async (entry) => {
        const client = getModuleClient(deps, entry.module);
        const hookPayload = {
          name: parsed.data.name,
          target_url: parsed.data.target_url.trim(),
          events: entry.events,
          is_active: parsed.data.is_active,
          trigger_mode: parsed.data.trigger_mode,
          cooldown_seconds: parsed.data.cooldown_seconds,
        };

        try {
          const existingHooks = await client.listWebhooks(ctx);
          const match = existingHooks.find((h) => {
            try {
              return normalizeWebhookTargetUrl(h.target_url) === normalizedUrl;
            } catch {
              return false;
            }
          });

          if (match) {
            const updated = await client.updateWebhook(match.id, hookPayload, ctx);
            return {
              module: entry.module,
              ok: true as const,
              action: 'updated' as const,
              webhook: updated,
            };
          }

          const created = await client.createWebhook(hookPayload, ctx);
          return {
            module: entry.module,
            ok: true as const,
            action: 'created' as const,
            webhook: created,
          };
        } catch (err) {
          return {
            module: entry.module,
            ok: false as const,
            error:
              err instanceof Error
                ? err.message
                : `No se pudo sincronizar el Deploy Hook en ${entry.module}.`,
          };
        }
      }),
    );

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'publish_hooks.synced',
        resource_type: 'publish_webhook',
        properties: {
          name: parsed.data.name,
          trigger_mode: parsed.data.trigger_mode,
          modules: syncResults.map((r) => ({
            module: r.module,
            ok: r.ok,
            action: r.ok ? r.action : 'failed',
          })),
        },
      },
      ctx,
    );

    return c.json({
      success: true,
      data: {
        results: syncResults,
      },
    });
  });

  // POST /api/publish-hooks/flush
  routes.post('/flush', async (c) => {
    const ctx = getCtx(c);
    const raw = await c.req.json().catch(() => undefined);
    const parsed = flushPublishHooksSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Parámetros de publicación inválidos.',
        },
        422,
      );
    }

    const requestedModule = parsed.data?.module;

    if (requestedModule) {
      const caps = resolveModuleCapabilities(requestedModule, ctx);
      if (!caps.enabled) {
        return moduleDisabledResponse(c, requestedModule);
      }
      if (!caps.canFlush) {
        return forbiddenResponse(
          c,
          `No tienes permisos para publicar cambios pendientes en "${requestedModule}".`,
        );
      }

      try {
        const summary = await getModuleClient(deps, requestedModule).flushAllWebhooks(ctx);
        deps.telemetryClient.emitAuditEventAsync(
          {
            event_name: 'publish_hooks.flushed',
            resource_type: 'publish_webhook',
            properties: {
              scope: requestedModule,
              total_flushed: summary.flushed_count,
            },
          },
          ctx,
        );
        return c.json({
          success: true,
          data: {
            total_flushed: summary.flushed_count,
            results: [{ module: requestedModule, ok: true, skipped: false, summary }],
          },
        });
      } catch (err) {
        return c.json({
          success: true,
          data: {
            total_flushed: 0,
            results: [
              {
                module: requestedModule,
                ok: false,
                skipped: false,
                error:
                  err instanceof Error
                    ? err.message
                    : `No se pudo publicar cambios en ${requestedModule}.`,
              },
            ],
          },
        });
      }
    }

    // Global flush: inspect eligible modules and ONLY flush those with active pending changes
    const eligibleModules = ALL_MODULES.filter((module) => {
      const caps = resolveModuleCapabilities(module, ctx);
      return caps.enabled && caps.canFlush;
    });

    if (eligibleModules.length === 0) {
      return forbiddenResponse(c, 'No tienes permisos para publicar cambios pendientes.');
    }

    const flushResults = await Promise.all(
      eligibleModules.map(async (module) => {
        const client = getModuleClient(deps, module);
        try {
          const hooks = await client.listWebhooks(ctx);
          const { pendingCount } = summarizePendingChanges(hooks);
          if (pendingCount === 0) {
            return {
              module,
              ok: true as const,
              skipped: true as const,
              summary: { flushed_count: 0, results: [] } as WebhookFlushSummary,
            };
          }
          const summary = await client.flushAllWebhooks(ctx);
          return {
            module,
            ok: true as const,
            skipped: false as const,
            summary,
          };
        } catch (err) {
          return {
            module,
            ok: false as const,
            skipped: false as const,
            error:
              err instanceof Error
                ? err.message
                : `No se pudo publicar cambios en ${module}.`,
          };
        }
      }),
    );

    const totalFlushed = flushResults.reduce(
      (acc, r) => acc + (r.ok ? r.summary.flushed_count : 0),
      0,
    );

    deps.telemetryClient.emitAuditEventAsync(
      {
        event_name: 'publish_hooks.flushed',
        resource_type: 'publish_webhook',
        properties: {
          scope: 'all',
          total_flushed: totalFlushed,
          modules: flushResults.map((r) => ({
            module: r.module,
            ok: r.ok,
            skipped: r.skipped,
          })),
        },
      },
      ctx,
    );

    return c.json({
      success: true,
      data: {
        total_flushed: totalFlushed,
        results: flushResults,
      },
    });
  });

  return routes;
}

export const publishHooksRoutes = createPublishHooksRoutes();
