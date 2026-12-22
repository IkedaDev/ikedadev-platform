import type { ConditionalResult, RequestOptions } from './core.js';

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

/**
 * Recurring day-of-week local time window `[start, end)` (`"24:00"` allowed only as `end`).
 */
export interface ScheduleWindow {
  /** ISO weekdays: `1` (Monday) through `7` (Sunday). */
  days: number[];
  /** Inclusive start time in `HH:MM` (`00:00..=23:59`). */
  start: string;
  /** Exclusive end time in `HH:MM` (`00:01..=24:00`). */
  end: string;
}

/**
 * Happy Hour / day-specific schedule evaluated in an IANA timezone.
 */
export interface OfferSchedule {
  timezone: string;
  windows: ScheduleWindow[];
}

/**
 * Versioned conditions schema (`conditions_version = 1`).
 */
export interface OfferConditionsV1 {
  schedule?: OfferSchedule;
}

export interface OfferTarget {
  id: string;
  scope_type: TargetScopeType;
  target_id: string | null;
}

/**
 * Full multi-tenant Offer aggregate (`services/offers-api`).
 */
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

/**
 * Public-safe automatic promotion projection returned by `GET /v1/offers/active`.
 * Never exposes private coupons, redemption counts, or customer data.
 */
export interface PublicActiveOffer {
  id: string;
  name: string;
  description: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  currency: string;
  starts_at: string;
  ends_at: string | null;
  min_subtotal_amount: number;
  conditions_version: number;
  conditions: OfferConditionsV1;
  priority: number;
  is_stackable: boolean;
  targets: OfferTarget[];
  updated_at: string;
}

export interface EvaluationLineInput {
  item_id: string;
  variant_id?: string | null;
  category_id?: string | null;
  /** Unit price in minor currency units (`>= 0`). */
  unit_price: number;
  /** Quantity (`> 0`). */
  quantity: number;
  /** 3-letter ISO 4217 currency code. */
  currency: string;
}

export interface EvaluateOffersInput {
  lines: EvaluationLineInput[];
  coupon_code?: string | null;
  client_id?: string | null;
  /** Optional ISO-8601 UTC timestamp for simulating global validity (`starts_at`/`ends_at`). */
  at?: string | null;
  /** Optional ISO-8601 UTC timestamp for evaluating recurring `conditions.schedule`. */
  schedule_at?: string | null;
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
  /** Total discount applied to this line (maps 1:1 to `billing-api.discount_amount_snapshot`). */
  discount_amount: number;
  /** Primary offer applied to this line (maps 1:1 to `billing-api.applied_offer_id`). */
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

export interface RedeemOffersInput {
  lines: EvaluationLineInput[];
  coupon_code?: string | null;
  client_id?: string | null;
  reference_type: RedemptionReferenceType;
  reference_id?: string | null;
  /** Optional ISO-8601 UTC timestamp for evaluating `conditions.schedule` within `[now - 5m, now + 365d]`. */
  schedule_at?: string | null;
  /**
   * Optional price-drift guard: expected total discount in minor currency units (`>= 0`).
   * If different from the re-evaluated discount inside the transaction, the API aborts with
   * `409 Conflict` (`code: 'OFFER_PRICE_CHANGED'`) without consuming quota.
   */
  expected_discount_total?: number;
  /**
   * Optional price-drift guard: expected final cart total in minor currency units (`>= 0`).
   * If different from the re-evaluated final total inside the transaction, the API aborts with
   * `409 Conflict` (`code: 'OFFER_PRICE_CHANGED'`) without consuming quota.
   */
  expected_final_total?: number;
  metadata?: Record<string, unknown>;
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

export interface RedeemOffersResult {
  replayed: boolean;
  redemptions: OfferRedemption[];
}

export interface ActiveOffersRequestOptions extends RequestOptions {
  /** Convenience alias for `ifNoneMatch` (`If-None-Match` header). */
  etag?: string;
  /**
   * Behavior when the tenant does not have the `offers` commercial module enabled (`403 MODULE_DISABLED`):
   * - `'throw'` (default): throws `IkedaApiError` with `code === 'MODULE_DISABLED'`.
   * - `'return-empty'`: resolves cleanly to `{ notModified: false, data: [], moduleDisabled: true }`.
   */
  onModuleDisabled?: 'throw' | 'return-empty';
}

export type ActiveOffersConditionalResult = ConditionalResult<PublicActiveOffer[]> & {
  /** Present and `true` when degraded gracefully via `onModuleDisabled: 'return-empty'`. */
  moduleDisabled?: boolean;
};

export interface RedeemOffersOptions extends Omit<RequestOptions, 'idempotencyKey'> {
  /** Mandatory unique idempotency key (`1..=255` characters), sent as `Idempotency-Key`. */
  idempotencyKey: string;
}

export interface ListOfferRedemptionsParams {
  page?: number;
  limit?: number;
}
