import { Hono } from 'hono';
import { z } from 'zod';
import {
  canReadIdentityUsers,
  forbiddenResponse,
  isPlatformAdmin,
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

const SCOPE_IDENTIFIER_REGEX = /^[a-zA-Z0-9:_-]{1,64}$/;

const ALLOWED_API_KEY_SCOPES = new Set<string>([
  // Content — Blog
  'content:blog:read',
  'content:blog:write',
  'content:blog:publish',
  // Content — Site Sections
  'content:sections:read',
  'content:sections:write',
  'content:sections:publish',
  // Content — Gallery
  'content:gallery:read',
  'content:gallery:write',
  'content:gallery:publish',
  // Content — Deploy Hooks
  'content:webhooks:read',
  'content:webhooks:write',
  // Content — Legacy broad scopes (backwards compatibility)
  'content:read',
  'content:write',
  'content:publish',
  // Media
  'media:read',
  'media:write',
  'media:delete',
  // CRM
  'crm:read',
  'crm:write',
  // Catalog
  'catalog:read',
  'catalog:write',
  'catalog:webhooks:read',
  'catalog:webhooks:write',
  // Events
  'events:read',
  'events:write',
  // Bookings
  'bookings:read',
  'bookings:write',
  // Telemetry
  'telemetry:read',
  'telemetry:write',
  // Billing
  'billing:read',
  'billing:write',
  'billing:refund',
  'billing:gateways:write',
  // Notifications
  'notifications:read',
  'notifications:send',
  'notifications:config:write',
  // Offers & Coupons
  'offers:read',
  'offers:redeem',
  'offers:write',
  'offers:webhooks:read',
  'offers:webhooks:write',
  // Identity
  'identity:read',
  'identity:write',
  // Customer Auth (B2C)
  'customer_auth:read',
  'customer_auth:write',
]);

function isPrivilegedApiKeyScope(scope: string): boolean {
  const lower = scope.toLowerCase();
  return lower === 'platform:admin' || lower === 'tenant:admin' || scope === '*';
}

const ALLOWED_USER_GRANULAR_SCOPES = new Set<string>(
  Array.from(ALLOWED_API_KEY_SCOPES).filter((s) => !s.startsWith('identity:')),
);

const updateUserRolesSchema = z.object({
  roles: z
    .array(z.string().trim().min(1))
    .min(1, 'Debes asignar al menos un rol')
    .max(64, 'Máximo 64 roles/permisos por usuario'),
});

function validateUserRolesPayload(
  rawRoles: string[],
  opts: { callerIsPlatformAdmin: boolean; mode: 'create' | 'update' },
):
  | { ok: true; roles: string[] }
  | { ok: false; status: 400 | 403; code: string; message: string } {
  const normalized: string[] = [];
  for (const raw of rawRoles) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (trimmed === '*') {
      return {
        ok: false,
        status: 403,
        code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
        message: 'No está permitido asignar el comodín "*" a una cuenta de usuario.',
      };
    }
    if (!trimmed || !SCOPE_IDENTIFIER_REGEX.test(trimmed)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ROLE',
        message: `Identificador de rol o permiso inválido: "${raw}".`,
      };
    }
    if (lower === 'platform:admin') {
      if (!opts.callerIsPlatformAdmin) {
        return {
          ok: false,
          status: 403,
          code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
          message: 'Solo un platform:admin puede asignar el rol platform:admin.',
        };
      }
    } else if (lower === 'tenant:admin') {
      if (opts.mode === 'update' && !opts.callerIsPlatformAdmin) {
        return {
          ok: false,
          status: 403,
          code: 'PRIVILEGE_ESCALATION_FORBIDDEN',
          message: 'Solo un platform:admin puede promover a un usuario a administrador.',
        };
      }
    } else if (
      trimmed !== 'tenant:member' &&
      trimmed !== 'staff' &&
      !ALLOWED_USER_GRANULAR_SCOPES.has(trimmed)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'DISALLOWED_SCOPE',
        message: `Permiso no permitido para cuentas de usuario: "${trimmed}".`,
      };
    }

    if (!normalized.includes(trimmed)) {
      normalized.push(trimmed);
    }
  }
  return { ok: true, roles: normalized };
}

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la API Key es obligatorio'),
  scopes: z
    .array(z.string().trim())
    .min(1, 'Debes seleccionar al menos un permiso para la API Key')
    .max(64, 'Máximo 64 permisos por API Key'),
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
  const validatedRoles = validateUserRolesPayload(parsed.data.roles, {
    callerIsPlatformAdmin: isPlatformAdmin(ctx.roles),
    mode: 'create',
  });
  if (!validatedRoles.ok) {
    return c.json(
      {
        success: false,
        code: validatedRoles.code,
        message: validatedRoles.message,
      },
      validatedRoles.status,
    );
  }
  const created = await identityClient.createUser(
    { ...parsed.data, roles: validatedRoles.roles },
    ctx,
  );
  return c.json({ success: true, data: created }, 201);
});

// PATCH /api/identity/users/:id/roles
identityRoutes.patch('/users/:id/roles', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol tenant:admin o platform:admin para modificar permisos de usuarios.',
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
  const raw = await c.req.json().catch(() => null);
  const parsed = updateUserRolesSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Lista de roles inválida',
      },
      400,
    );
  }
  const validatedRoles = validateUserRolesPayload(parsed.data.roles, {
    callerIsPlatformAdmin: isPlatformAdmin(ctx.roles),
    mode: 'update',
  });
  if (!validatedRoles.ok) {
    return c.json(
      {
        success: false,
        code: validatedRoles.code,
        message: validatedRoles.message,
      },
      validatedRoles.status,
    );
  }
  const updated = await identityClient.updateUserRoles(id, validatedRoles.roles, ctx);
  return c.json({ success: true, data: updated });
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

// GET /api/identity/api-keys/scopes
identityRoutes.get('/api-keys/scopes', async (c) => {
  const ctx = getCtx(c);
  if (!isTenantAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Se requiere rol tenant:admin para consultar el catálogo de permisos.',
    );
  }
  const catalog = await identityClient.listApiKeyScopes(ctx);
  return c.json({ success: true, data: catalog });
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
        code: 'VALIDATION_ERROR',
        message: 'Datos de API Key inválidos',
        errors: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const normalizedScopes: string[] = [];
  for (const scope of parsed.data.scopes) {
    if (isPrivilegedApiKeyScope(scope)) {
      return forbiddenResponse(
        c,
        `El permiso "${scope}" no está permitido para API Keys.`,
      );
    }
    if (!SCOPE_IDENTIFIER_REGEX.test(scope) || !ALLOWED_API_KEY_SCOPES.has(scope)) {
      return c.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          message: `Permiso no válido o no permitido: "${scope}"`,
          errors: { scopes: [`Permiso no permitido: ${scope}`] },
        },
        422,
      );
    }
    if (!normalizedScopes.includes(scope)) {
      normalizedScopes.push(scope);
    }
  }

  const created = await identityClient.createApiKey(
    {
      ...parsed.data,
      scopes: normalizedScopes,
    },
    ctx,
  );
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
