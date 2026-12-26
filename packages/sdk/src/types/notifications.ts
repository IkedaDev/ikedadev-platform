export type EmailProviderType = 'RESEND' | 'POSTMARK' | 'SMTP' | (string & {});

export type NotificationScope = 'TENANT' | 'PLATFORM';

export type NotificationChannel = 'EMAIL';

export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

/**
 * Reserved platform system email template keys (`services/notifications-api/src/domain/system_templates.rs`).
 *
 * Resolved in two levels on the server: `Tenant Override -> Platform Default`.
 */
export const SYSTEM_EMAIL_TEMPLATE_KEYS = {
  AUTH_CUSTOMER_WELCOME: 'auth.customer.welcome',
  AUTH_CUSTOMER_VERIFY_EMAIL: 'auth.customer.verify_email',
  AUTH_CUSTOMER_LOGIN_OTP: 'auth.customer.login_otp',
  AUTH_CUSTOMER_RESET_PASSWORD: 'auth.customer.reset_password',
  BILLING_RECEIPT: 'billing.receipt',
} as const;

/**
 * Union of reserved platform system email template keys.
 */
export type SystemEmailTemplateKey =
  (typeof SYSTEM_EMAIL_TEMPLATE_KEYS)[keyof typeof SYSTEM_EMAIL_TEMPLATE_KEYS];

/**
 * Strongly-typed placeholder variables for each reserved system email template.
 * Additional custom keys are allowed via index signature for tenant overrides.
 */
export interface SystemEmailTemplateVariablesMap {
  'auth.customer.welcome': {
    customer_name: string;
    tenant_name: string;
    login_url?: string;
    support_email?: string;
    [key: string]: unknown;
  };
  'auth.customer.verify_email': {
    verify_url: string;
    customer_name?: string;
    tenant_name?: string;
    expires_in_minutes?: string | number;
    [key: string]: unknown;
  };
  'auth.customer.login_otp': {
    otp_code: string;
    customer_name?: string;
    tenant_name?: string;
    expires_in_minutes?: string | number;
    [key: string]: unknown;
  };
  'auth.customer.reset_password': {
    reset_url: string;
    customer_name?: string;
    tenant_name?: string;
    expires_in_minutes?: string | number;
    [key: string]: unknown;
  };
  'billing.receipt': {
    receipt_number: string;
    amount_formatted: string;
    tenant_name: string;
    customer_name?: string;
    paid_at?: string;
    receipt_url?: string;
    [key: string]: unknown;
  };
}

/**
 * Shared envelope fields accepted by `POST /v1/email/send` in both template and direct modes.
 */
export interface SendEmailBasePayload {
  /** Primary recipients (1..50 valid email addresses). */
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string;
  /** Optional idempotency key (also propagated to `Idempotency-Key` header if `options.idempotencyKey` is omitted). */
  idempotency_key?: string;
  /** Arbitrary domain-agnostic metadata stored as JSONB. */
  metadata?: Record<string, unknown>;
}

/**
 * Strongly-typed template email payload for a reserved platform system template key.
 */
export type SendSystemTemplateEmailPayload<
  K extends SystemEmailTemplateKey = SystemEmailTemplateKey,
> = {
  [P in K]: SendEmailBasePayload & {
    /** Reserved platform system template key (resolved `Tenant Override -> Platform Default`). */
    template_key: P;
    /** Typed variables interpolated into `{{key}}` placeholders for this system template. */
    variables?: SystemEmailTemplateVariablesMap[P];
    subject?: never;
    html?: never;
    text?: never;
  };
}[K];

/**
 * Template-based email payload supporting both reserved system keys (with typed variables)
 * and custom tenant keys stored in `email_templates`.
 */
export type SendTemplateEmailPayload<
  K extends SystemEmailTemplateKey | (string & {}) = SystemEmailTemplateKey | (string & {}),
> = K extends SystemEmailTemplateKey
  ? SendSystemTemplateEmailPayload<K>
  : SendEmailBasePayload & {
      /** Reusable template key stored in `email_templates` (or a reserved system key). */
      template_key: K;
      /** Variables interpolated into `{{key}}` placeholders when `template_key` is used. */
      variables?: Record<string, unknown>;
      subject?: never;
      html?: never;
      text?: never;
    };

/**
 * Direct / freeform email payload (`subject` plus at least `html` or `text`).
 */
export type SendDirectEmailPayload = SendEmailBasePayload & {
  template_key?: never;
  variables?: never;
  /** Direct subject (required when `template_key` is omitted). */
  subject: string;
} & (
    | {
        /** Direct HTML body. */
        html: string;
        /** Direct plain-text body. */
        text?: string;
      }
    | {
        /** Direct HTML body. */
        html?: string;
        /** Direct plain-text body. */
        text: string;
      }
  );

/**
 * Discriminated payload for `POST /v1/email/send` supporting either:
 * - Template mode (`template_key` + optional `variables`), or
 * - Direct mode (`subject` + `html` and/or `text`).
 */
export type SendEmailPayload = SendTemplateEmailPayload | SendDirectEmailPayload;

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
