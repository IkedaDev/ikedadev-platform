import { CriteriaBuilder, resolveCriteria } from '../criteria.js';
import { IkedaValidationError } from '../errors.js';
import { encodePathSegment, type HttpClient } from '../http.js';
import type {
  Article,
  ArticleStatus,
  ContentCategory,
  ContentTag,
  PreviewArticle,
  SectionStatus,
  SiteSection,
} from '../types/content.js';
import type {
  ConditionalResult,
  Criteria,
  OrderBy,
  PaginatedResult,
  RequestOptions,
} from '../types/core.js';

export interface ListSectionsParams {
  /** Defaults to `'PUBLISHED'` for safe SSR/SSG storefront rendering. */
  status?: SectionStatus;
}

export interface ListArticlesParams {
  page?: number;
  limit?: number;
  /** Defaults to `'PUBLISHED'`. */
  status?: ArticleStatus;
  categoryId?: string;
  orderBy?: OrderBy[];
}

export class ContentModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Lists dynamic website sections (`GET /v1/sections`).
   *
   * Defaults to `status = 'PUBLISHED'`, which enables `ETag` / `304 Not Modified` caching in `content-api`.
   */
  public async listSections<
    TContent extends Record<string, unknown> = Record<string, unknown>,
  >(
    params?: ListSectionsParams,
    options?: RequestOptions,
  ): Promise<ConditionalResult<SiteSection<TContent>[]>> {
    const status = params?.status ?? 'PUBLISHED';
    return this.http.requestConditional<SiteSection<TContent>[]>({
      service: 'content',
      method: 'GET',
      path: '/v1/sections',
      query: { status },
      options,
    });
  }

  /**
   * Retrieves a single published section by its kebab-case `section_key` (`GET /v1/sections/by-key/{key}`).
   *
   * Supports conditional requests via `options.ifNoneMatch` (`ETag` / `304 Not Modified`).
   */
  public async getSectionByKey<
    TContent extends Record<string, unknown> = Record<string, unknown>,
  >(
    key: string,
    options?: RequestOptions,
  ): Promise<ConditionalResult<SiteSection<TContent>>> {
    const encodedKey = encodePathSegment(key, 'key');
    return this.http.requestConditional<SiteSection<TContent>>({
      service: 'content',
      method: 'GET',
      path: `/v1/sections/by-key/${encodedKey}`,
      options,
    });
  }

  /**
   * Searches articles using dynamic `Criteria` (`POST /v1/articles/search`).
   */
  public async searchArticles(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<Article>> {
    return this.http.requestPaginated<Article>({
      service: 'content',
      method: 'POST',
      path: '/v1/articles/search',
      body: resolveCriteria(input),
      options,
    });
  }

  /**
   * Convenience helper over `POST /v1/articles/search` for listing published articles with pagination.
   */
  public async listArticles(
    params?: ListArticlesParams,
    options?: RequestOptions,
  ): Promise<PaginatedResult<Article>> {
    let builder = CriteriaBuilder.create().eq('status', params?.status ?? 'PUBLISHED');

    if (params?.categoryId) {
      builder = builder.eq('category_id', params.categoryId);
    }

    if (params?.orderBy && params.orderBy.length > 0) {
      for (const directive of params.orderBy) {
        builder = builder.orderBy(directive.field, directive.direction);
      }
    } else {
      builder = builder.orderBy('published_at', 'desc');
    }

    if (params?.page !== undefined) {
      builder = builder.page(params.page);
    }
    if (params?.limit !== undefined) {
      builder = builder.limit(params.limit);
    }

    return this.searchArticles(builder, options);
  }

  /**
   * Retrieves an article by slug (`GET /v1/articles/by-slug/{slug}`).
   *
   * Supports conditional requests via `options.ifNoneMatch` (`ETag` / `304 Not Modified`).
   */
  public async getArticleBySlug(
    slug: string,
    options?: RequestOptions,
  ): Promise<ConditionalResult<Article>> {
    const encodedSlug = encodePathSegment(slug, 'slug');
    return this.http.requestConditional<Article>({
      service: 'content',
      method: 'GET',
      path: `/v1/articles/by-slug/${encodedSlug}`,
      options,
    });
  }

  /**
   * Resolves a draft article using a temporary HS256 preview token (`GET /v1/articles/preview?token=...`).
   *
   * Public endpoint: omits `X-Api-Key` / `Authorization` headers and never uses conditional ETag headers.
   */
  public async getArticlePreview(
    token: string,
    options?: Omit<RequestOptions, 'ifNoneMatch'>,
  ): Promise<PreviewArticle> {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      throw new IkedaValidationError('Preview token cannot be empty', {
        field: 'token',
        code: 'INVALID_PARAM',
      });
    }
    const result = await this.http.requestData<PreviewArticle>({
      service: 'content',
      method: 'GET',
      path: '/v1/articles/preview',
      query: { token: trimmed },
      options,
      skipAuth: true,
    });
    return result.data;
  }

  /**
   * Lists editorial categories for the active tenant (`GET /v1/categories`).
   */
  public async listCategories(options?: RequestOptions): Promise<ContentCategory[]> {
    const result = await this.http.requestData<ContentCategory[]>({
      service: 'content',
      method: 'GET',
      path: '/v1/categories',
      options,
    });
    return result.data;
  }

  /**
   * Lists editorial tags for the active tenant (`GET /v1/tags`).
   */
  public async listTags(options?: RequestOptions): Promise<ContentTag[]> {
    const result = await this.http.requestData<ContentTag[]>({
      service: 'content',
      method: 'GET',
      path: '/v1/tags',
      options,
    });
    return result.data;
  }
}
