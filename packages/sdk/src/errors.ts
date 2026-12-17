export interface IkedaErrorOptions {
  code: string;
  requestId?: string;
  cause?: unknown;
}

/**
 * Base error class for all errors thrown by `@ikedadev/sdk`.
 *
 * Never stores or serializes credentials (`X-Api-Key`, `Authorization`, `Cookie`).
 */
export class IkedaError extends Error {
  public readonly code: string;
  public readonly requestId?: string;

  constructor(message: string, options: IkedaErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.requestId = options.requestId;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  public toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.requestId !== undefined ? { requestId: this.requestId } : {}),
    };
  }
}

export interface IkedaApiErrorOptions {
  status: number;
  code: string;
  message: string;
  requestId?: string;
  details?: unknown;
  retryAfterSecs?: number;
}

/**
 * Error returned when an IkedaDev API responds with a non-2xx HTTP status.
 */
export class IkedaApiError extends IkedaError {
  public readonly status: number;
  public readonly details?: unknown;
  public readonly retryAfterSecs?: number;

  constructor(options: IkedaApiErrorOptions) {
    super(options.message, {
      code: options.code,
      requestId: options.requestId,
    });
    this.status = options.status;
    this.details = options.details;
    this.retryAfterSecs = options.retryAfterSecs;
  }

  public override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      status: this.status,
      ...(this.details !== undefined ? { details: this.details } : {}),
      ...(this.retryAfterSecs !== undefined ? { retryAfterSecs: this.retryAfterSecs } : {}),
    };
  }
}

/**
 * Error thrown when a network or transport failure occurs before receiving an HTTP response.
 */
export class IkedaNetworkError extends IkedaError {
  constructor(message: string, options?: { requestId?: string; cause?: unknown }) {
    super(message, {
      code: 'NETWORK_ERROR',
      requestId: options?.requestId,
      cause: options?.cause,
    });
  }
}

/**
 * Error thrown when an HTTP request exceeds its configured `timeoutMs`.
 */
export class IkedaTimeoutError extends IkedaError {
  public readonly timeoutMs: number;

  constructor(timeoutMs: number, options?: { requestId?: string; cause?: unknown }) {
    super(`Request timed out after ${timeoutMs}ms`, {
      code: 'REQUEST_TIMEOUT',
      requestId: options?.requestId,
      cause: options?.cause,
    });
    this.timeoutMs = timeoutMs;
  }

  public override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      timeoutMs: this.timeoutMs,
    };
  }
}

/**
 * Error thrown when a security invariant is violated (e.g. using `apiKey` in a browser
 * environment, mixing `X-Api-Key` and `Authorization`, or injecting forbidden auth headers).
 */
export class IkedaSecurityError extends IkedaError {
  constructor(message: string, code = 'SECURITY_VIOLATION') {
    super(message, { code });
  }
}

/**
 * Error thrown when client-side validation fails before issuing a network request
 * (e.g. invalid UUID, invalid Criteria limits, missing required configuration).
 */
export class IkedaValidationError extends IkedaError {
  public readonly field?: string;

  constructor(message: string, options?: { field?: string; code?: string }) {
    super(message, { code: options?.code ?? 'VALIDATION_ERROR' });
    this.field = options?.field;
  }

  public override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      ...(this.field !== undefined ? { field: this.field } : {}),
    };
  }
}

/**
 * Type guard that returns `true` when `error` is an `IkedaApiError` with
 * HTTP `403` and `code === 'MODULE_DISABLED'` (commercial module deactivated
 * for an `ACTIVE` tenant). Always returns `false` for `401 Unauthorized`
 * (suspended tenant) and `5xx` / network failures.
 */
export function isModuleDisabledError(error: unknown): error is IkedaApiError {
  return error instanceof IkedaApiError && error.status === 403 && error.code === 'MODULE_DISABLED';
}
