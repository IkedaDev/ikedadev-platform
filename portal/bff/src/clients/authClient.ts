import { config } from '../config.js';

export interface NativeAuthUserInfo {
  id: string;
  tenant_id: string;
  tenant_status?: string;
  suspension_reasons?: string[];
  email: string;
  full_name: string;
  roles: string[];
  features?: string[];
  must_change_password?: boolean;
}

export interface NativeAuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  refresh_expires_in: number;
  user: NativeAuthUserInfo;
}

export interface SwitchTenantTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  tenant_id: string;
  tenant_slug: string;
  tenant_name: string;
}

export type SwitchTenantUpstreamResult =
  | { kind: 'ok'; data: SwitchTenantTokenResponse }
  | { kind: 'error'; status: number; message: string };

export interface TenantSelectionOption {
  slug: string;
  name: string;
}

export type LoginUpstreamResult =
  | { kind: 'ok'; data: NativeAuthTokenResponse }
  | { kind: 'tenant_selection_required'; tenants: TenantSelectionOption[] }
  | { kind: 'unauthorized'; message: string }
  | { kind: 'rate_limited'; retryAfterSecs: number; message: string }
  | { kind: 'error'; status: number; message: string };

export interface IssuedPasswordResetToken {
  tenant_id: string;
  tenant_slug: string;
  tenant_name: string;
  email: string;
  full_name: string;
  reset_token: string;
  expires_in_secs: number;
}

export type PasswordResetRequestUpstreamResult =
  | { kind: 'ok'; tokens: IssuedPasswordResetToken[] }
  | { kind: 'rate_limited'; retryAfterSecs: number; message: string }
  | { kind: 'error'; status: number; message: string };

export type RefreshTokenUpstreamResult =
  | { ok: true; tokens: NativeAuthTokenResponse }
  | { ok: false; reason: 'invalid_token'; status: number }
  | { ok: false; reason: 'transient'; status?: number };

export type ResetPasswordUpstreamResult =
  | { kind: 'ok'; message: string }
  | { kind: 'invalid_token'; message: string }
  | { kind: 'validation_error'; message: string }
  | { kind: 'rate_limited'; retryAfterSecs: number; message: string }
  | { kind: 'error'; status: number; message: string };

const AUTH_TIMEOUT_MS = 10_000;

function identityBaseUrl(): string {
  return config.IDENTITY_API_URL.replace(/\/+$/, '');
}

async function buildAuthHeaders(extra?: {
  forwardedFor?: string;
  userAgent?: string;
  authorization?: string;
  apiKey?: string;
}): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (extra?.forwardedFor) {
    headers['X-Forwarded-For'] = extra.forwardedFor;
  }
  if (extra?.userAgent) {
    headers['User-Agent'] = extra.userAgent;
  }
  if (extra?.authorization) {
    headers.Authorization = extra.authorization;
  } else if (extra?.apiKey) {
    headers['X-Api-Key'] = extra.apiKey;
  }
  return headers;
}

export const authClient = {
  async login(
    payload: { email: string; password: string; tenant_slug?: string },
    meta?: { forwardedFor?: string; userAgent?: string },
  ): Promise<LoginUpstreamResult> {
    const headers = await buildAuthHeaders(meta);
    let res: Response;
    try {
      res = await fetch(`${identityBaseUrl()}/v1/auth/login`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch {
      return {
        kind: 'error',
        status: 503,
        message: 'Servicio de autenticación no disponible temporalmente',
      };
    }

    const raw = (await res.json().catch(() => null)) as {
      message?: string;
      data?: Record<string, unknown>;
    } | null;

    if (res.ok && raw?.data) {
      return { kind: 'ok', data: raw.data as unknown as NativeAuthTokenResponse };
    }

    if (res.status === 409 && raw?.data?.code === 'TENANT_SELECTION_REQUIRED') {
      const tenants = Array.isArray(raw.data.tenants)
        ? (raw.data.tenants as TenantSelectionOption[])
        : [];
      return { kind: 'tenant_selection_required', tenants };
    }

    if (res.status === 429) {
      const retryHeader = res.headers.get('Retry-After');
      const fromData =
        typeof raw?.data?.retry_after_secs === 'number' ? raw.data.retry_after_secs : undefined;
      const retryAfterSecs = Number(retryHeader ?? fromData ?? 60) || 60;
      return {
        kind: 'rate_limited',
        retryAfterSecs,
        message: 'Demasiados intentos de inicio de sesión. Intenta nuevamente más tarde.',
      };
    }

    if (res.status === 401) {
      return {
        kind: 'unauthorized',
        message: 'Correo o contraseña incorrectos.',
      };
    }

    return {
      kind: 'error',
      status: res.status || 502,
      message: raw?.message ?? 'Error al autenticar con el servicio de identidad',
    };
  },

  async refresh(
    refreshToken: string,
    meta?: { forwardedFor?: string; userAgent?: string },
  ): Promise<RefreshTokenUpstreamResult> {
    const headers = await buildAuthHeaders(meta);
    let res: Response;
    try {
      res = await fetch(`${identityBaseUrl()}/v1/auth/refresh`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, reason: 'transient' };
    }

    const raw = (await res.json().catch(() => null)) as {
      error?: string;
      code?: string;
      data?: NativeAuthTokenResponse & { code?: string; error?: string };
    } | null;

    if (res.ok) {
      if (raw?.data) {
        return { ok: true, tokens: raw.data };
      }
      return { ok: false, reason: 'transient', status: res.status };
    }

    if (res.status === 401) {
      return { ok: false, reason: 'invalid_token', status: res.status };
    }

    if (res.status === 400) {
      const errCode = (raw?.error ?? raw?.code ?? raw?.data?.error ?? raw?.data?.code ?? '')
        .toString()
        .toLowerCase();
      if (
        errCode === 'invalid_grant' ||
        errCode === 'invalid_token' ||
        errCode === 'invalid_refresh_token' ||
        errCode === 'token_revoked'
      ) {
        return { ok: false, reason: 'invalid_token', status: res.status };
      }
    }

    return { ok: false, reason: 'transient', status: res.status };
  },

  async logout(refreshToken: string): Promise<void> {
    const headers = await buildAuthHeaders();
    try {
      await fetch(`${identityBaseUrl()}/v1/auth/logout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // Best-effort revocation; local BFF session is still destroyed
    }
  },

  async changePassword(
    authorization: string,
    payload: {
      current_password: string;
      new_password: string;
      current_refresh_token?: string;
    },
  ): Promise<{ ok: boolean; status: number; message: string }> {
    const headers = await buildAuthHeaders({ authorization });
    try {
      const res = await fetch(`${identityBaseUrl()}/v1/auth/change-password`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
      const raw = (await res.json().catch(() => null)) as { message?: string } | null;
      if (res.ok) {
        return {
          ok: true,
          status: 200,
          message: raw?.message ?? 'Contraseña actualizada correctamente',
        };
      }
      return {
        ok: false,
        status: res.status,
        message:
          res.status === 401
            ? 'La contraseña actual es incorrecta.'
            : raw?.message ?? 'No se pudo actualizar la contraseña.',
      };
    } catch {
      return {
        ok: false,
        status: 503,
        message: 'Servicio de identidad no disponible temporalmente.',
      };
    }
  },

  async switchTenant(
    authorization: string,
    targetTenantId: string,
  ): Promise<SwitchTenantUpstreamResult> {
    const headers = await buildAuthHeaders({ authorization });
    try {
      const res = await fetch(`${identityBaseUrl()}/v1/auth/switch-tenant`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target_tenant_id: targetTenantId }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
      const raw = (await res.json().catch(() => null)) as {
        message?: string;
        data?: SwitchTenantTokenResponse;
      } | null;
      if (res.ok && raw?.data) {
        return { kind: 'ok', data: raw.data };
      }
      return {
        kind: 'error',
        status: res.status || 502,
        message: raw?.message ?? 'No se pudo cambiar al negocio seleccionado.',
      };
    } catch {
      return {
        kind: 'error',
        status: 503,
        message: 'Servicio de identidad no disponible temporalmente.',
      };
    }
  },

  async requestPasswordReset(
    apiKey: string,
    payload: { email: string; tenant_slug?: string },
    meta?: { forwardedFor?: string; userAgent?: string },
  ): Promise<PasswordResetRequestUpstreamResult> {
    const headers = await buildAuthHeaders({ ...meta, apiKey });
    let res: Response;
    try {
      res = await fetch(`${identityBaseUrl()}/v1/auth/password-reset/request`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch {
      return {
        kind: 'error',
        status: 503,
        message: 'Servicio de autenticación no disponible temporalmente.',
      };
    }

    const raw = (await res.json().catch(() => null)) as {
      message?: string;
      data?: { tokens?: IssuedPasswordResetToken[]; retry_after_secs?: number };
    } | null;

    if (res.ok) {
      const tokens = Array.isArray(raw?.data?.tokens) ? raw.data.tokens : [];
      return { kind: 'ok', tokens };
    }

    if (res.status === 429) {
      const retryHeader = res.headers.get('Retry-After');
      const retryAfterSecs =
        Number(retryHeader ?? raw?.data?.retry_after_secs ?? 60) || 60;
      return {
        kind: 'rate_limited',
        retryAfterSecs,
        message: 'Demasiados intentos. Intenta nuevamente más tarde.',
      };
    }

    return {
      kind: 'error',
      status: res.status || 502,
      message: raw?.message ?? 'No se pudo procesar la solicitud de recuperación.',
    };
  },

  async resetPassword(
    payload: { token: string; new_password: string },
    meta?: { forwardedFor?: string; userAgent?: string },
  ): Promise<ResetPasswordUpstreamResult> {
    const headers = await buildAuthHeaders(meta);
    let res: Response;
    try {
      res = await fetch(`${identityBaseUrl()}/v1/auth/reset-password`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch {
      return {
        kind: 'error',
        status: 503,
        message: 'Servicio de autenticación no disponible temporalmente.',
      };
    }

    const raw = (await res.json().catch(() => null)) as {
      message?: string;
      data?: { retry_after_secs?: number };
    } | null;

    if (res.ok) {
      return {
        kind: 'ok',
        message: 'Tu contraseña se restableció correctamente. Ya puedes iniciar sesión.',
      };
    }

    if (res.status === 429) {
      const retryHeader = res.headers.get('Retry-After');
      const retryAfterSecs =
        Number(retryHeader ?? raw?.data?.retry_after_secs ?? 60) || 60;
      return {
        kind: 'rate_limited',
        retryAfterSecs,
        message: 'Demasiados intentos. Vuelve a intentarlo más tarde.',
      };
    }

    if (res.status === 401) {
      return {
        kind: 'invalid_token',
        message: 'El enlace de recuperación es inválido, ya fue utilizado o expiró.',
      };
    }

    if (res.status === 400 || res.status === 422) {
      return {
        kind: 'validation_error',
        message: 'La nueva contraseña debe tener entre 8 y 128 caracteres.',
      };
    }

    return {
      kind: 'error',
      status: res.status || 502,
      message: raw?.message ?? 'No se pudo restablecer la contraseña.',
    };
  },
};
