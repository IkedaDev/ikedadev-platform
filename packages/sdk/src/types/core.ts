/**
 * Canonical IkedaDev Platform service identifiers.
 *
 * Implements modules for `content`, `catalog`, `identity`, and `events`.
 * Remaining service names are reserved in the routing map.
 */
export type IkedaServiceName =
  | 'identity'
  | 'content'
  | 'catalog'
  | 'crm'
  | 'events'
  | 'bookings'
  | 'media'
  | 'billing'
  | 'notifications'
  | 'telemetry'
  | 'offers'
  | 'inventory';

/**
 * Verified mount prefixes in `services/ikeda-monolith/src/lib.rs`.
 */
export const MONOLITH_SERVICE_PREFIXES: Readonly<Record<IkedaServiceName, string>> = {
  identity: '/identity',
  content: '/content',
  catalog: '/catalog',
  crm: '/crm',
  events: '/events',
  bookings: '/bookings',
  media: '/media',
  billing: '/billing',
  notifications: '/notifications',
  telemetry: '/telemetry',
  offers: '/offers',
  inventory: '/inventory',
};

/**
 * Standard single-resource response envelope from `crates/ikeda-core/src/response/api_response.rs`.
 */
export interface ApiResponse<T> {
  success: boolean;
  code?: string;
  message?: string;
  data?: T;
  timestamp: string;
}

/**
 * Standard pagination metadata from `crates/ikeda-core/src/response/api_response.rs`.
 */
export interface PaginationMeta {
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
  has_next_page: boolean;
  has_prev_page: boolean;
}

/**
 * Standard paginated collection envelope from `crates/ikeda-core/src/response/api_response.rs`.
 */
export interface PaginatedApiResponse<T> {
  success: boolean;
  message?: string;
  data: T[];
  pagination: PaginationMeta;
  timestamp: string;
}

/**
 * Granular field-level validation error returned in `422 Unprocessable Entity` responses.
 */
export interface ValidationErrorDetail {
  field: string;
  message: string;
  code?: string;
}

/**
 * Standard error body emitted by `crates/ikeda-core/src/error/app_error.rs`.
 */
export interface AppErrorBody {
  success: false;
  code?: string;
  message?: string;
  data: ValidationErrorDetail[] | Record<string, unknown> | null;
  timestamp: string;
}

/**
 * Supported Criteria filter operators from `crates/ikeda-core/src/criteria/operator.rs`.
 */
export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'in'
  | 'notIn'
  | 'isNull'
  | 'isNotNull';

/**
 * Atomic filter condition from `crates/ikeda-core/src/criteria/filter.rs`.
 */
export interface FilterCondition {
  field: string;
  operator: FilterOperator;
  value?: unknown;
}

/**
 * Recursive AND / OR filter group from `crates/ikeda-core/src/criteria/filter.rs`.
 */
export type FilterGroup =
  | { and: FilterRule[] }
  | { or: FilterRule[] };

/**
 * Either an atomic condition or a nested filter group.
 */
export type FilterRule = FilterCondition | FilterGroup;

/**
 * Sorting direction from `crates/ikeda-core/src/criteria/order.rs`.
 */
export type OrderDirection = 'asc' | 'desc';

/**
 * Ordering directive from `crates/ikeda-core/src/criteria/order.rs`.
 */
export interface OrderBy {
  field: string;
  direction: OrderDirection;
}

/**
 * Request pagination parameters from `crates/ikeda-core/src/criteria/pagination.rs`.
 */
export interface Pagination {
  page: number;
  limit: number;
}

/**
 * Aggregate dynamic query criteria from `crates/ikeda-core/src/criteria/filter.rs`.
 */
export interface Criteria {
  filter?: FilterGroup;
  orderBy?: OrderBy[];
  pagination?: Pagination;
}

/**
 * Per-request execution options.
 */
export interface RequestOptions {
  /** External AbortSignal for caller-controlled cancellation. */
  signal?: AbortSignal;
  /** Per-call timeout override in milliseconds. */
  timeoutMs?: number;
  /** Correlation ID propagated via `X-Request-Id`. */
  requestId?: string;
  /**
   * Idempotency key propagated via `Idempotency-Key`.
   * Enables safe retries on otherwise non-idempotent HTTP methods (`POST`, `PATCH`, `DELETE`).
   */
  idempotencyKey?: string;
  /** Conditional request ETag propagated via `If-None-Match`. */
  ifNoneMatch?: string;
}

/**
 * Unwrapped paginated result returned by SDK search/list methods.
 */
export interface PaginatedResult<T> {
  data: T[];
  pagination: PaginationMeta;
  requestId?: string;
}

/**
 * Result returned by endpoints that support HTTP conditional caching (`ETag` / `304 Not Modified`).
 */
export type ConditionalResult<T> =
  | {
      notModified: false;
      data: T;
      etag?: string;
      cacheControl?: string;
      requestId?: string;
    }
  | {
      notModified: true;
      data: undefined;
      etag?: string;
      cacheControl?: string;
      requestId?: string;
    };
