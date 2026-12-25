export const BASE_URL = (import.meta.env.VITE_BFF_URL || 'http://localhost:4000').replace(
  /\/+$/,
  '',
);

export class BffApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly details?: unknown;
  public notified = false;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'BffApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type GlobalErrorNotifier = (error: BffApiError) => void;
export type UnauthorizedHandler = () => void;

let globalErrorNotifier: GlobalErrorNotifier | null = null;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function registerGlobalErrorNotifier(notifier: GlobalErrorNotifier | null): () => void {
  globalErrorNotifier = notifier;
  return () => {
    if (globalErrorNotifier === notifier) {
      globalErrorNotifier = null;
    }
  };
}

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) {
      unauthorizedHandler = null;
    }
  };
}

function humanizeErrorMessage(status: number, rawMessage?: string): string {
  const trimmed = rawMessage?.trim();
  const isTechnicalOrEmpty =
    !trimmed ||
    /^Error HTTP \d+$/i.test(trimmed) ||
    /^(Forbidden|Unauthorized|Bad Request|Internal Server Error|Not Found|Bad Gateway|Service Unavailable|Gateway Timeout)$/i.test(
      trimmed,
    );

  if (!isTechnicalOrEmpty) {
    return trimmed;
  }

  switch (status) {
    case 400:
      return 'La solicitud contiene datos inválidos. Revisa los campos e intenta nuevamente.';
    case 401:
      return 'Tu sesión ha expirado. Inicia sesión nuevamente.';
    case 403:
      return 'No tienes permisos para realizar esta acción.';
    case 404:
      return 'El recurso solicitado no existe o ya fue eliminado.';
    case 409:
      return 'Existe un conflicto con el estado actual del registro.';
    case 422:
      return 'Algunos campos no son válidos. Revisa el formulario e intenta nuevamente.';
    case 503:
    case 504:
      return 'El servicio está temporalmente no disponible. Intenta nuevamente en unos segundos.';
    default:
      return status >= 500
        ? 'Ocurrió un error inesperado en el servidor. Intenta nuevamente.'
        : 'No se pudo completar la operación.';
  }
}

function notifyIfHandledStatus(error: BffApiError, silent?: boolean): void {
  if (silent || !globalErrorNotifier) return;
  if (error.status !== 401) {
    error.notified = true;
    globalErrorNotifier(error);
  }
}

const PUBLIC_AUTH_PATHS = new Set([
  '/auth/login',
  '/auth/me',
  '/auth/forgot-password',
  '/auth/reset-password',
]);

export async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options?: {
    body?: unknown;
    query?: Record<string, string | number | undefined>;
    headers?: Record<string, string>;
    silent?: boolean;
    skipUnauthorizedHandler?: boolean;
    signal?: AbortSignal;
  },
): Promise<T> {
  const url = new URL(`${BASE_URL}${path}`);
  if (options?.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options?.headers ?? {}),
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method,
      headers,
      credentials: 'include',
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const apiErr = new BffApiError(
      0,
      'No se pudo conectar con el servidor. Verifica tu conexión a internet e intenta nuevamente.',
      'NETWORK_ERROR',
      err,
    );
    notifyIfHandledStatus(apiErr, options?.silent);
    throw apiErr;
  }

  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const rawMsg = typeof data?.message === 'string' ? data.message : undefined;
    const apiErr = new BffApiError(
      res.status,
      humanizeErrorMessage(res.status, rawMsg),
      typeof data?.code === 'string' ? data.code : undefined,
      data?.details ?? data?.errors ?? data,
    );
    const isProtectedRoute =
      path.startsWith('/api/') ||
      (path.startsWith('/auth/') && !PUBLIC_AUTH_PATHS.has(path.split('?')[0]));
    if (
      res.status === 401 &&
      isProtectedRoute &&
      !options?.skipUnauthorizedHandler &&
      unauthorizedHandler
    ) {
      unauthorizedHandler();
    }
    notifyIfHandledStatus(apiErr, options?.silent);
    throw apiErr;
  }

  return data as T;
}

export function unwrapData<T>(payload: T | { success?: boolean; data?: T }): T {
  if (
    payload !== null &&
    typeof payload === 'object' &&
    'data' in payload &&
    (payload as { data?: T }).data !== undefined
  ) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}
