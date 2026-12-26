// Notifications API (Email v1)

export type EmailProviderType = 'RESEND' | 'POSTMARK' | 'SMTP';
export type SmtpTlsMode = 'STARTTLS' | 'TLS' | 'NONE';
export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export interface EmailProviderPublicSettings {
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_tls_mode?: SmtpTlsMode | null;
  smtp_username?: string | null;
  postmark_message_stream?: string | null;
}

export interface EmailProviderConfig {
  id: string;
  tenant_id: string;
  scope: 'PLATFORM' | 'TENANT';
  channel: 'EMAIL';
  provider: EmailProviderType;
  from_email: string;
  from_name: string | null;
  reply_to: string | null;
  config_public: EmailProviderPublicSettings;
  has_credentials: boolean;
  credentials_hint: string | null;
  is_active: boolean;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertEmailProviderConfigPayload {
  provider: EmailProviderType;
  from_email: string;
  from_name?: string | null;
  reply_to?: string | null;
  is_active?: boolean;
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_tls_mode?: SmtpTlsMode | null;
  smtp_username?: string | null;
  postmark_message_stream?: string | null;
  api_key?: string | null;
  server_token?: string | null;
  smtp_password?: string | null;
}

export interface SendEmailPayload {
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string | null;
  subject: string;
  html?: string;
  text?: string;
  target_tenant_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface EmailDelivery {
  id: string;
  tenant_id: string;
  scope: 'PLATFORM' | 'TENANT';
  channel: 'EMAIL';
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

export interface NotifyExpiringPlatformResult {
  days_ahead: number;
  evaluated: number;
  matched: number;
  notified: number;
}

export type TemplateEditorMode = 'SIMPLE' | 'BLOCKS';

export interface ResolvedEmailTemplate {
  id: string | null;
  key: string;
  channel: string;
  name: string;
  description: string | null;
  subject: string;
  html_body: string;
  text_body: string | null;
  is_system: boolean;
  is_customized: boolean;
  is_active: boolean;
  editor_mode: TemplateEditorMode;
  design_json: Record<string, unknown> | null;
  required_variables: string[];
  optional_variables: string[];
  sample_variables: Record<string, string>;
  metadata: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

export interface UpsertEmailTemplatePayload {
  name?: string;
  subject: string;
  html_body: string;
  text_body?: string | null;
  is_active?: boolean;
  editor_mode?: TemplateEditorMode;
  design_json?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

export interface PreviewEmailTemplatePayload {
  template_key?: string;
  subject?: string;
  html_body?: string;
  text_body?: string | null;
  variables?: Record<string, unknown>;
}

export interface TemplatePreviewResult {
  subject: string;
  body_html: string;
  body_text: string;
}

// Offers & Coupons API (offers-api)

export type OfferType = 'PROMOTION' | 'COUPON';
export type DiscountType = 'PERCENTAGE_BPS' | 'FIXED_AMOUNT';
export type TargetScopeType = 'ALL' | 'CATEGORY' | 'ITEM' | 'VARIANT';
export type RedemptionStatus = 'APPLIED' | 'REVERSED';
export type RedemptionReferenceType = 'INVOICE' | 'BOOKING' | 'SUBSCRIPTION' | 'ORDER';

export type CouponStatus =
  | 'APPLIED'
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'EXPIRED'
  | 'NOT_STARTED'
  | 'SCHEDULE_MISMATCH'
  | 'MIN_SUBTOTAL_NOT_MET'
  | 'LIMIT_REACHED'
  | 'CLIENT_REQUIRED'
  | 'NO_ELIGIBLE_ITEMS'
  | 'CURRENCY_MISMATCH'
  | 'NOT_SELECTED';

export interface ScheduleWindow {
  days: number[];
  start: string;
  end: string;
}

export interface OfferSchedule {
  timezone: string;
  windows: ScheduleWindow[];
}

export interface OfferConditionsV1 {
  schedule?: OfferSchedule;
}

export interface OfferTarget {
  id: string;
  scope_type: TargetScopeType;
  target_id: string | null;
}

export interface OfferTargetInput {
  scope_type: TargetScopeType;
  target_id?: string | null;
}

export interface Offer {
  id: string;
  tenant_id: string;
  offer_type: OfferType;
  code: string | null;
  name: string;
  description: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  currency: string;
  starts_at: string;
  ends_at: string | null;
  min_subtotal_amount: number;
  max_redemptions: number | null;
  max_redemptions_per_client: number | null;
  conditions_version: number;
  conditions: OfferConditionsV1;
  priority: number;
  is_stackable: boolean;
  is_public: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  targets: OfferTarget[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateOfferPayload {
  offer_type: OfferType;
  code?: string | null;
  name: string;
  description?: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount?: number | null;
  currency?: string;
  starts_at: string;
  ends_at?: string | null;
  min_subtotal_amount?: number;
  max_redemptions?: number | null;
  max_redemptions_per_client?: number | null;
  conditions_version?: number;
  conditions?: OfferConditionsV1;
  priority?: number;
  is_stackable?: boolean;
  is_public?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
  targets: OfferTargetInput[];
}

export interface UpdateOfferPayload {
  name?: string;
  description?: string | null;
  discount_type?: DiscountType;
  discount_value?: number;
  max_discount_amount?: number | null;
  currency?: string;
  starts_at?: string;
  ends_at?: string | null;
  min_subtotal_amount?: number;
  max_redemptions?: number | null;
  max_redemptions_per_client?: number | null;
  conditions_version?: number;
  conditions?: OfferConditionsV1;
  priority?: number;
  is_stackable?: boolean;
  is_public?: boolean;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
  targets?: OfferTargetInput[];
}

export interface AppliedOfferLineBreakdown {
  offer_id: string;
  offer_type: OfferType;
  name: string;
  code: string | null;
  discount_amount: number;
}

export interface EvaluatedLine {
  line_index: number;
  item_id: string;
  variant_id: string | null;
  category_id: string | null;
  unit_price: number;
  quantity: number;
  line_subtotal: number;
  discount_amount: number;
  applied_offer_id: string | null;
  final_line_total: number;
  applied_offers: AppliedOfferLineBreakdown[];
}

export interface AppliedOfferSummary {
  offer_id: string;
  offer_type: OfferType;
  name: string;
  code: string | null;
  discount_type: DiscountType;
  discount_value: number;
  discount_amount: number;
  priority: number;
  is_stackable: boolean;
}

export interface OfferEvaluationResult {
  currency: string;
  subtotal: number;
  discount_total: number;
  final_total: number;
  evaluated_at: string;
  schedule_at: string;
  coupon_status: CouponStatus | null;
  applied_offers: AppliedOfferSummary[];
  lines: EvaluatedLine[];
}

export interface EvaluateOffersPayload {
  items?: Array<{ item_id: string; variant_id?: string | null; quantity: number }>;
  manual_lines?: Array<{ unit_price: number; quantity: number; currency: string }>;
  coupon_code?: string | null;
  client_id?: string | null;
  at?: string | null;
  schedule_at?: string | null;
}

export interface OfferRedemption {
  id: string;
  tenant_id: string;
  offer_id: string;
  idempotency_key: string;
  client_id: string | null;
  reference_type: RedemptionReferenceType;
  reference_id: string | null;
  currency: string;
  discount_amount_snapshot: number;
  subtotal_snapshot: number;
  coupon_code_snapshot: string | null;
  evaluated_at: string;
  schedule_at: string | null;
  conditions_snapshot: Record<string, unknown>;
  status: RedemptionStatus;
  reversed_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}
