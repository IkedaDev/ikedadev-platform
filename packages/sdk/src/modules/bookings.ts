import type { HttpClient } from '../http.js';
import type { Booking, CreateBookingPayload } from '../types/bookings.js';
import type { RequestOptions } from '../types/core.js';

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
}
