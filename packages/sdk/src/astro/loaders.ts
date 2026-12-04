import type { IkedaClient } from '../client.js';
import { CriteriaBuilder } from '../criteria.js';
import type { ArticleStatus, SectionStatus } from '../types/content.js';
import type { Criteria, RequestOptions } from '../types/core.js';

/**
 * Minimal structural subset of Astro's Content Layer `LoaderContext`.
 * Declared structurally so `@ikedadev/sdk/astro` stays zero-dependency when `astro` is not installed.
 */
export interface AstroLoaderStore {
  clear(): void;
  set(entry: { id: string; data: Record<string, unknown>; digest?: string }): boolean;
}

export interface AstroLoaderContext {
  store: AstroLoaderStore;
  logger?: {
    info(message: string): void;
    warn(message: string): void;
  };
  generateDigest?(data: unknown): string;
}

export interface AstroContentLoader {
  name: string;
  load(context: AstroLoaderContext): Promise<void>;
}

export interface SectionsLoaderOptions {
  client: IkedaClient;
  status?: SectionStatus;
  requestOptions?: Omit<RequestOptions, 'ifNoneMatch'>;
}

export interface ArticlesLoaderOptions {
  client: IkedaClient;
  status?: ArticleStatus;
  categoryId?: string;
  pageSize?: number;
  maxPages?: number;
  requestOptions?: RequestOptions;
}

export interface CatalogLoaderOptions {
  client: IkedaClient;
  criteria?: Criteria | CriteriaBuilder;
  pageSize?: number;
  maxPages?: number;
  requestOptions?: RequestOptions;
}

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 50;

/**
 * Astro Content Layer loader for `site_sections` (`content-api`).
 * Indexes entries by `section_key`.
 */
export function sectionsLoader(options: SectionsLoaderOptions): AstroContentLoader {
  return {
    name: 'ikeda-sections-loader',
    async load(context: AstroLoaderContext): Promise<void> {
      const result = await options.client.content.listSections(
        { status: options.status ?? 'PUBLISHED' },
        options.requestOptions,
      );
      if (result.notModified) return;

      context.store.clear();
      for (const section of result.data) {
        const data = section as unknown as Record<string, unknown>;
        context.store.set({
          id: section.section_key,
          data,
          digest: context.generateDigest?.(data),
        });
      }
    },
  };
}

/**
 * Astro Content Layer loader for editorial `Article` items (`content-api`).
 * Paginates cleanly and indexes entries by `slug`.
 */
export function articlesLoader(options: ArticlesLoaderOptions): AstroContentLoader {
  return {
    name: 'ikeda-articles-loader',
    async load(context: AstroLoaderContext): Promise<void> {
      const limit = options.pageSize ?? DEFAULT_PAGE_SIZE;
      const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

      context.store.clear();
      for (let page = 1; page <= maxPages; page += 1) {
        const res = await options.client.content.listArticles(
          {
            status: options.status ?? 'PUBLISHED',
            categoryId: options.categoryId,
            page,
            limit,
          },
          options.requestOptions,
        );

        for (const article of res.data) {
          const data = article as unknown as Record<string, unknown>;
          context.store.set({
            id: article.slug,
            data,
            digest: context.generateDigest?.(data),
          });
        }

        if (!res.pagination.has_next_page) {
          break;
        }
      }
    },
  };
}

/**
 * Astro Content Layer loader for `CatalogItem` entries (`catalog-api`).
 * Paginates cleanly and indexes entries by item `id`.
 */
export function catalogLoader(options: CatalogLoaderOptions): AstroContentLoader {
  return {
    name: 'ikeda-catalog-loader',
    async load(context: AstroLoaderContext): Promise<void> {
      const limit = options.pageSize ?? DEFAULT_PAGE_SIZE;
      const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

      context.store.clear();
      for (let page = 1; page <= maxPages; page += 1) {
        const baseCriteria: Criteria =
          options.criteria instanceof CriteriaBuilder
            ? options.criteria.build()
            : { ...(options.criteria ?? {}) };

        const pageCriteria: Criteria = {
          ...baseCriteria,
          pagination: { page, limit },
        };

        const res = await options.client.catalog.searchItems(
          pageCriteria,
          options.requestOptions,
        );

        for (const item of res.data) {
          const data = item as unknown as Record<string, unknown>;
          context.store.set({
            id: item.id,
            data,
            digest: context.generateDigest?.(data),
          });
        }

        if (!res.pagination.has_next_page) {
          break;
        }
      }
    },
  };
}
