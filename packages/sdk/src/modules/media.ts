import type { HttpClient } from '../http.js';
import type { PaginatedResult, RequestOptions } from '../types/core.js';
import type { ListMediaParams, MediaAsset } from '../types/media.js';

export class MediaModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Lists media assets for the active tenant (`GET /v1/media`).
   */
  public async listMedia(
    params?: ListMediaParams,
    options?: RequestOptions,
  ): Promise<PaginatedResult<MediaAsset>> {
    return this.http.requestPaginated<MediaAsset>({
      service: 'media',
      method: 'GET',
      path: '/v1/media',
      query: {
        context: params?.context,
        page: params?.page,
        page_size: params?.pageSize,
      },
      options,
    });
  }
}
