export type GatewayProvider =
  | 'MERCADOPAGO'
  | 'TRANSBANK'
  | 'KHIPU'
  | 'PAYPAL'
  | 'STRIPE'
  | 'MANUAL';

export type GatewayEnvironment = 'SANDBOX' | 'PRODUCTION';
export type BillingInterval = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'PAUSED'
  | 'CANCELED'
  | 'EXPIRED';

export type PlatformSubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'SUSPENDED'
  | 'CANCELED';

export type InvoiceStatus =
  | 'DRAFT'
  | 'OPEN'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'VOID'
  | 'UNCOLLECTIBLE'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type PaymentSource = 'GATEWAY' | 'MANUAL' | 'VOUCHER' | 'GIFTCARD' | 'CREDIT';

export type PaymentTransactionStatus =
  | 'PENDING'
  | 'AUTHORIZED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELED'
  | 'REFUNDED'
  | 'CHARGEBACK';

export type RefundStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type PlatformBillingWebhookEvent =
  | 'platform.subscription.expiring_soon'
  | 'platform.subscription.past_due'
  | 'platform.subscription.suspended'
  | 'platform.subscription.canceled'
  | 'platform.subscription.reactivated';

export interface PaymentGatewayPublicView {
  id: string;
  tenant_id: string;
  provider: GatewayProvider;
  display_name: string;
  environment: GatewayEnvironment;
  supported_currencies: string[];
  has_credentials: boolean;
  has_webhook_secret: boolean;
  is_active: boolean;
  is_default: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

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

export interface CustomerSubscription {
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

export interface SubscriptionLifecycleEvent {
  event_type: string;
  tenant_id: string;
  subscription_id: string;
  client_id: string | null;
  status: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
}

export interface ProcessDueResult {
  evaluated: number;
  moved_to_past_due: number;
  moved_to_expired: number;
  moved_to_canceled: number;
  notifications: SubscriptionLifecycleEvent[];
}

export type PlatformBillingMode = 'INVOICE' | 'AUTO_RECURRING';

export interface PlatformSubscription {
  id: string;
  tenant_id: string;
  plan_code: string;
  plan_name: string;
  status: PlatformSubscriptionStatus;
  billing_mode: PlatformBillingMode;
  billing_interval: BillingInterval;
  interval_count: number;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  tax_rate_bps: number;
  tax_included: boolean;
  gateway_provider: GatewayProvider;
  external_subscription_id: string | null;
  external_subscription_status: string | null;
  current_period_start: string;
  current_period_end: string;
  grace_period_ends_at: string | null;
  entitlements_snapshot: Record<string, unknown>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface PlatformCheckoutGatewayOption {
  provider: GatewayProvider;
  display_name: string;
  environment: GatewayEnvironment | null;
  supported_currencies: string[];
  is_default: boolean;
  requires_checkout_url: boolean;
  supports_auto_recurring: boolean;
}

export interface PlatformSubscriptionCheckoutResult {
  subscription: PlatformSubscription;
  invoice: Invoice;
  transaction: PaymentTransaction;
}

export interface PlatformRecurringSetupResult {
  subscription: PlatformSubscription;
  external_subscription_id: string;
  checkout_url: string | null;
  status: string;
}

export interface PlatformBillingOverviewItem {
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  tenant_status: 'ACTIVE' | 'SUSPENDED' | string;
  subscription: PlatformSubscription | null;
  is_expiring_soon: boolean;
}

export interface PlatformBillingInvoiceItem extends Invoice {
  target_tenant_id: string | null;
  target_tenant_name: string | null;
  target_tenant_slug: string | null;
}

export interface PlatformBillingOverview {
  summary: {
    total_tenants: number;
    active: number;
    trialing: number;
    expiring_soon: number;
    past_due: number;
    suspended: number;
    canceled: number;
    unassigned: number;
    auto_recurring?: number;
  };
  items: PlatformBillingOverviewItem[];
  invoices: PlatformBillingInvoiceItem[];
}

export interface MyPlanResponse {
  subscription: PlatformSubscription | null;
  invoices: Invoice[];
  gateways: PlatformCheckoutGatewayOption[];
}

export interface PlatformBillingWebhook {
  id: string;
  tenant_id: string;
  name: string;
  target_url: string;
  has_signing_secret: boolean;
  events: string[];
  is_active: boolean;
  last_triggered_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlatformBillingWebhookTestResult {
  ok: boolean;
  status_code: number;
  event: string;
  error: string | null;
}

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

export interface PaymentTransaction {
  id: string;
  tenant_id: string;
  invoice_id: string;
  gateway_provider: GatewayProvider;
  payment_source?: PaymentSource;
  external_payment_id: string | null;
  external_preference_id: string | null;
  checkout_url: string | null;
  status: PaymentTransactionStatus;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  payment_method_type: string | null;
  reference?: string | null;
  failure_code: string | null;
  failure_message: string | null;
  raw_provider_payload: Record<string, unknown>;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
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

export interface PaymentRefund {
  id: string;
  tenant_id: string;
  payment_transaction_id: string;
  external_refund_id: string | null;
  amount: number;
  currency: string;
  minor_unit_decimals: number;
  reason: string | null;
  status: RefundStatus;
  created_at: string;
}
