import {
  IkedaApiError,
  IkedaNetworkError,
  IkedaSecurityError,
  IkedaTimeoutError,
  IkedaValidationError,
} from './errors.js';
import {
  MONOLITH_SERVICE_PREFIXES,
  type ApiResponse,
  type AppErrorBody,
  type ConditionalResult,
  type IkedaServiceName,
  type PaginatedApiResponse,
  type PaginatedResult,
  type RequestOptions,
} from './types/core.js';

export type IkedaAuthConfig =
  | { type: 'apiKey'; apiKey: string }
  | { type: 'bearer'; token: string | (() => string | Promise<string>) }
  | { type: 'none' };

export type IkedaRoutingConfig =
  | { mode?: 'monolith'; baseUrl: string }
  | { mode: 'microservices'; urls: Partial<Record<IkedaServiceName, string>> };

export interface IkedaRetryConfig {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface HttpClientConfig {
  routing: IkedaRoutingConfig;
  auth: IkedaAuthConfig;
  timeoutMs?: number;
  retry?: IkedaRetryConfig | false;
  fetch?: typeof globalThis.fetch;
  getServerlessAuthToken?: (audienceUrl: string) => string | Promise<string>;
  defaultHeaders?: Record<string, string>;
}

export interface HttpRequestParams {
  service: IkedaServiceName;
  method: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  options?: RequestOptions;
  /** When true (e.g. public customer auth or signed preview endpoints), omits auth headers completely. */
  skipAuth?: boolean;
  /**
   * Per-request Bearer token override (e.g. end-customer JWT on `/v1/customer-auth/me`).
   * Suppresses the client's configured `X-Api-Key` / default auth and sends exclusively
   * `Authorization: Bearer <token>`, preserving strict header mutual exclusion.
   */
  bearerTokenOverride?: string;
}

export interface ResolvedAuthCredential {
  type: 'apiKey' | 'bearer' | 'none';
  secret?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_DELAY_MS = 250;
const DEFAULT_MAX_DELAY_MS = 5_000;
const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);
const FORBIDDEN_DEFAULT_HEADERS = new Set([
  'x-api-key',
  'authorization',
  'cookie',
  'x-serverless-authorization',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates that `value` is a canonical UUID string before issuing a network call.
 */
export function assertUuid(value: string, fieldName = 'id'): string {
  const trimmed = value.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new IkedaValidationError(
      `Invalid UUID format for '${fieldName}'`,
      { field: fieldName, code: 'INVALID_UUID' },
    );
  }
  return trimmed;
}

/**
 * Validates a non-empty path segment and encodes it safely with `encodeURIComponent`.
 */
export function encodePathSegment(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new IkedaValidationError(
      `Parameter '${fieldName}' cannot be empty`,
      { field: fieldName, code: 'INVALID_PARAM' },
    );
  }
  return encodeURIComponent(trimmed);
}

function isBrowserEnvironment(): boolean {
  return typeof window !== 'undefined' || typeof document !== 'undefined';
}

function normalizeBaseUrl(rawUrl: string, fieldName: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new IkedaValidationError(`${fieldName} cannot be empty`, {
      field: fieldName,
      code: 'INVALID_CONFIG',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new IkedaValidationError(`${fieldName} must be a valid absolute URL`, {
      field: fieldName,
      code: 'INVALID_CONFIG',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new IkedaValidationError(`${fieldName} must use http:// or https://`, {
      field: fieldName,
      code: 'INVALID_CONFIG',
    });
  }
  return trimmed.replace(/\/+$/, '');
}

function validateAuthConfig(auth: IkedaAuthConfig): void {
  if (!auth || typeof auth !== 'object') {
    throw new IkedaValidationError('auth configuration is required', {
      field: 'auth',
      code: 'INVALID_CONFIG',
    });
  }

  // Guard against runtime callers mixing apiKey and bearer token properties
  const raw = auth as Record<string, unknown>;
  if ('apiKey' in raw && raw.apiKey !== undefined && 'token' in raw && raw.token !== undefined) {
    throw new IkedaSecurityError(
      'Cannot configure both apiKey and bearer token simultaneously; choose a single auth mode.',
      'CONFLICTING_AUTH',
    );
  }

  switch (auth.type) {
    case 'apiKey': {
      if (isBrowserEnvironment()) {
        throw new IkedaSecurityError(
          'API key authentication is forbidden in browser environments to prevent credential leakage. Use a BFF or bearer token instead.',
          'API_KEY_IN_BROWSER',
        );
      }
      if (typeof auth.apiKey !== 'string' || auth.apiKey.trim().length === 0) {
        throw new IkedaValidationError('auth.apiKey must be a non-empty string', {
          field: 'auth.apiKey',
          code: 'INVALID_CONFIG',
        });
      }
      break;
    }
    case 'bearer': {
      const validStatic = typeof auth.token === 'string' && auth.token.trim().length > 0;
      const validFn = typeof auth.token === 'function';
      if (!validStatic && !validFn) {
        throw new IkedaValidationError(
          'auth.token must be a non-empty string or a function returning a token',
          { field: 'auth.token', code: 'INVALID_CONFIG' },
        );
      }
      break;
    }
    case 'none':
      break;
    default:
      throw new IkedaValidationError('Invalid auth.type; expected "apiKey", "bearer", or "none"', {
        field: 'auth.type',
        code: 'INVALID_CONFIG',
      });
  }
}

function validateDefaultHeaders(headers?: Record<string, string>): Record<string, string> {
  if (!headers) return {};
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_DEFAULT_HEADERS.has(lower)) {
      throw new IkedaSecurityError(
        `Header '${key}' cannot be set in defaultHeaders; configure credentials via auth or getServerlessAuthToken.`,
        'FORBIDDEN_HEADER',
      );
    }
    clean[key] = value;
  }
  return clean;
}

function parseRetryAfterMs(headerValue: string | null): { delayMs?: number; secs?: number } {
  if (!headerValue) return {};
  const trimmed = headerValue.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return { delayMs: Math.ceil(numeric * 1000), secs: Math.ceil(numeric) };
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = Math.max(0, dateMs - Date.now());
    return { delayMs: delta, secs: Math.ceil(delta / 1000) };
  }
  return {};
}

function computeBackoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  // Full jitter in [exp/2, exp]
  const jitter = exp * (0.5 + Math.random() * 0.5);
  return Math.round(jitter);
}

async function sleep(ms: number, signal?: AbortSignal, requestId?: string): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const makeAbortError = (): IkedaNetworkError =>
      new IkedaNetworkError('Request was aborted by caller', {
        requestId,
        cause: signal?.reason,
      });

    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createCombinedSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; isTimeoutError: (err: unknown) => boolean } {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  let signal: AbortSignal;
  if (!callerSignal) {
    signal = timeoutSignal;
  } else if (typeof AbortSignal.any === 'function') {
    signal = AbortSignal.any([callerSignal, timeoutSignal]);
  } else {
    const fallback = new AbortController();
    const forward = (src: AbortSignal): void => {
      if (!fallback.signal.aborted) fallback.abort(src.reason);
    };
    if (callerSignal.aborted) {
      forward(callerSignal);
    } else if (timeoutSignal.aborted) {
      forward(timeoutSignal);
    } else {
      callerSignal.addEventListener('abort', () => forward(callerSignal), { once: true });
      timeoutSignal.addEventListener('abort', () => forward(timeoutSignal), { once: true });
    }
    signal = fallback.signal;
  }

  return {
    signal,
    isTimeoutError: (err: unknown): boolean => {
      if (timeoutSignal.aborted && !callerSignal?.aborted) {
        return true;
      }
      return err instanceof DOMException && err.name === 'TimeoutError';
    },
  };
}

function inferErrorCode(status: number, body: AppErrorBody | null): string {
  if (typeof body?.code === 'string' && body.code.length > 0) {
    return body.code;
  }
  if (
    body?.data &&
    typeof body.data === 'object' &&
    !Array.isArray(body.data) &&
    typeof body.data.code === 'string' &&
    body.data.code.length > 0
  ) {
    return body.data.code;
  }
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 422:
      return 'VALIDATION_FAILED';
    case 429:
      return 'RATE_LIMITED';
    default:
      return status >= 500 ? 'INTERNAL_SERVER_ERROR' : `HTTP_${status}`;
  }
}

/**
 * Low-level Web Standards HTTP transport with dual routing, security guards,
 * timeouts, safe retries, Cloud Run IAM support, and ETag/304 handling.
 */
export class HttpClient {
  private readonly routing: IkedaRoutingConfig;
  private readonly auth: IkedaAuthConfig;
  private readonly timeoutMs: number;
  private readonly retryConfig: { maxRetries: number; baseDelayMs: number; maxDelayMs: number } | false;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly getServerlessAuthToken?: (audienceUrl: string) => string | Promise<string>;
  private readonly defaultHeaders: Record<string, string>;

  constructor(config: HttpClientConfig) {
    validateAuthConfig(config.auth);
    this.auth = config.auth;

    if (config.routing.mode === 'microservices') {
      const normalizedUrls: Partial<Record<IkedaServiceName, string>> = {};
      for (const [svc, url] of Object.entries(config.routing.urls)) {
        if (url !== undefined) {
          normalizedUrls[svc as IkedaServiceName] = normalizeBaseUrl(url, `routing.urls.${svc}`);
        }
      }
      this.routing = { mode: 'microservices', urls: normalizedUrls };
    } else {
      this.routing = {
        mode: 'monolith',
        baseUrl: normalizeBaseUrl(config.routing.baseUrl, 'routing.baseUrl'),
      };
    }

    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new IkedaValidationError('timeoutMs must be a positive number', {
        field: 'timeoutMs',
        code: 'INVALID_CONFIG',
      });
    }
    this.timeoutMs = timeoutMs;

    if (config.retry === false) {
      this.retryConfig = false;
    } else {
      this.retryConfig = {
        maxRetries: config.retry?.maxRetries ?? DEFAULT_MAX_RETRIES,
        baseDelayMs: config.retry?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
        maxDelayMs: config.retry?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
      };
    }

    const rawFetch = config.fetch ?? globalThis.fetch;
    if (typeof rawFetch !== 'function') {
      throw new IkedaValidationError(
        'No global fetch implementation found. Use Node 20+ or provide a custom fetch option.',
        { field: 'fetch', code: 'INVALID_CONFIG' },
      );
    }
    this.fetchImpl = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.getServerlessAuthToken = config.getServerlessAuthToken;
    this.defaultHeaders = validateDefaultHeaders(config.defaultHeaders);
  }

  /**
   * Resolves the full target URL for a given service, path, and optional query params.
   */
  public buildUrl(
    service: IkedaServiceName,
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): string {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    let base: string;

    if (this.routing.mode === 'microservices') {
      const svcUrl = this.routing.urls[service];
      if (!svcUrl) {
        throw new IkedaValidationError(
          `No microservice URL configured for service '${service}'`,
          { field: `routing.urls.${service}`, code: 'MISSING_SERVICE_URL' },
        );
      }
      base = `${svcUrl}${cleanPath}`;
    } else {
      base = `${this.routing.baseUrl}${MONOLITH_SERVICE_PREFIXES[service]}${cleanPath}`;
    }

    if (!query) return base;

    const searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) {
        searchParams.set(k, String(v));
      }
    }
    const qs = searchParams.toString();
    return qs.length > 0 ? `${base}?${qs}` : base;
  }

  /**
   * Resolves the active auth credential for the current request.
   * Used internally by `HttpClient` and by `LruEtagCache` to derive a SHA-256 `tenantScope`.
   */
  public async resolveAuthCredential(): Promise<ResolvedAuthCredential> {
    if (this.auth.type === 'apiKey') {
      return { type: 'apiKey', secret: this.auth.apiKey };
    }
    if (this.auth.type === 'bearer') {
      const token =
        typeof this.auth.token === 'function' ? await this.auth.token() : this.auth.token;
      const trimmed = typeof token === 'string' ? token.trim() : '';
      if (trimmed.length === 0) {
        throw new IkedaValidationError('Resolved bearer token cannot be empty', {
          field: 'auth.token',
          code: 'INVALID_TOKEN',
        });
      }
      return { type: 'bearer', secret: trimmed };
    }
    return { type: 'none' };
  }

  /**
   * Returns whether the configured auth mode uses a dynamic bearer token function.
   */
  public isDynamicBearerAuth(): boolean {
    return this.auth.type === 'bearer' && typeof this.auth.token === 'function';
  }

  /**
   * Executes a request returning an `ApiResponse<T>` envelope and unwraps `data`.
   */
  public async requestData<T>(params: HttpRequestParams): Promise<{ data: T; requestId?: string }> {
    const response = await this.executeRaw(params);
    const requestId = response.headers.get('x-request-id') ?? params.options?.requestId;
    const envelope = (await response.json()) as ApiResponse<T>;
    if (envelope.data === undefined) {
      throw new IkedaApiError({
        status: response.status,
        code: 'EMPTY_RESPONSE_DATA',
        message: envelope.message ?? 'API response did not contain data',
        requestId,
      });
    }
    return { data: envelope.data, requestId };
  }

  /**
   * Executes a request whose success response carries no required `data` payload
   * (e.g. message-only `200 OK` or `204 No Content`).
   */
  public async requestVoid(params: HttpRequestParams): Promise<{ requestId?: string }> {
    const response = await this.executeRaw(params);
    const requestId = response.headers.get('x-request-id') ?? params.options?.requestId;
    return { requestId };
  }

  /**
   * Executes a request returning a `PaginatedApiResponse<T>` envelope.
   */
  public async requestPaginated<T>(params: HttpRequestParams): Promise<PaginatedResult<T>> {
    const response = await this.executeRaw(params);
    const requestId = response.headers.get('x-request-id') ?? params.options?.requestId;
    const envelope = (await response.json()) as PaginatedApiResponse<T>;
    return {
      data: envelope.data,
      pagination: envelope.pagination,
      requestId,
    };
  }

  /**
   * Executes a conditional GET request supporting `If-None-Match` / `ETag` / `304 Not Modified`.
   */
  public async requestConditional<T>(params: HttpRequestParams): Promise<ConditionalResult<T>> {
    const response = await this.executeRaw(params);
    const requestId = response.headers.get('x-request-id') ?? params.options?.requestId;
    const etag = response.headers.get('etag') ?? undefined;
    const cacheControl = response.headers.get('cache-control') ?? undefined;

    if (response.status === 304) {
      return {
        notModified: true,
        data: undefined,
        etag,
        cacheControl,
        requestId,
      };
    }

    const envelope = (await response.json()) as ApiResponse<T>;
    if (envelope.data === undefined) {
      throw new IkedaApiError({
        status: response.status,
        code: 'EMPTY_RESPONSE_DATA',
        message: envelope.message ?? 'API response did not contain data',
        requestId,
      });
    }

    return {
      notModified: false,
      data: envelope.data,
      etag,
      cacheControl,
      requestId,
    };
  }

  private async executeRaw(params: HttpRequestParams): Promise<Response> {
    const url = this.buildUrl(params.service, params.path, params.query);
    const timeoutMs = params.options?.timeoutMs ?? this.timeoutMs;
    const isIdempotent =
      params.method === 'GET' ||
      params.method === 'HEAD' ||
      Boolean(params.options?.idempotencyKey);

    const maxRetries =
      this.retryConfig === false || !isIdempotent ? 0 : this.retryConfig.maxRetries;
    const baseDelayMs = this.retryConfig === false ? 0 : this.retryConfig.baseDelayMs;
    const maxDelayMs = this.retryConfig === false ? 0 : this.retryConfig.maxDelayMs;

    const headers = await this.buildHeaders(url, params);
    const bodyPayload = params.body !== undefined ? JSON.stringify(params.body) : undefined;

    let attempt = 0;
    while (true) {
      const { signal, isTimeoutError } = createCombinedSignal(timeoutMs, params.options?.signal);

      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: params.method,
          headers,
          body: bodyPayload,
          signal,
        });
      } catch (err) {
        if (isTimeoutError(err)) {
          if (attempt < maxRetries) {
            await sleep(
              computeBackoffMs(attempt, baseDelayMs, maxDelayMs),
              params.options?.signal,
              params.options?.requestId,
            );
            attempt += 1;
            continue;
          }
          throw new IkedaTimeoutError(timeoutMs, {
            requestId: params.options?.requestId,
            cause: err,
          });
        }

        // Do not retry if caller explicitly aborted
        if (params.options?.signal?.aborted) {
          throw new IkedaNetworkError('Request was aborted by caller', {
            requestId: params.options?.requestId,
            cause: err,
          });
        }

        if (attempt < maxRetries) {
          await sleep(
            computeBackoffMs(attempt, baseDelayMs, maxDelayMs),
            params.options?.signal,
            params.options?.requestId,
          );
          attempt += 1;
          continue;
        }

        throw new IkedaNetworkError(
          err instanceof Error ? err.message : 'Network request failed',
          { requestId: params.options?.requestId, cause: err },
        );
      }

      if (response.ok || response.status === 304) {
        return response;
      }

      const retryAfter = parseRetryAfterMs(response.headers.get('retry-after'));
      if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxRetries) {
        const delayMs =
          retryAfter.delayMs !== undefined
            ? Math.min(retryAfter.delayMs, maxDelayMs)
            : computeBackoffMs(attempt, baseDelayMs, maxDelayMs);
        await sleep(delayMs, params.options?.signal, params.options?.requestId);
        attempt += 1;
        continue;
      }

      throw await this.toApiError(response, params.options?.requestId, retryAfter.secs);
    }
  }

  private async buildHeaders(url: string, params: HttpRequestParams): Promise<Headers> {
    const headers = new Headers(this.defaultHeaders);
    headers.set('Accept', 'application/json');

    if (params.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }

    if (params.options?.requestId) {
      headers.set('X-Request-Id', params.options.requestId);
    }

    if (params.options?.idempotencyKey) {
      headers.set('Idempotency-Key', params.options.idempotencyKey);
    }

    if (params.options?.ifNoneMatch) {
      headers.set('If-None-Match', params.options.ifNoneMatch);
    }

    if (params.bearerTokenOverride !== undefined) {
      const trimmedToken = params.bearerTokenOverride.trim();
      if (trimmedToken.length === 0) {
        throw new IkedaValidationError('accessToken cannot be empty', {
          field: 'accessToken',
          code: 'INVALID_TOKEN',
        });
      }
      headers.set('Authorization', `Bearer ${trimmedToken}`);
    } else if (!params.skipAuth) {
      const cred = await this.resolveAuthCredential();
      if (cred.type === 'apiKey' && cred.secret) {
        headers.set('X-Api-Key', cred.secret);
      } else if (cred.type === 'bearer' && cred.secret) {
        headers.set('Authorization', `Bearer ${cred.secret}`);
      }
    }

    // Enforce mutual exclusion invariant right before transmission
    if (headers.has('X-Api-Key') && headers.has('Authorization')) {
      throw new IkedaSecurityError(
        'Cannot transmit X-Api-Key and Authorization headers simultaneously.',
        'CONFLICTING_AUTH',
      );
    }

    if (this.getServerlessAuthToken) {
      const audience = new URL(url).origin;
      const idToken = await this.getServerlessAuthToken(audience);
      if (idToken && idToken.trim().length > 0) {
        headers.set('X-Serverless-Authorization', `Bearer ${idToken.trim()}`);
      }
    }

    return headers;
  }

  private async toApiError(
    response: Response,
    sentRequestId?: string,
    retryAfterSecs?: number,
  ): Promise<IkedaApiError> {
    const requestId = response.headers.get('x-request-id') ?? sentRequestId;
    let body: AppErrorBody | null = null;
    let fallbackMessage = response.statusText || `HTTP ${response.status}`;

    try {
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        body = (await response.json()) as AppErrorBody;
      } else {
        const text = (await response.text()).trim();
        if (text.length > 0) {
          fallbackMessage = text.slice(0, 500);
        }
      }
    } catch {
      // Ignore body parse failure on error responses
    }

    const message =
      typeof body?.message === 'string' && body.message.trim().length > 0
        ? body.message
        : fallbackMessage;

    const details = body?.data ?? undefined;
    const code = inferErrorCode(response.status, body);

    return new IkedaApiError({
      status: response.status,
      code,
      message,
      requestId,
      details: details === null ? undefined : details,
      retryAfterSecs,
    });
  }
}
