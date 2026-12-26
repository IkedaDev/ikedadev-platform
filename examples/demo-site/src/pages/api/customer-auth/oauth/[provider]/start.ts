export const prerender = false;

import type { APIRoute } from 'astro';
import { sanitizeCheckoutUrl } from '../../../../../lib/billing';
import { isAllowedOAuthProvider, mapCustomerAuthError } from '../../../../../lib/customer-session';
import { getIkedaClient, getTenantSlug } from '../../../../../lib/ikeda';

export const GET: APIRoute = async ({ params, url, redirect }) => {
  const rawProvider = (params.provider || '').trim().toLowerCase();
  if (!isAllowedOAuthProvider(rawProvider)) {
    return redirect('/login?auth_error=OAUTH_PROVIDER_UNSUPPORTED', 302);
  }

  const client = getIkedaClient();
  if (!client) {
    return redirect('/login?auth_error=DEMO_NO_BACKEND', 302);
  }

  // Strictly derive redirect_uri from server-trusted request origin (never from query params)
  const redirectUri = `${url.origin}/auth/callback/${rawProvider}`;

  try {
    const started = await client.customerAuth.oauthStart(getTenantSlug(), rawProvider, {
      redirect_uri: redirectUri,
    });

    const safeAuthUrl = sanitizeCheckoutUrl(started.authorization_url);
    if (!safeAuthUrl) {
      return redirect('/login?auth_error=OAUTH_INVALID_REDIRECT', 302);
    }

    return new Response(null, {
      status: 302,
      headers: {
        Location: safeAuthUrl,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const mapped = mapCustomerAuthError(err);
    return redirect(`/login?auth_error=${encodeURIComponent(mapped.code)}`, 302);
  }
};
