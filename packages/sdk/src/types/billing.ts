export type GatewayProvider = 'MERCADOPAGO' | 'MANUAL' | (string & {});

export type GatewayEnvironment = 'SANDBOX' | 'PRODUCTION';

export type PaymentSource = 'GATEWAY' | 'MANUAL' | 'VOUCHER' | 'GIFTCARD' | 'CREDIT';

export type InvoiceStatus =
  | 'DRAFT'
  | 'OPEN'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'VOID'
  | 'UNCOLLECTIBLE'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type PaymentTransactionStatus =
  | 'PENDING'
  | 'AUTHORIZED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELED'
  | 'REFUNDED'
  | 'CHARGEBACK';

export type RefundStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface InvoiceItem {
  id: string;
  tenant_id: string;
  invoice_id: string;
  source_item_id: string | null;
  source_variant_id: string | null;
  applied_offer_id: string | null;
  description_snapshot: string;
  sku_snapshot: string | null;
  quantity: number;
  unit_price_snapshot: number;
  discount_amount_snapshot: number;
  tax_rate_bps: number;
  tax_included: boolean;
  line_subtotal: number;
  line_tax: number;
  line_total: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Invoice {
  id: string;
  tenant_id: string;
  invoice_number: string;
  client_id: string | null;
  subscription_id: string | null;
  platform_subscription_id: string | null;
  booking_id: string | null;
  status: InvoiceStatus;
  currency: string;
  minor_unit_decimals: number;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total_amount: number;
  amount_paid: number;
  amount_refunded: number;
  due_at: string | null;
  paid_at: string | null;
  voided_at: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  items: InvoiceItem[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InvoiceItemInput {
  source_item_id?: string | null;
  source_variant_id?: string | null;
  applied_offer_id?: string | null;
  description_snapshot: string;
  sku_snapshot?: string | null;
  quantity: number;
  unit_price_snapshot: number;
  discount_amount_snapshot?: number;
  tax_rate_bps?: number;
  tax_included?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CreateInvoicePayload {
  client_id?: string | null;
  subscription_id?: string | null;
  booking_id?: string | null;
  currency?: string;
  status?: 'DRAFT' | 'OPEN';
  due_at?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
  items: InvoiceItemInput[];
}

export interface PaymentTransaction {
  id: string;
  tenant_id: string;
  invoice_id: string;
  gateway_provider: GatewayProvider;
  payment_source: PaymentSource;
  external_payment_id: string | null;
  external_preference_id: string | null;
  checkout_url: string | null;
  status: PaymentTransactionStatus;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  payment_method_type: string | null;
  reference: string | null;
  failure_code: string | null;
  failure_message: string | null;
  raw_provider_payload: Record<string, unknown>;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateCheckoutPayload {
  provider?: GatewayProvider;
  environment?: GatewayEnvironment;
  /** Optional partial payment amount in integer minor units (defaults to remaining balance). */
  amount?: number;
  payment_source?: PaymentSource;
  reference?: string;
  payer_email?: string;
  notification_url?: string;
  success_url?: string;
  failure_url?: string;
  pending_url?: string;
  payment_method_type?: string;
}

export interface CurrencyBillingSummary {
  currency: string;
  minor_unit_decimals: number;
  collected_in_period: number;
  pending_amount: number;
  overdue_amount: number;
  open_invoices_count: number;
  partially_paid_invoices_count: number;
  paid_invoices_count: number;
  overdue_invoices_count: number;
  active_subscriptions_count: number;
  past_due_subscriptions_count: number;
}

export interface BillingSummary {
  period: string;
  period_start: string;
  period_end: string;
  currencies: CurrencyBillingSummary[];
}

export interface GetBillingSummaryParams {
  /** Calendar month in `YYYY-MM` format (defaults to current UTC month on server). */
  period?: string;
}

export type BillingInterval = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'PAUSED'
  | 'CANCELED'
  | 'EXPIRED';

export interface SubscriptionPlan {
  id: string;
  tenant_id: string;
  catalog_item_id: string | null;
  code: string;
  name: string;
  description: string | null;
  billing_interval: BillingInterval;
  interval_count: number;
  trial_days: number;
  grace_period_days: number;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Subscription {
  id: string;
  tenant_id: string;
  subscription_code: string;
  plan_id: string;
  client_id: string;
  gateway_provider: GatewayProvider;
  external_subscription_id: string | null;
  status: SubscriptionStatus;
  amount_snapshot: number;
  discount_amount_snapshot: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  applied_offer_id: string | null;
  current_period_start: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
  paused_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
