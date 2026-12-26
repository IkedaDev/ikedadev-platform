import {
  CriteriaBuilder,
  IkedaApiError,
  type CustomerAccountView,
  type CustomerAuthTokenResponse,
  type CustomerOAuthProviderName,
  type IkedaClient,
} from '@ikedadev/sdk';
import type { AstroCookies } from 'astro';

export const CUSTOMER_ACCESS_COOKIE = 'koan_customer_at';
export const CUSTOMER_REFRESH_COOKIE = 'koan_customer_rt';

export const ALLOWED_OAUTH_PROVIDERS = ['google', 'facebook'] as const;
export type AllowedOAuthProvider = (typeof ALLOWED_OAUTH_PROVIDERS)[number];

export interface CustomerSession {
  accessToken: string;
  refreshToken: string;
  customer: CustomerAccountView;
}

export function isAllowedOAuthProvider(provider: string): provider is AllowedOAuthProvider {
  return (ALLOWED_OAUTH_PROVIDERS as readonly string[]).includes(provider.trim().toLowerCase());
}

export function isSecureCookieContext(url: URL): boolean {
  const nodeEnv = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env?.NODE_ENV;
  return url.protocol === 'https:' || nodeEnv === 'production';
}

export function setCustomerAuthCookies(
  cookies: AstroCookies,
  url: URL,
  tokens: Pick<CustomerAuthTokenResponse, 'access_token' | 'refresh_token' | 'expires_in'>,
): void {
  const secure = isSecureCookieContext(url);
  const accessMaxAge =
    Number.isFinite(tokens.expires_in) && tokens.expires_in > 0
      ? Math.min(Math.floor(tokens.expires_in), 60 * 60 * 24)
      : 900;

  cookies.set(CUSTOMER_ACCESS_COOKIE, tokens.access_token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: accessMaxAge,
  });

  cookies.set(CUSTOMER_REFRESH_COOKIE, tokens.refresh_token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
}

export function clearCustomerAuthCookies(cookies: AstroCookies, url: URL): void {
  const secure = isSecureCookieContext(url);
  cookies.delete(CUSTOMER_ACCESS_COOKIE, { path: '/', secure, sameSite: 'lax' });
  cookies.delete(CUSTOMER_REFRESH_COOKIE, { path: '/', secure, sameSite: 'lax' });
}

/**
 * Resolves the authenticated B2C customer from `HttpOnly` cookies.
 * Automatically refreshes the access token using the refresh cookie when expired.
 */
export async function resolveCustomerSession(
  cookies: AstroCookies,
  url: URL,
  client: IkedaClient | null,
): Promise<CustomerSession | null> {
  if (!client) return null;

  const accessToken = cookies.get(CUSTOMER_ACCESS_COOKIE)?.value?.trim() || '';
  const refreshToken = cookies.get(CUSTOMER_REFRESH_COOKIE)?.value?.trim() || '';

  if (!accessToken && !refreshToken) {
    return null;
  }

  if (accessToken) {
    try {
      const customer = await client.customerAuth.getMe(accessToken);
      return { accessToken, refreshToken, customer };
    } catch (err) {
      if (!(err instanceof IkedaApiError && err.status === 401)) {
        return null;
      }
    }
  }

  if (!refreshToken) {
    clearCustomerAuthCookies(cookies, url);
    return null;
  }

  try {
    const refreshed = await client.customerAuth.refresh(refreshToken);
    setCustomerAuthCookies(cookies, url, refreshed);
    return {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token,
      customer: refreshed.customer,
    };
  } catch {
    clearCustomerAuthCookies(cookies, url);
    return null;
  }
}

/**
 * Links the B2C customer account to a CRM client record (`crm_client_id`) safely:
 * - Anti-Account Takeover: if a CRM client already exists with the same email, link it
 *   ONLY when `customer.email_verified_at !== null` (or `trustedVerifiedEmail === true`,
 *   such as OTP verification or verified OAuth provider email).
 * - If no CRM client exists for that email, create a new CRM client and link it.
 * - After linking, rotates the session via `refresh()` so the JWT includes `crm_client_id`.
 */
export async function ensureCrmClientLinked(
  client: IkedaClient,
  session: CustomerSession,
  cookies: AstroCookies,
  url: URL,
  options?: { trustedVerifiedEmail?: boolean },
): Promise<CustomerSession> {
  if (session.customer.crm_client_id) {
    return session;
  }

  const email = session.customer.email.trim().toLowerCase();
  const isEmailVerified =
    Boolean(session.customer.email_verified_at) || Boolean(options?.trustedVerifiedEmail);

  let targetCrmClientId: string | null = null;

  try {
    const existing = await client.crm.searchClients(
      CriteriaBuilder.create().eq('email', email).limit(1),
    );
    const existingClient = existing.data[0];

    if (existingClient) {
      if (!isEmailVerified) {
        // Anti-account takeover: do not link unverified account to an existing CRM record
        return session;
      }
      targetCrmClientId = existingClient.id;
    } else {
      const fallbackName = email.split('@')[0] || 'Cliente Kōan Studio';
      const created = await client.crm.createClient({
        full_name: session.customer.full_name?.trim() || fallbackName,
        email,
        notes: 'Registrado automáticamente vía Acceso de Clientes Kōan Studio',
      });
      targetCrmClientId = created.id;
    }

    if (!targetCrmClientId) {
      return session;
    }

    await client.customerAuth.linkCrmClient(session.customer.id, targetCrmClientId);

    if (session.refreshToken) {
      const refreshed = await client.customerAuth.refresh(session.refreshToken);
      setCustomerAuthCookies(cookies, url, refreshed);
      return {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token,
        customer: refreshed.customer,
      };
    }

    const updated = await client.customerAuth.getMe(session.accessToken);
    return { ...session, customer: updated };
  } catch (err) {
    console.warn(
      '[demo-site] No se pudo vincular automáticamente crm_client_id:',
      err instanceof Error ? err.message : String(err),
    );
    return session;
  }
}

export interface MappedAuthError {
  status: number;
  code: string;
  message: string;
}

export function mapCustomerAuthError(err: unknown): MappedAuthError {
  if (err instanceof IkedaApiError) {
    const code = (err.code || '').toUpperCase();
    switch (code) {
      case 'EMAIL_NOT_VERIFIED':
        return {
          status: 403,
          code,
          message:
            'Tu correo aún no está verificado. Solicita un nuevo código de verificación para ingresar.',
        };
      case 'SELF_REGISTRATION_DISABLED':
        return {
          status: 403,
          code,
          message:
            'El autorregistro está deshabilitado por este negocio. Contacta al equipo para crear tu acceso.',
        };
      case 'ACCOUNT_LINK_REQUIRED':
        return {
          status: 409,
          code,
          message:
            'Ya existe una cuenta registrada con este correo. Inicia sesión con tu contraseña o código OTP para continuar.',
        };
      case 'OAUTH_EMAIL_REQUIRED':
        return {
          status: 422,
          code,
          message:
            'El proveedor social no compartió un correo electrónico verificado. Intenta con otro método de acceso.',
        };
      case 'MODULE_DISABLED':
        return {
          status: 403,
          code,
          message: 'El acceso de clientes no está habilitado actualmente en este sitio.',
        };
      default:
        break;
    }

    if (err.status === 429) {
      return {
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Demasiados intentos. Espera unos momentos antes de volver a intentarlo.',
      };
    }

    if (err.status === 401) {
      return {
        status: 401,
        code: code || 'INVALID_CREDENTIALS',
        message: 'Correo, contraseña o código inválido.',
      };
    }

    if (err.status === 409) {
      return {
        status: 409,
        code: code || 'CONFLICT',
        message: 'Ya existe una cuenta registrada con ese correo electrónico.',
      };
    }

    if (err.status === 422 || err.status === 400) {
      return {
        status: err.status,
        code: code || 'VALIDATION_ERROR',
        message: err.message || 'Revisa los datos ingresados e inténtalo nuevamente.',
      };
    }

    return {
      status: err.status >= 400 && err.status < 600 ? err.status : 502,
      code: code || 'AUTH_ERROR',
      message: 'No se pudo completar la operación de autenticación.',
    };
  }

  return {
    status: 502,
    code: 'AUTH_UNAVAILABLE',
    message: 'El servicio de autenticación no está disponible temporalmente.',
  };
}

export function getOAuthProviderLabel(provider: CustomerOAuthProviderName): string {
  switch (provider.toLowerCase()) {
    case 'google':
      return 'Google';
    case 'facebook':
      return 'Facebook';
    default:
      return provider.charAt(0).toUpperCase() + provider.slice(1);
  }
}
