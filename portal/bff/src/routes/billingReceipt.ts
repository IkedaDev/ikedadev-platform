import type { Context } from 'hono';
import { z } from 'zod';
import {
  canReadBilling,
  canSendNotifications,
  forbiddenResponse,
  hasFeature,
  moduleDisabledResponse,
} from '../auth/permissions.js';
import { billingClient } from '../clients/billingClient.js';
import { crmClient } from '../clients/crmClient.js';
import { UpstreamApiError, type RequestContext } from '../clients/http.js';
import { identityClient } from '../clients/identityClient.js';
import { notificationsClient } from '../clients/notificationsClient.js';
import { telemetryClient, type AuditEventInput } from '../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';
import type {
  Client,
  EmailDelivery,
  Invoice,
  PaymentTransaction,
  Tenant,
} from '../types/platform.js';
import { isValidUuid } from '../utils/validation.js';
import { DEFAULT_TENANT_SETTINGS, mergeTenantConfigWithDefaults } from './settings.js';

export const RECEIPT_LEGAL_FOOTER =
  'Comprobante interno de pago — no válido como documento tributario';

const sendReceiptBodySchema = z.object({
  email: z.string().trim().email('Ingresa un correo electrónico válido.').optional(),
});

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strictly allows only `https://` URLs for logos embedded in outbound emails.
 * Rejects `http:`, `javascript:`, `data:`, relative paths, control characters, and malformed URLs.
 */
export function sanitizeHttpsLogoUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatMinorMoneyEs(amount: number, currency: string, minorUnitDecimals: number): string {
  const divisor = 10 ** Math.max(0, minorUnitDecimals);
  const major = amount / divisor;
  try {
    return new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: minorUnitDecimals,
      maximumFractionDigits: minorUnitDecimals,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(minorUnitDecimals)}`;
  }
}

function formatDateEs(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('es-CL', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d);
  } catch {
    return iso;
  }
}

function invoiceStatusLabelEs(status: Invoice['status']): string {
  switch (status) {
    case 'PAID':
      return 'Pagada';
    case 'PARTIALLY_PAID':
      return 'Abono parcial';
    case 'OPEN':
      return 'Pendiente de pago';
    case 'DRAFT':
      return 'Borrador';
    case 'VOID':
      return 'Anulada';
    case 'UNCOLLECTIBLE':
      return 'Incobrable';
    case 'REFUNDED':
      return 'Reembolsada';
    case 'PARTIALLY_REFUNDED':
      return 'Reembolso parcial';
  }
}

function paymentSourceLabelEs(tx: PaymentTransaction): string {
  const src = tx.payment_source ?? (tx.gateway_provider === 'MANUAL' ? 'MANUAL' : 'GATEWAY');
  switch (src) {
    case 'VOUCHER':
      return 'Voucher';
    case 'GIFTCARD':
      return 'Giftcard';
    case 'CREDIT':
      return 'Saldo a favor';
    case 'MANUAL':
      switch (tx.payment_method_type?.toLowerCase()) {
        case 'cash':
          return 'Efectivo';
        case 'pos':
        case 'card_pos':
          return 'Tarjeta presencial (POS)';
        case 'bank_transfer':
        case 'transfer':
          return 'Transferencia bancaria';
        default:
          return 'Pago manual';
      }
    case 'GATEWAY':
    default:
      return tx.gateway_provider === 'MERCADOPAGO' ? 'Mercado Pago' : tx.gateway_provider;
  }
}

function resolveTaxLabel(invoice: Invoice): string {
  const taxedItems = invoice.items.filter((i) => i.tax_rate_bps > 0);
  if (taxedItems.length === 0) {
    return 'IVA / Impuestos';
  }
  const uniqueRates = Array.from(new Set(taxedItems.map((i) => i.tax_rate_bps)));
  const allIncluded = taxedItems.every((i) => i.tax_included);
  const allExcluded = taxedItems.every((i) => !i.tax_included);
  if (uniqueRates.length === 1) {
    const pct = (uniqueRates[0] / 100).toFixed(uniqueRates[0] % 100 === 0 ? 0 : 2);
    if (allIncluded) return `IVA (${pct}% incluido)`;
    if (allExcluded) return `IVA (${pct}%)`;
    return `IVA (${pct}%)`;
  }
  return allIncluded ? 'IVA / Impuestos (incluido)' : 'IVA / Impuestos';
}

export interface BuildInvoiceReceiptInput {
  invoice: Invoice;
  payments: PaymentTransaction[];
  client: Pick<Client, 'full_name' | 'email' | 'phone'> | null;
  recipientEmail: string;
  branding: {
    displayName: string;
    logoUrl?: string | null;
    primaryColor?: string | null;
  };
}

export function buildInvoiceReceiptHtml(input: BuildInvoiceReceiptInput): string {
  const { invoice, payments, client, recipientEmail, branding } = input;
  const decimals = invoice.minor_unit_decimals;
  const currency = invoice.currency;
  const amountDue = Math.max(0, invoice.total_amount - invoice.amount_paid);
  const safeBusinessName = escapeHtml(branding.displayName || 'Comprobante de pago');
  const safeLogoUrl = sanitizeHttpsLogoUrl(branding.logoUrl);
  const primaryColor =
    branding.primaryColor && /^#[0-9a-fA-F]{6}$/.test(branding.primaryColor)
      ? branding.primaryColor
      : '#059669';

  const safeInvoiceNumber = escapeHtml(invoice.invoice_number);
  const safeStatus = escapeHtml(invoiceStatusLabelEs(invoice.status));
  const safeClientName = escapeHtml(client?.full_name || 'Cliente');
  const safeClientEmail = escapeHtml(recipientEmail);
  const safeIssuedAt = escapeHtml(formatDateEs(invoice.created_at));
  const safeTaxLabel = escapeHtml(resolveTaxLabel(invoice));

  const itemRowsHtml = invoice.items
    .map((item) => {
      const desc = escapeHtml(item.description_snapshot);
      const sku = item.sku_snapshot ? `<div style="font-size:12px;color:#64748b;">SKU: ${escapeHtml(item.sku_snapshot)}</div>` : '';
      const discountNote =
        item.discount_amount_snapshot > 0
          ? `<div style="font-size:12px;color:#059669;">Desc: -${escapeHtml(formatMinorMoneyEs(item.discount_amount_snapshot, currency, decimals))}</div>`
          : '';
      const unitFormatted = escapeHtml(formatMinorMoneyEs(item.unit_price_snapshot, currency, decimals));
      const totalFormatted = escapeHtml(formatMinorMoneyEs(item.line_total, currency, decimals));
      return `<tr>
        <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:14px;">${desc}${sku}${discountNote}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;text-align:center;color:#334155;font-size:14px;">${item.quantity}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;text-align:right;color:#334155;font-size:14px;">${unitFormatted}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;color:#0f172a;font-size:14px;">${totalFormatted}</td>
      </tr>`;
    })
    .join('');

  const approvedPayments = payments.filter((p) => p.status === 'APPROVED');
  const paymentsSectionHtml =
    approvedPayments.length > 0
      ? `<div style="margin-top:24px;">
          <h3 style="margin:0 0 10px 0;font-size:14px;color:#0f172a;text-transform:uppercase;letter-spacing:0.04em;">Historial de abonos y pagos</h3>
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
            <thead>
              <tr style="background:#f8fafc;">
                <th style="padding:8px;text-align:left;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Fecha</th>
                <th style="padding:8px;text-align:left;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Medio</th>
                <th style="padding:8px;text-align:left;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Referencia</th>
                <th style="padding:8px;text-align:right;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Monto</th>
              </tr>
            </thead>
            <tbody>
              ${approvedPayments
                .map((p) => {
                  const dateText = escapeHtml(formatDateEs(p.processed_at ?? p.created_at));
                  const methodText = escapeHtml(paymentSourceLabelEs(p));
                  const refText = escapeHtml(p.reference?.trim() || '—');
                  const amtText = escapeHtml(
                    formatMinorMoneyEs(p.amount, p.currency, p.minor_unit_decimals),
                  );
                  return `<tr>
                    <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#334155;">${dateText}</td>
                    <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#334155;">${methodText}</td>
                    <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#475569;">${refText}</td>
                    <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${amtText}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`
      : '';

  const notesHtml = invoice.notes?.trim()
    ? `<div style="margin-top:20px;padding:12px 14px;background:#f8fafc;border-left:3px solid ${primaryColor};border-radius:4px;">
        <div style="font-size:12px;font-weight:600;color:#475569;margin-bottom:4px;">Notas</div>
        <div style="font-size:13px;color:#334155;white-space:pre-line;">${escapeHtml(invoice.notes.trim())}</div>
      </div>`
    : '';

  const discountRowHtml =
    invoice.discount_total > 0
      ? `<tr>
          <td style="padding:4px 0;font-size:14px;color:#059669;">Descuentos</td>
          <td style="padding:4px 0;text-align:right;font-size:14px;color:#059669;">-${escapeHtml(formatMinorMoneyEs(invoice.discount_total, currency, decimals))}</td>
        </tr>`
      : '';

  const logoHtml = safeLogoUrl
    ? `<img src="${escapeHtml(safeLogoUrl)}" alt="${safeBusinessName}" style="max-height:44px;max-width:180px;object-fit:contain;margin-bottom:8px;display:block;" />`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Comprobante ${safeInvoiceNumber}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e2e8f0;overflow:hidden;">
    <tr>
      <td style="padding:24px;border-bottom:3px solid ${primaryColor};">
        ${logoHtml}
        <h1 style="margin:0;font-size:20px;color:#0f172a;">${safeBusinessName}</h1>
        <p style="margin:6px 0 0 0;font-size:13px;color:#475569;">Comprobante N.º <strong>${safeInvoiceNumber}</strong> · Estado: <strong>${safeStatus}</strong></p>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
          <tr>
            <td style="vertical-align:top;font-size:13px;color:#334155;">
              <div style="font-size:12px;color:#64748b;text-transform:uppercase;">Cliente</div>
              <div style="font-weight:600;color:#0f172a;margin-top:2px;">${safeClientName}</div>
              <div>${safeClientEmail}</div>
            </td>
            <td style="vertical-align:top;text-align:right;font-size:13px;color:#334155;">
              <div style="font-size:12px;color:#64748b;text-transform:uppercase;">Fecha de emisión</div>
              <div style="font-weight:600;color:#0f172a;margin-top:2px;">${safeIssuedAt}</div>
            </td>
          </tr>
        </table>

        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <thead>
            <tr style="background:#f8fafc;">
              <th style="padding:8px;text-align:left;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Detalle</th>
              <th style="padding:8px;text-align:center;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Cant.</th>
              <th style="padding:8px;text-align:right;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Unitario</th>
              <th style="padding:8px;text-align:right;font-size:12px;color:#475569;border-bottom:1px solid #cbd5e1;">Total</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml}
          </tbody>
        </table>

        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;max-width:300px;margin-left:auto;">
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#475569;">Neto</td>
            <td style="padding:4px 0;text-align:right;font-size:14px;color:#0f172a;">${escapeHtml(formatMinorMoneyEs(invoice.subtotal, currency, decimals))}</td>
          </tr>
          ${discountRowHtml}
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#475569;">${safeTaxLabel}</td>
            <td style="padding:4px 0;text-align:right;font-size:14px;color:#0f172a;">${escapeHtml(formatMinorMoneyEs(invoice.tax_total, currency, decimals))}</td>
          </tr>
          <tr>
            <td style="padding:8px 0 4px 0;font-size:16px;font-weight:700;color:#0f172a;border-top:1px solid #cbd5e1;">Total</td>
            <td style="padding:8px 0 4px 0;text-align:right;font-size:16px;font-weight:700;color:#0f172a;border-top:1px solid #cbd5e1;">${escapeHtml(formatMinorMoneyEs(invoice.total_amount, currency, decimals))}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;font-size:13px;color:#059669;">Total abonado</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;font-weight:600;color:#059669;">${escapeHtml(formatMinorMoneyEs(invoice.amount_paid, currency, decimals))}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;font-size:14px;font-weight:600;color:${amountDue > 0 ? '#b45309' : '#0f172a'};">Saldo pendiente</td>
            <td style="padding:4px 0;text-align:right;font-size:14px;font-weight:700;color:${amountDue > 0 ? '#b45309' : '#0f172a'};">${escapeHtml(formatMinorMoneyEs(amountDue, currency, decimals))}</td>
          </tr>
        </table>

        ${paymentsSectionHtml}
        ${notesHtml}
      </td>
    </tr>
    <tr>
      <td style="padding:16px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;text-align:center;font-size:12px;color:#64748b;">
        ${escapeHtml(RECEIPT_LEGAL_FOOTER)}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildInvoiceReceiptText(input: BuildInvoiceReceiptInput): string {
  const { invoice, payments, client, branding } = input;
  const decimals = invoice.minor_unit_decimals;
  const currency = invoice.currency;
  const amountDue = Math.max(0, invoice.total_amount - invoice.amount_paid);
  const lines: string[] = [
    `${branding.displayName} — Comprobante ${invoice.invoice_number}`,
    `Estado: ${invoiceStatusLabelEs(invoice.status)}`,
    `Fecha: ${formatDateEs(invoice.created_at)}`,
    `Cliente: ${client?.full_name || 'Cliente'}`,
    '',
    'Detalle:',
    ...invoice.items.map(
      (i) =>
        `- ${i.description_snapshot} x${i.quantity}: ${formatMinorMoneyEs(i.line_total, currency, decimals)}`,
    ),
    '',
    `Neto: ${formatMinorMoneyEs(invoice.subtotal, currency, decimals)}`,
    ...(invoice.discount_total > 0
      ? [`Descuentos: -${formatMinorMoneyEs(invoice.discount_total, currency, decimals)}`]
      : []),
    `${resolveTaxLabel(invoice)}: ${formatMinorMoneyEs(invoice.tax_total, currency, decimals)}`,
    `Total: ${formatMinorMoneyEs(invoice.total_amount, currency, decimals)}`,
    `Total abonado: ${formatMinorMoneyEs(invoice.amount_paid, currency, decimals)}`,
    `Saldo pendiente: ${formatMinorMoneyEs(amountDue, currency, decimals)}`,
  ];

  const approved = payments.filter((p) => p.status === 'APPROVED');
  if (approved.length > 0) {
    lines.push('', 'Abonos registrados:');
    for (const p of approved) {
      lines.push(
        `- ${formatDateEs(p.processed_at ?? p.created_at)} | ${paymentSourceLabelEs(p)}${p.reference ? ` (${p.reference})` : ''}: ${formatMinorMoneyEs(p.amount, p.currency, p.minor_unit_decimals)}`,
      );
    }
  }

  lines.push('', RECEIPT_LEGAL_FOOTER);
  return lines.join('\n');
}

export interface SendInvoiceReceiptDeps {
  getInvoice?: (id: string, ctx: RequestContext) => Promise<Invoice>;
  listInvoicePayments?: (id: string, ctx: RequestContext) => Promise<PaymentTransaction[]>;
  getClient?: (id: string, ctx: RequestContext) => Promise<Client>;
  getTenant?: (tenantId: string, ctx: RequestContext) => Promise<Tenant>;
  sendEmail?: (
    cmd: Record<string, unknown>,
    opts: { ctx: RequestContext; idempotencyKey?: string },
  ) => Promise<EmailDelivery>;
  emitAudit?: (payload: AuditEventInput, ctx: RequestContext) => void;
}

export function createSendInvoiceReceiptHandler(deps?: SendInvoiceReceiptDeps) {
  const getInvoice = deps?.getInvoice ?? ((id, ctx) => billingClient.getInvoice(id, ctx));
  const listInvoicePayments =
    deps?.listInvoicePayments ?? ((id, ctx) => billingClient.listInvoicePayments(id, ctx));
  const getClient = deps?.getClient ?? ((id, ctx) => crmClient.getClient(id, ctx));
  const getTenant = deps?.getTenant ?? ((tenantId, ctx) => identityClient.getTenant(tenantId, { ctx }));
  const sendEmail =
    deps?.sendEmail ?? ((cmd, opts) => notificationsClient.sendEmail(cmd, opts));
  const emitAudit =
    deps?.emitAudit ??
    ((payload, ctx) => {
      telemetryClient.emitAuditEventAsync(payload, ctx);
    });

  return async (c: Context) => {
    const ctx = getCtx(c);

    if (!hasFeature(ctx.features, 'billing')) {
      return moduleDisabledResponse(c, 'billing');
    }
    if (!hasFeature(ctx.features, 'notifications')) {
      return moduleDisabledResponse(c, 'notifications');
    }

    if (!canReadBilling(ctx.roles) || !canSendNotifications(ctx.roles)) {
      return forbiddenResponse(
        c,
        'Se requieren permisos billing:read y notifications:send para enviar comprobantes por correo.',
      );
    }

    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, code: 'VALIDATION_ERROR', message: 'id debe ser un UUID válido' },
        422,
      );
    }

    const rawBody = await c.req.json().catch(() => ({}));
    const parsedBody = sendReceiptBodySchema.safeParse(rawBody ?? {});
    if (!parsedBody.success) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Correo destinatario inválido.',
          details: parsedBody.error.flatten().fieldErrors,
        },
        422,
      );
    }

    const [invoice, payments] = await Promise.all([
      getInvoice(id, ctx),
      listInvoicePayments(id, ctx),
    ]);

    let client: Client | null = null;
    if (invoice.client_id && hasFeature(ctx.features, 'crm')) {
      client = await getClient(invoice.client_id, ctx).catch(() => null);
    }

    const recipientEmail = parsedBody.data.email || client?.email?.trim() || '';
    if (!recipientEmail) {
      return c.json(
        {
          success: false,
          code: 'RECIPIENT_EMAIL_REQUIRED',
          message:
            'El cliente no tiene un correo electrónico registrado. Ingresa un correo destinatario para enviar el comprobante.',
        },
        422,
      );
    }

    const tenant = ctx.tenantId ? await getTenant(ctx.tenantId, ctx).catch(() => null) : null;
    const settings = tenant
      ? mergeTenantConfigWithDefaults(tenant.config)
      : DEFAULT_TENANT_SETTINGS;
    const displayName =
      settings.branding.displayName || tenant?.name || DEFAULT_TENANT_SETTINGS.branding.displayName;

    const receiptInput: BuildInvoiceReceiptInput = {
      invoice,
      payments,
      client,
      recipientEmail,
      branding: {
        displayName,
        logoUrl: sanitizeHttpsLogoUrl(settings.branding.logoUrl),
        primaryColor: settings.branding.primaryColor,
      },
    };

    const html = buildInvoiceReceiptHtml(receiptInput);
    const text = buildInvoiceReceiptText(receiptInput);
    const subject = `Comprobante ${invoice.invoice_number} — ${displayName}`;
    const idempotencyKey = c.req.header('idempotency-key')?.trim() || undefined;

    try {
      const delivery = await sendEmail(
        {
          to: [recipientEmail],
          subject,
          html,
          text,
          metadata: {
            source: 'billing.invoice.receipt',
            invoice_id: invoice.id,
            invoice_number: invoice.invoice_number,
          },
        },
        { ctx, idempotencyKey },
      );

      emitAudit(
        {
          event_name: 'billing.invoice.receipt_sent',
          resource_type: 'invoice',
          resource_id: invoice.id,
          client_id: invoice.client_id ?? null,
          properties: {
            invoice_number: invoice.invoice_number,
            delivery_id: delivery.id,
            recipient_email: recipientEmail,
          },
        },
        ctx,
      );

      return c.json({ success: true, data: delivery }, 201);
    } catch (err) {
      if (err instanceof UpstreamApiError && err.service === 'notifications-api') {
        const msgLower = err.message.toLowerCase();
        const codeUpper = (err.upstreamCode ?? '').toUpperCase();
        const isProviderMissing =
          err.status === 404 ||
          err.status === 503 ||
          codeUpper.includes('PROVIDER') ||
          codeUpper.includes('NOT_CONFIGURED') ||
          msgLower.includes('provider') ||
          msgLower.includes('config') ||
          msgLower.includes('no email');

        if (isProviderMissing) {
          return c.json(
            {
              success: false,
              code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
              message:
                'No hay un proveedor de correo configurado para este negocio. Configura Resend, Postmark o SMTP en el módulo de Notificaciones antes de enviar comprobantes.',
            },
            422,
          );
        }
      }
      throw err;
    }
  };
}
