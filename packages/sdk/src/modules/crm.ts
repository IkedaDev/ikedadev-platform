import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import type { HttpClient } from '../http.js';
import type { Criteria, PaginatedResult, RequestOptions } from '../types/core.js';
import type { CreateCrmClientPayload, CrmClient } from '../types/crm.js';

export class CrmModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Searches CRM clients using dynamic `Criteria` (`POST /v1/clients/search`).
   */
  public async searchClients(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<CrmClient>> {
    return this.http.requestPaginated<CrmClient>({
      service: 'crm',
      method: 'POST',
      path: '/v1/clients/search',
      body: resolveCriteria(input),
      options,
    });
  }

  /**
   * Creates a new CRM client (`POST /v1/clients`).
   */
  public async createClient(
    payload: CreateCrmClientPayload,
    options?: RequestOptions,
  ): Promise<CrmClient> {
    const result = await this.http.requestData<CrmClient>({
      service: 'crm',
      method: 'POST',
      path: '/v1/clients',
      body: payload,
      options,
    });
    return result.data;
  }
}
