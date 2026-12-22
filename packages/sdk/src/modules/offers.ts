import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import { IkedaValidationError, isModuleDisabledError } from '../errors.js';
import { assertUuid, encodePathSegment, type HttpClient } from '../http.js';
import type { Criteria, PaginatedResult, RequestOptions } from '../types/core.js';
import type {
  ActiveOffersConditionalResult,
  ActiveOffersRequestOptions,
  EvaluateOffersInput,
  ListOfferRedemptionsParams,
  Offer,
  OfferEvaluationResult,
  OfferRedemption,
  PublicActiveOffer,
  RedeemOffersInput,
  RedeemOffersOptions,
  RedeemOffersResult,
} from '../types/offers.js';

const MAX_IDEMPOTENCY_KEY_LEN = 255;

export class OffersModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Lists public automatic promotions currently valid for storefronts (`GET /v1/offers/active`).
   *
   * Supports HTTP conditional caching (`If-None-Match` / `ETag` / `304 Not Modified`)
   * and optional graceful degradation when the tenant's `offers` module is disabled.
   */
  public async getActiveOffers(
    options?: ActiveOffersRequestOptions,
  ): Promise<ActiveOffersConditionalResult> {
    const ifNoneMatch = options?.ifNoneMatch ?? options?.etag;
    const reqOptions: RequestOptions = {
      ...options,
      ifNoneMatch,
    };

    try {
      return await this.http.requestConditional<PublicActiveOffer[]>({
        service: 'offers',
        method: 'GET',
        path: '/v1/offers/active',
        options: reqOptions,
      });
    } catch (err) {
      if (options?.onModuleDisabled === 'return-empty' && isModuleDisabledError(err)) {
        return {
          notModified: false,
          data: [],
          moduleDisabled: true,
          requestId: err.requestId,
        };
      }
      throw err;
    }
  }

  /**
   * Pure cart discount evaluation (`POST /v1/offers/evaluate`). No database writes.
   */
  public async evaluate(
    input: EvaluateOffersInput,
    options?: RequestOptions,
  ): Promise<OfferEvaluationResult> {
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new IkedaValidationError('input.lines must contain at least one line item', {
        field: 'lines',
        code: 'EMPTY_LINES',
      });
    }

    const result = await this.http.requestData<OfferEvaluationResult>({
      service: 'offers',
      method: 'POST',
      path: '/v1/offers/evaluate',
      body: input,
      options,
    });
    return result.data;
  }

  /**
   * Transactional offer redemption (`POST /v1/offers/redeem`).
   *
   * Requires a non-empty `options.idempotencyKey` (`1..=255` characters) sent as `Idempotency-Key`.
   */
  public async redeem(
    input: RedeemOffersInput,
    options: RedeemOffersOptions,
  ): Promise<RedeemOffersResult> {
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new IkedaValidationError('input.lines must contain at least one line item', {
        field: 'lines',
        code: 'EMPTY_LINES',
      });
    }

    const trimmedKey =
      typeof options?.idempotencyKey === 'string' ? options.idempotencyKey.trim() : '';
    if (trimmedKey.length === 0 || trimmedKey.length > MAX_IDEMPOTENCY_KEY_LEN) {
      throw new IkedaValidationError(
        `options.idempotencyKey is required and must be between 1 and ${MAX_IDEMPOTENCY_KEY_LEN} characters`,
        {
          field: 'idempotencyKey',
          code: 'INVALID_IDEMPOTENCY_KEY',
        },
      );
    }

    const result = await this.http.requestData<RedeemOffersResult>({
      service: 'offers',
      method: 'POST',
      path: '/v1/offers/redeem',
      body: input,
      options: {
        ...options,
        idempotencyKey: trimmedKey,
      },
    });
    return result.data;
  }

  /**
   * Reverses an `APPLIED` redemption (`POST /v1/offers/redemptions/{id}/reverse`),
   * freeing quota without deleting ledger history.
   */
  public async reverseRedemption(
    redemptionId: string,
    options?: RequestOptions,
  ): Promise<OfferRedemption> {
    const validId = assertUuid(redemptionId, 'redemptionId');
    const result = await this.http.requestData<OfferRedemption>({
      service: 'offers',
      method: 'POST',
      path: `/v1/offers/redemptions/${encodePathSegment(validId, 'redemptionId')}/reverse`,
      options,
    });
    return result.data;
  }

  /**
   * Retrieves a single offer by UUID (`GET /v1/offers/{id}`).
   */
  public async getById(id: string, options?: RequestOptions): Promise<Offer> {
    const validId = assertUuid(id, 'id');
    const result = await this.http.requestData<Offer>({
      service: 'offers',
      method: 'GET',
      path: `/v1/offers/${encodePathSegment(validId, 'id')}`,
      options,
    });
    return result.data;
  }

  /**
   * Searches tenant offers using dynamic `Criteria` (`POST /v1/offers/search`).
   */
  public async search(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<Offer>> {
    return this.http.requestPaginated<Offer>({
      service: 'offers',
      method: 'POST',
      path: '/v1/offers/search',
      body: resolveCriteria(input),
      options,
    });
  }

  /**
   * Lists paginated redemptions for a given offer (`GET /v1/offers/{id}/redemptions`).
   */
  public async listRedemptions(
    offerId: string,
    params?: ListOfferRedemptionsParams,
    options?: RequestOptions,
  ): Promise<PaginatedResult<OfferRedemption>> {
    const validId = assertUuid(offerId, 'offerId');
    return this.http.requestPaginated<OfferRedemption>({
      service: 'offers',
      method: 'GET',
      path: `/v1/offers/${encodePathSegment(validId, 'offerId')}/redemptions`,
      query: {
        page: params?.page,
        limit: params?.limit,
      },
      options,
    });
  }
}
