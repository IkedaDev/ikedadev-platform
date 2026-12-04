import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import { IkedaValidationError } from '../errors.js';
import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';
import type { CatalogCategory, CatalogItem } from '../types/catalog.js';
import type { Criteria, PaginatedResult, RequestOptions } from '../types/core.js';

const MAX_BATCH_IDS = 100;

export class CatalogModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Lists catalog categories for the active tenant (`GET /v1/categories`).
   */
  public async listCategories(options?: RequestOptions): Promise<CatalogCategory[]> {
    const result = await this.http.requestData<CatalogCategory[]>({
      service: 'catalog',
      method: 'GET',
      path: '/v1/categories',
      options,
    });
    return result.data;
  }

  /**
   * Searches catalog items (`SERVICE`, `PRODUCT`, `BUNDLE`) using dynamic `Criteria` (`POST /v1/items/search`).
   */
  public async searchItems(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<CatalogItem>> {
    return this.http.requestPaginated<CatalogItem>({
      service: 'catalog',
      method: 'POST',
      path: '/v1/items/search',
      body: resolveCriteria(input),
      options,
    });
  }

  /**
   * Retrieves a single catalog item by UUID, hydrated with active variants (`GET /v1/items/{id}`).
   */
  public async getItemById(id: string, options?: RequestOptions): Promise<CatalogItem> {
    const validId = assertUuid(id, 'id');
    const result = await this.http.requestData<CatalogItem>({
      service: 'catalog',
      method: 'GET',
      path: `/v1/items/${encodePathSegment(validId, 'id')}`,
      options,
    });
    return result.data;
  }

  /**
   * Batch-fetches up to 100 catalog items by UUID in a single query (`POST /v1/items/batch`).
   */
  public async getItemsBatch(
    ids: readonly string[],
    options?: RequestOptions,
  ): Promise<CatalogItem[]> {
    if (ids.length === 0) {
      return [];
    }
    if (ids.length > MAX_BATCH_IDS) {
      throw new IkedaValidationError(
        `getItemsBatch supports at most ${MAX_BATCH_IDS} IDs (received ${ids.length})`,
        { field: 'ids', code: 'BATCH_LIMIT_EXCEEDED' },
      );
    }

    const validatedIds = ids.map((id, idx) => assertUuid(id, `ids[${idx}]`));
    const result = await this.http.requestData<CatalogItem[]>({
      service: 'catalog',
      method: 'POST',
      path: '/v1/items/batch',
      body: { ids: validatedIds },
      options,
    });
    return result.data;
  }
}
