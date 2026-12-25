import type { TenantFeatures } from '../../types/api';

export function formatRoleLabel(roles: string[]): string {
  if (roles.includes('platform:admin')) {
    return 'Plataforma';
  }
  if (roles.includes('tenant:admin')) {
    return 'Administrador';
  }
  return 'Colaborador';
}

export interface UserScopeOption {
  scope: string;
  label: string;
  description: string;
}

export interface UserScopeGroup {
  id: string;
  label: string;
  featureKey?: keyof Omit<TenantFeatures, 'content'>;
  requiresAnyFeature?: Array<keyof Omit<TenantFeatures, 'content'>>;
  options: UserScopeOption[];
}

export const USER_SCOPE_GROUPS: UserScopeGroup[] = [
  {
    id: 'crm',
    label: 'Clientes',
    featureKey: 'crm',
    options: [
      {
        scope: 'crm:write',
        label: 'Gestionar clientes',
        description: 'Crear, editar y eliminar clientes (la lectura viene incluida).',
      },
    ],
  },
  {
    id: 'bookings',
    label: 'Agenda y Reservas',
    featureKey: 'bookings',
    options: [
      {
        scope: 'bookings:write',
        label: 'Gestionar reservas',
        description: 'Crear, confirmar, cancelar y eliminar reservas (activa Agenda automáticamente).',
      },
      {
        scope: 'events:write',
        label: 'Gestionar calendarios y eventos',
        description: 'Crear calendarios, bloquear horarios y agendar eventos.',
      },
    ],
  },
  {
    id: 'catalog',
    label: 'Catálogo',
    featureKey: 'catalog',
    options: [
      {
        scope: 'catalog:write',
        label: 'Gestionar catálogo',
        description: 'Crear, editar y eliminar servicios, productos y categorías.',
      },
    ],
  },
  {
    id: 'blog',
    label: 'Blog',
    featureKey: 'blog',
    options: [
      {
        scope: 'content:blog:read',
        label: 'Leer',
        description: 'Acceder a artículos, revisiones y taxonomías del blog en modo lectura.',
      },
      {
        scope: 'content:blog:write',
        label: 'Escribir',
        description: 'Crear y editar borradores (DRAFT) y gestionar categorías y etiquetas.',
      },
      {
        scope: 'content:blog:publish',
        label: 'Publicar',
        description: 'Publicar, programar, archivar, editar publicados y eliminar artículos.',
      },
    ],
  },
  {
    id: 'site_sections',
    label: 'Mi Sitio Web',
    featureKey: 'site_sections',
    options: [
      {
        scope: 'content:sections:read',
        label: 'Leer',
        description: 'Consultar secciones dinámicas publicadas y borradores del sitio web.',
      },
      {
        scope: 'content:sections:write',
        label: 'Escribir',
        description: 'Editar el contenido de secciones en estado borrador (DRAFT).',
      },
      {
        scope: 'content:sections:publish',
        label: 'Publicar',
        description: 'Crear secciones, editar estructura no bloqueada, publicar y eliminar.',
      },
    ],
  },
  {
    id: 'gallery',
    label: 'Galería',
    featureKey: 'gallery',
    options: [
      {
        scope: 'content:gallery:read',
        label: 'Leer',
        description: 'Consultar galerías publicadas, borradores y sus imágenes.',
      },
      {
        scope: 'content:gallery:write',
        label: 'Escribir',
        description: 'Crear y editar galerías e imágenes únicamente en estado borrador (DRAFT).',
      },
      {
        scope: 'content:gallery:publish',
        label: 'Publicar',
        description: 'Publicar/despublicar, editar o reordenar galerías publicadas y eliminar galerías.',
      },
    ],
  },
  {
    id: 'content_webhooks',
    label: 'Deploy Hooks (SSG)',
    requiresAnyFeature: ['blog', 'site_sections', 'gallery'],
    options: [
      {
        scope: 'content:webhooks:read',
        label: 'Leer',
        description: 'Listar webhooks de despliegue configurados para el sitio.',
      },
      {
        scope: 'content:webhooks:write',
        label: 'Gestionar',
        description: 'Crear, editar, probar, publicar cambios pendientes y eliminar Deploy Hooks.',
      },
    ],
  },
  {
    id: 'media',
    label: 'Biblioteca de Medios',
    featureKey: 'media',
    options: [
      {
        scope: 'media:read',
        label: 'Ver medios',
        description: 'Explorar la biblioteca de imágenes y archivos del negocio.',
      },
      {
        scope: 'media:write',
        label: 'Subir archivos',
        description: 'Subir imágenes a la biblioteca (excluye branding corporativo).',
      },
      {
        scope: 'media:delete',
        label: 'Eliminar archivos',
        description: 'Eliminar archivos de la biblioteca de medios.',
      },
    ],
  },
  {
    id: 'customer_auth',
    label: 'Acceso Clientes (B2C)',
    featureKey: 'customer_auth',
    options: [
      {
        scope: 'customer_auth:read',
        label: 'Ver configuración y cuentas',
        description: 'Consultar métodos de acceso, proveedores OAuth (sin secretos) y cuentas B2C.',
      },
      {
        scope: 'customer_auth:write',
        label: 'Administrar acceso B2C',
        description:
          'Editar políticas, configurar login social, suspender cuentas, revocar sesiones y vincular CRM.',
      },
    ],
  },
  {
    id: 'telemetry',
    label: 'Actividad',
    featureKey: 'telemetry',
    options: [
      {
        scope: 'telemetry:read',
        label: 'Ver actividad',
        description: 'Consultar métricas y línea de tiempo de actividad.',
      },
      {
        scope: 'telemetry:write',
        label: 'Registrar actividad',
        description: 'Enviar eventos de seguimiento y auditoría.',
      },
    ],
  },
];

export const USER_SCOPE_LABELS = new Map<string, string>(
  USER_SCOPE_GROUPS.flatMap((g) => g.options.map((o) => [o.scope, o.label] as const)),
);

const DEFAULT_COLLABORATOR_SCOPES: readonly string[] = [
  'crm:write',
  'bookings:write',
  'events:write',
  'content:blog:read',
  'content:blog:write',
  'content:sections:read',
  'content:sections:write',
  'media:read',
  'media:write',
];

export function isUserScopeGroupInactive(
  group: UserScopeGroup,
  features?: TenantFeatures,
): boolean {
  if (!features) return false;
  if (group.requiresAnyFeature && group.requiresAnyFeature.length > 0) {
    return group.requiresAnyFeature.every((k) => features[k] === false);
  }
  if (group.featureKey) {
    if (
      group.featureKey === 'gallery' ||
      group.featureKey === 'billing' ||
      group.featureKey === 'notifications' ||
      group.featureKey === 'offers' ||
      group.featureKey === 'customer_auth'
    ) {
      return features[group.featureKey] !== true;
    }
    return features[group.featureKey] === false;
  }
  return false;
}

export function getDefaultScopesForFeatures(features?: TenantFeatures): string[] {
  const allowed = new Set(
    USER_SCOPE_GROUPS.filter((g) => !isUserScopeGroupInactive(g, features)).flatMap((g) =>
      g.options.map((o) => o.scope),
    ),
  );
  return DEFAULT_COLLABORATOR_SCOPES.filter((s) => allowed.has(s));
}

export function extractGranularScopes(roles: string[]): string[] {
  return roles.filter(
    (r) =>
      r !== 'tenant:member' &&
      r !== 'staff' &&
      r !== 'tenant:admin' &&
      r !== 'platform:admin' &&
      r !== '*' &&
      USER_SCOPE_LABELS.has(r),
  );
}

export function toggleUserScope(current: string[], scope: string): string[] {
  const next = new Set(current);
  const adding = !next.has(scope);

  if (adding) {
    next.add(scope);
    // Booking creation requires both bookings:write and events:write
    if (scope === 'bookings:write') {
      next.add('events:write');
    }
    if (scope === 'content:blog:write') {
      next.add('content:blog:read');
    }
    if (scope === 'content:blog:publish') {
      next.add('content:blog:read');
      next.add('content:blog:write');
    }
    if (scope === 'content:sections:write') {
      next.add('content:sections:read');
    }
    if (scope === 'content:sections:publish') {
      next.add('content:sections:read');
      next.add('content:sections:write');
    }
    if (scope === 'content:gallery:write') {
      next.add('content:gallery:read');
    }
    if (scope === 'content:gallery:publish') {
      next.add('content:gallery:read');
      next.add('content:gallery:write');
    }
    if (scope === 'content:webhooks:write') {
      next.add('content:webhooks:read');
    }
    if (scope === 'media:write') {
      next.add('media:read');
    }
    if (scope === 'media:delete') {
      next.add('media:read');
      next.add('media:write');
    }
    if (scope === 'customer_auth:write') {
      next.add('customer_auth:read');
    }
  } else {
    next.delete(scope);
    if (scope === 'events:write') {
      next.delete('bookings:write');
    }
    if (scope === 'content:blog:read') {
      next.delete('content:blog:write');
      next.delete('content:blog:publish');
    }
    if (scope === 'content:blog:write') {
      next.delete('content:blog:publish');
    }
    if (scope === 'content:sections:read') {
      next.delete('content:sections:write');
      next.delete('content:sections:publish');
    }
    if (scope === 'content:sections:write') {
      next.delete('content:sections:publish');
    }
    if (scope === 'content:gallery:read') {
      next.delete('content:gallery:write');
      next.delete('content:gallery:publish');
    }
    if (scope === 'content:gallery:write') {
      next.delete('content:gallery:publish');
    }
    if (scope === 'content:webhooks:read') {
      next.delete('content:webhooks:write');
    }
    if (scope === 'media:read') {
      next.delete('media:write');
      next.delete('media:delete');
    }
    if (scope === 'media:write') {
      next.delete('media:delete');
    }
    if (scope === 'customer_auth:read') {
      next.delete('customer_auth:write');
    }
  }

  return Array.from(next);
}
