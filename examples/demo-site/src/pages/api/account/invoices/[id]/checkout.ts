export const prerender = false;

import { IkedaApiError } from '@ikedadev/sdk';
import type { APIRoute } from 'astro';
import {
  getReusableInvoiceCheckoutUrl,
  sanitizeCheckoutUrl,
} from '../../../../../lib/billing';
import { resolveCustomerSession } from '../../../../../lib/customer-session';
import { getIkedaClient } from '../../../../../lib/ikeda';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ params, cookies, url }) => {
  const invoiceId = (params.id || '').trim();
  if (!UUID_RE.test(invoiceId)) {
    return json({ success: false, code: 'INVALID_INVOICE_ID', message: 'Factura inválida.' }, 400);
  }

  const client = getIkedaClient();
  const session = await resolveCustomerSession(cookies, url, client);
  if (!client || !session) {
    return json({ success: false, code: 'UNAUTHORIZED', message: 'Debes iniciar sesión.' }, 401);
  }

  const crmClientId = session.customer.crm_client_id;
  if (!crmClientId) {
    return json(
      {
        success: false,
        code: 'CRM_NOT_LINKED',
        message: 'Tu cuenta aún no tiene un perfil de cliente vinculado.',
      },
      403,
    );
  }

  try {
    const invoice = await client.billing.getInvoice(invoiceId);

    // Strict Anti-IDOR ownership verification
    if (!invoice.client_id || invoice.client_id !== crmClientId) {
      return json(
        { success: false, code: 'FORBIDDEN', message: 'No tienes acceso a esta factura.' },
        403,
      );
    }

    if (invoice.status !== 'OPEN' && invoice.status !== 'PARTIALLY_PAID') {
      return json(
        {
          success: false,
          code: 'INVOICE_NOT_PAYABLE',
          message: 'Esta factura no tiene saldo pendiente por pagar.',
        },
        409,
      );
    }

    const amountDue = Math.max(0, invoice.total_amount - invoice.amount_paid);
    if (amountDue <= 0) {
      return json(
        {
          success: false,
          code: 'INVOICE_NOT_PAYABLE',
          message: 'Esta factura ya se encuentra saldada.',
        },
        409,
      );
    }

    // Reuse existing https:// checkout_url ONLY when its checkout_amount matches current amountDue
    const reusableUrl = getReusableInvoiceCheckoutUrl(invoice);
    if (reusableUrl) {
      return json({
        success: true,
        data: {
          checkoutUrl: reusableUrl,
          reused: true,
          amountDue,
          currency: invoice.currency,
        },
      });
    }

    // Create a fresh online GATEWAY checkout (NEVER allow MANUAL from customer self-service)
    const idempotencyKey = `cust-pay:${invoice.id}:${amountDue}:${session.customer.id}`;
    const tx = await client.billing.checkoutInvoice(
      invoice.id,
      {
        payment_source: 'GATEWAY',
        amount: amountDue,
        payer_email: session.customer.email,
        success_url: `${url.origin}/mi-cuenta?payment=success#facturas`,
        pending_url: `${url.origin}/mi-cuenta?payment=pending#facturas`,
        failure_url: `${url.origin}/mi-cuenta?payment=failure#facturas`,
      },
      { idempotencyKey },
    );

    const safeCheckoutUrl = sanitizeCheckoutUrl(tx.checkout_url);
    if (!safeCheckoutUrl) {
      return json(
        {
          success: false,
          code: 'GATEWAY_NOT_CONFIGURED',
          message:
            'Este negocio aún no tiene una pasarela de pagos en línea activa (ej. Mercado Pago). Coordina tu pago directamente con el equipo.',
        },
        422,
      );
    }

    return json({
      success: true,
      data: {
        checkoutUrl: safeCheckoutUrl,
        reused: false,
        amountDue,
        currency: invoice.currency,
      },
    });
  } catch (err) {
    if (err instanceof IkedaApiError) {
      if (err.status === 404 || err.status === 422 || err.status === 400 || err.status === 502) {
        return json(
          {
            success: false,
            code: 'GATEWAY_NOT_CONFIGURED',
            message:
              'No hay una pasarela de pago en línea activa en este entorno (ej. Mercado Pago). Configúrala en el portal de administración para cobrar en línea.',
          },
          422,
        );
      }
      return json(
        {
          success: false,
          code: err.code || 'CHECKOUT_FAILED',
          message: 'No fue posible iniciar el pago en línea. Intenta nuevamente más tarde.',
        },
        err.status >= 400 && err.status < 500 ? err.status : 502,
      );
    }

    return json(
      {
        success: false,
        code: 'CHECKOUT_UNAVAILABLE',
        message: 'No fue posible iniciar el pago en línea en este momento.',
      },
      502,
    );
  }
};
