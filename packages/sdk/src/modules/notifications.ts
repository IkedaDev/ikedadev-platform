import { IkedaValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import type { RequestOptions } from '../types/core.js';
import type { EmailDelivery, SendEmailPayload } from '../types/notifications.js';

/**
 * Agnostic tenant notifications module (`services/notifications-api`).
 */
export class NotificationsModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Sends a tenant email (`POST /v1/email/send`).
   * Pass `options.idempotencyKey` (or `payload.idempotency_key`) to guarantee safe idempotent delivery.
   */
  public async sendEmail(
    payload: SendEmailPayload,
    options?: RequestOptions,
  ): Promise<EmailDelivery> {
    if (!Array.isArray(payload.to) || payload.to.length === 0) {
      throw new IkedaValidationError('payload.to must contain at least one recipient email', {
        field: 'to',
        code: 'EMPTY_RECIPIENTS',
      });
    }

    const res = await this.http.requestData<EmailDelivery>({
      service: 'notifications',
      method: 'POST',
      path: '/v1/email/send',
      body: payload,
      options,
    });
    return res.data;
  }
}
