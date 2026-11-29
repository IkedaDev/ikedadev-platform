import { Hono } from 'hono';
import { z } from 'zod';
import {
  canReadIdentityUsers,
  forbiddenResponse,
  isTenantAdmin,
} from '../auth/permissions.js';
import { identityClient } from '../clients/identityClient.js';
import { getAuthRequestContext as getCtx } from '../middleware/auth.js';

const createUserSchema = z.object({
  email: z.string().email('Email inválido'),
  full_name: z.string().trim().min(1, 'El nombre completo es obligatorio'),
  initial_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  temporary_password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres')
    .max(128)
    .optional(),
  roles: z.array(z.string()).optional().default(['tenant:member']),
  must_change_password: z.boolean().optional(),
});

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio'),
  scopes: z.array(z.string()).optional().default([]),
  expires_at: z.string().datetime().optional().nullable(),
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const identityRoutes = new Hono();

// GET /api/identity/users
identityRoutes.get('/users', async (c) => {
  const ctx = getCtx(c);
  if (!canReadIdentityUsers(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para ver los usuarios de la organización.',
    );
  }
  const users = await identityClient.listUsers(ctx);
  return c.json({ success: true, data: users });
});

// POST /api/identity/users
identityRoutes.post('/users', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin para crear usuarios.',
      },
      403,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de usuario inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await identityClient.createUser(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/identity/users/:id
identityRoutes.delete('/users/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin para eliminar usuarios.',
      },
      403,
    );
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  await identityClient.deleteUser(id, ctx);
  return c.json({ success: true, message: 'Usuario deshabilitado y eliminado' });
});

// GET /api/identity/api-keys
identityRoutes.get('/api-keys', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin para listar API Keys.',
      },
      403,
    );
  }
  const keys = await identityClient.listApiKeys(ctx);
  return c.json({ success: true, data: keys });
});

// POST /api/identity/api-keys
identityRoutes.post('/api-keys', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin para crear API Keys.',
      },
      403,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        message: 'Datos de API Key inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }
  const created = await identityClient.createApiKey(parsed.data, ctx);
  return c.json({ success: true, data: created }, 201);
});

// DELETE /api/identity/api-keys/:id
identityRoutes.delete('/api-keys/:id', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return c.json(
      {
        success: false,
        code: 'FORBIDDEN',
        message: 'Se requiere rol tenant:admin para revocar API Keys.',
      },
      403,
    );
  }
  const id = c.req.param('id');
  if (!UUID_REGEX.test(id)) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'id debe ser un UUID válido',
      },
      422,
    );
  }
  await identityClient.revokeApiKey(id, ctx);
  return c.json({ success: true, message: 'API Key revocada' });
});
