export type EmailProviderType = 'RESEND' | 'POSTMARK' | 'SMTP' | (string & {});

export type NotificationScope = 'TENANT' | 'PLATFORM';

export type NotificationChannel = 'EMAIL';

export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export interface SendEmailPayload {
  /** Primary recipients (1..50 valid email addresses). */
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string;
  /** Direct subject (required if `template_key` is omitted). */
  subject?: string;
  /** Direct HTML body (at least `html` or `text` required when `template_key` is omitted). */
  html?: string;
  /** Direct plain-text body. */
  text?: string;
  /** Optional reusable template key stored in `email_templates`. */
  template_key?: string;
  /** Variables interpolated into `{{key}}` placeholders when `template_key` is used. */
  variables?: Record<string, unknown>;
  /** Optional idempotency key (can also be provided via `options.idempotencyKey`). */
  idempotency_key?: string;
  /** Arbitrary domain-agnostic metadata stored as JSONB. */
  metadata?: Record<string, unknown>;
}

export interface EmailDelivery {
  id: string;
  tenant_id: string;
  scope: NotificationScope;
  channel: NotificationChannel;
  target_tenant_id: string | null;
  provider: EmailProviderType;
  from_email: string;
  to_emails: string[];
  cc_emails: string[];
  bcc_emails: string[];
  reply_to: string | null;
  subject: string;
  template_key: string | null;
  status: DeliveryStatus;
  provider_message_id: string | null;
  error_message: string | null;
  idempotency_key: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  sent_at: string | null;
}
