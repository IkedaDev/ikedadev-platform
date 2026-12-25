import { Hono } from 'hono';
import { identityClient } from '../../clients/identityClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  createTenantApiKeySchema,
  createTenantUserSchema,
  createTenantWebhookSchema,
  updateTenantWebhookSchema,
} from './schemas.js';

export const accessAndWebhooksRoutes = new Hono();

// =============================================================================
// Tenant Users
// =============================================================================

// GET /api/platform/tenants/:id/users
accessAndWebhooksRoutes.get('/:id/users', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const users = await identityClient.listTenantUsers(id, ctx);
  return c.json({ success: true, data: users });
});

// POST /api/platform/tenants/:id/users
accessAndWebhooksRoutes.post('/:id/users', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = createTenantUserSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de usuario inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const created = await identityClient.createTenantUser(id, parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/platform/tenants/:id/users/:userId
accessAndWebhooksRoutes.delete('/:id/users/:userId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const userId = c.req.param('userId');
  if (!isValidUuid(id) || !isValidUuid(userId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y userId deben ser UUIDs válidos',
      },
      422,
    );
  }

  await identityClient.deleteTenantUser(id, userId, ctx);
  return c.json({ success: true, message: 'Usuario deshabilitado y eliminado' });
});

// =============================================================================
// Tenant API Keys
// =============================================================================

// GET /api/platform/tenants/:id/api-keys
accessAndWebhooksRoutes.get('/:id/api-keys', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const keys = await identityClient.listTenantApiKeys(id, ctx);
  return c.json({ success: true, data: keys });
});

// POST /api/platform/tenants/:id/api-keys
accessAndWebhooksRoutes.post('/:id/api-keys', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = createTenantApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de API Key inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const created = await identityClient.createTenantApiKey(id, parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/platform/tenants/:id/api-keys/:keyId
accessAndWebhooksRoutes.delete('/:id/api-keys/:keyId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const keyId = c.req.param('keyId');
  if (!isValidUuid(id) || !isValidUuid(keyId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y keyId deben ser UUIDs válidos',
      },
      422,
    );
  }

  await identityClient.revokeTenantApiKey(id, keyId, ctx);
  return c.json({ success: true, message: 'API Key revocada' });
});

// =============================================================================
// Tenant Lifecycle Deploy Hooks (Site Rebuild on features/status changes)
// =============================================================================

// GET /api/platform/tenants/:id/webhooks
accessAndWebhooksRoutes.get('/:id/webhooks', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const data = await identityClient.listTenantWebhooks(id, ctx);
  return c.json({ success: true, data });
});

// POST /api/platform/tenants/:id/webhooks
accessAndWebhooksRoutes.post('/:id/webhooks', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createTenantWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de Deploy Hook inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await identityClient.createTenantWebhook(id, parsed.data, ctx);
  return c.json({ success: true, data }, 201);
});

// POST /api/platform/tenants/:id/webhooks/flush
accessAndWebhooksRoutes.post('/:id/webhooks/flush', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  const data = await identityClient.flushAllTenantWebhooks(id, ctx);
  return c.json({ success: true, data });
});

// PATCH /api/platform/tenants/:id/webhooks/:webhookId
accessAndWebhooksRoutes.patch('/:id/webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateTenantWebhookSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de Deploy Hook inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  const data = await identityClient.updateTenantWebhook(id, webhookId, parsed.data, ctx);
  return c.json({ success: true, data });
});

// DELETE /api/platform/tenants/:id/webhooks/:webhookId
accessAndWebhooksRoutes.delete('/:id/webhooks/:webhookId', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  await identityClient.deleteTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, message: 'Deploy Hook eliminado' });
});

// POST /api/platform/tenants/:id/webhooks/:webhookId/test
accessAndWebhooksRoutes.post('/:id/webhooks/:webhookId/test', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const data = await identityClient.testTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, data });
});

// POST /api/platform/tenants/:id/webhooks/:webhookId/flush
accessAndWebhooksRoutes.post('/:id/webhooks/:webhookId/flush', async (c) => {
  const ctx = getCtx(c);
  const id = c.req.param('id');
  const webhookId = c.req.param('webhookId');
  if (!isValidUuid(id) || !isValidUuid(webhookId)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id y webhookId deben ser UUIDs válidos',
      },
      422,
    );
  }
  const data = await identityClient.flushTenantWebhook(id, webhookId, ctx);
  return c.json({ success: true, data });
});
