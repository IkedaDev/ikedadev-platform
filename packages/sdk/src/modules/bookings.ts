import { resolveCriteria, type CriteriaBuilder } from '../criteria.js';
import { assertUuid, type HttpClient } from '../http.js';
import type { Booking, CreateBookingPayload } from '../types/bookings.js';
import type { Criteria, PaginatedResult, RequestOptions } from '../types/core.js';

export class BookingsModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Creates a booking (`POST /v1/bookings`).
   * Pass `options.idempotencyKey` to enable safe server-side idempotency (`Idempotency-Key`).
   */
  public async createBooking(
    payload: CreateBookingPayload,
    options?: RequestOptions,
  ): Promise<Booking> {
    const result = await this.http.requestData<Booking>({
      service: 'bookings',
      method: 'POST',
      path: '/v1/bookings',
      body: payload,
      options,
    });
    return result.data;
  }

  /**
   * Retrieves a single booking by UUID (`GET /v1/bookings/{id}`).
   */
  public async getBooking(bookingId: string, options?: RequestOptions): Promise<Booking> {
    const id = assertUuid(bookingId, 'bookingId');
    const result = await this.http.requestData<Booking>({
      service: 'bookings',
      method: 'GET',
      path: `/v1/bookings/${id}`,
      options,
    });
    return result.data;
  }

  /**
   * Searches bookings using dynamic `Criteria` (`POST /v1/bookings/search`).
   */
  public async searchBookings(
    input?: Criteria | CriteriaBuilder,
    options?: RequestOptions,
  ): Promise<PaginatedResult<Booking>> {
    return this.http.requestPaginated<Booking>({
      service: 'bookings',
      method: 'POST',
      path: '/v1/bookings/search',
      body: resolveCriteria(input),
      options,
    });
  }
}
