export const prerender = false;

import type { APIRoute } from 'astro';
import {
  clearCustomerAuthCookies,
  CUSTOMER_REFRESH_COOKIE,
} from '../../../lib/customer-session';
import { getIkedaClient } from '../../../lib/ikeda';

export const POST: APIRoute = async ({ cookies, url }) => {
  const client = getIkedaClient();
  const refreshToken = cookies.get(CUSTOMER_REFRESH_COOKIE)?.value?.trim();

  if (client && refreshToken) {
    await client.customerAuth.logout(refreshToken).catch(() => undefined);
  }

  clearCustomerAuthCookies(cookies, url);

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};
