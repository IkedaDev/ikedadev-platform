import { IkedaValidationError } from '../errors.js';
import type { HttpClient } from '../http.js';
import type { RequestOptions } from '../types/core.js';
import type {
  EmailDelivery,
  SendEmailPayload,
  SendSystemTemplateEmailPayload,
  SystemEmailTemplateKey,
} from '../types/notifications.js';

/**
 * Agnostic tenant notifications module (`services/notifications-api`).
 */
export class NotificationsModule {
  constructor(private readonly http: HttpClient) {}

  /**
   * Sends a tenant email using a reserved platform system template (`POST /v1/email/send`)
   * with strongly-typed placeholder `variables` (`Tenant Override -> Platform Default`).
   */
  public sendEmail<K extends SystemEmailTemplateKey>(
    payload: SendSystemTemplateEmailPayload<K>,
    options?: RequestOptions,
  ): Promise<EmailDelivery>;

  /**
   * Sends a tenant email (`POST /v1/email/send`) in either template mode (`template_key` + `variables?`)
   * or direct mode (`subject` + `html`/`text`).
   * Pass `options.idempotencyKey` (or `payload.idempotency_key`) to guarantee safe idempotent delivery.
   */
  public sendEmail(payload: SendEmailPayload, options?: RequestOptions): Promise<EmailDelivery>;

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

    if ('template_key' in payload && payload.template_key !== undefined) {
      if (typeof payload.template_key !== 'string' || payload.template_key.trim().length === 0) {
        throw new IkedaValidationError('payload.template_key must be a non-empty string', {
          field: 'template_key',
          code: 'EMPTY_TEMPLATE_KEY',
        });
      }
    } else {
      const subject = 'subject' in payload ? payload.subject : undefined;
      const html = 'html' in payload ? payload.html : undefined;
      const text = 'text' in payload ? payload.text : undefined;

      if (typeof subject !== 'string' || subject.trim().length === 0) {
        throw new IkedaValidationError(
          'payload.subject is required when template_key is omitted',
          {
            field: 'subject',
            code: 'MISSING_SUBJECT',
          },
        );
      }

      const hasHtml = typeof html === 'string' && html.trim().length > 0;
      const hasText = typeof text === 'string' && text.trim().length > 0;
      if (!hasHtml && !hasText) {
        throw new IkedaValidationError(
          'At least one of payload.html or payload.text is required when template_key is omitted',
          {
            field: 'html',
            code: 'MISSING_BODY',
          },
        );
      }
    }

    const bodyIdempotencyKey =
      typeof payload.idempotency_key === 'string' && payload.idempotency_key.trim().length > 0
        ? payload.idempotency_key.trim()
        : undefined;
    const effectiveOptions: RequestOptions | undefined =
      options?.idempotencyKey || !bodyIdempotencyKey
        ? options
        : { ...options, idempotencyKey: bodyIdempotencyKey };

    const res = await this.http.requestData<EmailDelivery>({
      service: 'notifications',
      method: 'POST',
      path: '/v1/email/send',
      body: payload,
      options: effectiveOptions,
    });
    return res.data;
  }
}
