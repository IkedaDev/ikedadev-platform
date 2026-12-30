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
        scope: 'crm:read',
        label: 'Ver clientes',
        description: 'Consultar, buscar y exportar clientes, etiquetas y campos personalizados.',
      },
      {
        scope: 'crm:write',
        label: 'Gestionar clientes',
        description: 'Crear, editar, importar y eliminar clientes (incluye lectura).',
      },
    ],
  },
  {
    id: 'bookings',
    label: 'Agenda y Reservas',
    featureKey: 'bookings',
    options: [
      {
        scope: 'bookings:read',
        label: 'Ver reservas',
        description: 'Consultar el calendario y el listado de reservas del negocio.',
      },
      {
        scope: 'bookings:write',
        label: 'Gestionar reservas',
        description:
          'Crear, confirmar, cancelar y eliminar reservas (incluye agenda, clientes y catálogo en lectura).',
      },
      {
        scope: 'events:read',
        label: 'Ver calendarios y eventos',
        description: 'Consultar calendarios, disponibilidad y eventos agendados.',
      },
      {
        scope: 'events:write',
        label: 'Gestionar calendarios y eventos',
        description: 'Bloquear horarios y crear o editar eventos del calendario (incluye lectura).',
      },
    ],
  },
  {
    id: 'catalog',
    label: 'Catálogo',
    featureKey: 'catalog',
    options: [
      {
        scope: 'catalog:read',
        label: 'Ver catálogo',
        description: 'Consultar categorías, servicios, productos y variantes.',
      },
      {
        scope: 'catalog:write',
        label: 'Gestionar catálogo',
        description: 'Crear, editar y eliminar servicios, productos y categorías (incluye lectura).',
      },
    ],
  },
  {
    id: 'catalog_webhooks',
    label: 'Deploy Hooks de Catálogo',
    featureKey: 'catalog',
    options: [
      {
        scope: 'catalog:webhooks:read',
        label: 'Ver webhooks de catálogo',
        description: 'Consultar webhooks de reconstrucción asociados a cambios del catálogo.',
      },
      {
        scope: 'catalog:webhooks:write',
        label: 'Gestionar webhooks de catálogo',
        description: 'Crear, editar, probar y eliminar webhooks de despliegue del catálogo (incluye lectura).',
      },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventario',
    featureKey: 'inventory',
    options: [
      {
        scope: 'inventory:read',
        label: 'Ver inventario',
        description:
          'Consultar stock por bodega, KPIs, reservas activas y el historial Kardex.',
      },
      {
        scope: 'inventory:write',
        label: 'Operar inventario',
        description:
          'Registrar entradas/salidas operativas (IN/OUT) y confirmar o liberar reservas (incluye lectura). Ajustes manuales, transferencias y bodegas son exclusivos de administradores.',
      },
    ],
  },
  {
    id: 'billing',
    label: 'Cobros y Facturación',
    featureKey: 'billing',
    options: [
      {
        scope: 'billing:read',
        label: 'Ver cobros y facturas',
        description: 'Consultar cobros, facturas, suscripciones y métricas de ingresos.',
      },
      {
        scope: 'billing:write',
        label: 'Gestionar cobros y facturas',
        description: 'Registrar cobros, emitir facturas y gestionar suscripciones de clientes (incluye lectura).',
      },
      {
        scope: 'billing:refund',
        label: 'Emitir reembolsos',
        description: 'Procesar reembolsos totales o parciales sobre pagos completados (incluye lectura).',
      },
      {
        scope: 'billing:gateways:write',
        label: 'Configurar pasarelas de pago',
        description: 'Configurar y actualizar credenciales de pasarelas de cobro como Mercado Pago (incluye lectura).',
      },
    ],
  },
  {
    id: 'offers',
    label: 'Ofertas y Cupones',
    featureKey: 'offers',
    options: [
      {
        scope: 'offers:read',
        label: 'Ver ofertas y cupones',
        description: 'Consultar promociones, cupones, horarios Happy Hour e historial de canjes.',
      },
      {
        scope: 'offers:redeem',
        label: 'Canjear cupones',
        description: 'Evaluar y canjear cupones o promociones para clientes (incluye lectura).',
      },
      {
        scope: 'offers:write',
        label: 'Gestionar ofertas y cupones',
        description: 'Crear, editar, activar/pausar y eliminar promociones y cupones (incluye lectura y canje).',
      },
    ],
  },
  {
    id: 'offers_webhooks',
    label: 'Deploy Hooks de Ofertas',
    featureKey: 'offers',
    options: [
      {
        scope: 'offers:webhooks:read',
        label: 'Ver webhooks de ofertas',
        description: 'Consultar webhooks de reconstrucción asociados a promociones y cupones.',
      },
      {
        scope: 'offers:webhooks:write',
        label: 'Gestionar webhooks de ofertas',
        description: 'Crear, editar, probar y eliminar webhooks de despliegue de ofertas (incluye lectura).',
      },
    ],
  },
  {
    id: 'notifications',
    label: 'Notificaciones (Email)',
    featureKey: 'notifications',
    options: [
      {
        scope: 'notifications:read',
        label: 'Ver notificaciones y plantillas',
        description: 'Consultar envíos recientes, estado de entregas y plantillas de correo.',
      },
      {
        scope: 'notifications:send',
        label: 'Enviar correos',
        description: 'Enviar correos transaccionales, comprobantes y notificaciones a clientes (incluye lectura).',
      },
      {
        scope: 'notifications:config:write',
        label: 'Configurar correo y plantillas',
        description: 'Editar proveedor SMTP/Resend/Postmark y personalizar plantillas de correo (incluye lectura y envío).',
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
  'crm:read',
  'crm:write',
  'catalog:read',
  'bookings:read',
  'bookings:write',
  'events:read',
  'events:write',
  'billing:read',
  'billing:write',
  'offers:read',
  'offers:redeem',
  'notifications:read',
  'notifications:send',
  'content:blog:read',
  'content:blog:write',
  'content:sections:read',
  'content:sections:write',
  'media:read',
  'media:write',
];

const READ_ONLY_COLLABORATOR_SCOPES: readonly string[] = [
  'crm:read',
  'catalog:read',
  'bookings:read',
  'events:read',
  'billing:read',
  'offers:read',
  'inventory:read',
  'notifications:read',
  'content:blog:read',
  'content:sections:read',
  'content:gallery:read',
  'media:read',
  'customer_auth:read',
  'telemetry:read',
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
      group.featureKey === 'inventory' ||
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

export function getReadOnlyScopesForFeatures(features?: TenantFeatures): string[] {
  const allowed = new Set(
    USER_SCOPE_GROUPS.filter((g) => !isUserScopeGroupInactive(g, features)).flatMap((g) =>
      g.options.map((o) => o.scope),
    ),
  );
  return READ_ONLY_COLLABORATOR_SCOPES.filter((s) => allowed.has(s));
}

const BASE_ROLE_TOKENS = new Set([
  'tenant:member',
  'staff',
  'tenant:admin',
  'platform:admin',
  '*',
]);

export function extractGranularScopes(roles: string[]): string[] {
  return roles.filter((r) => !BASE_ROLE_TOKENS.has(r) && USER_SCOPE_LABELS.has(r));
}

export function extractUncatalogedScopes(roles: string[]): string[] {
  return roles
    .map((r) => r.trim())
    .filter((r) => Boolean(r) && !BASE_ROLE_TOKENS.has(r) && !USER_SCOPE_LABELS.has(r));
}

export function buildCollaboratorRoles(
  selectedScopes: string[],
  existingRoles: readonly string[] = [],
): string[] {
  const preservedUncataloged = extractUncatalogedScopes([...existingRoles]);
  return Array.from(new Set(['tenant:member', ...selectedScopes, ...preservedUncataloged]));
}

export function toggleUserScope(current: string[], scope: string): string[] {
  const next = new Set(current);
  const adding = !next.has(scope);

  if (adding) {
    next.add(scope);
    if (scope === 'crm:write') {
      next.add('crm:read');
    }
    if (scope === 'catalog:write') {
      next.add('catalog:read');
    }
    if (scope === 'catalog:webhooks:write') {
      next.add('catalog:webhooks:read');
    }
    if (scope === 'events:write') {
      next.add('events:read');
    }
    // Viewing bookings calendar requires reading calendars/events
    if (scope === 'bookings:read') {
      next.add('events:read');
    }
    // Booking creation requires bookings:read, events:write/read, crm:read (clients), and catalog:read (services)
    if (scope === 'bookings:write') {
      next.add('bookings:read');
      next.add('events:read');
      next.add('events:write');
      next.add('crm:read');
      next.add('catalog:read');
    }
    if (
      scope === 'billing:write' ||
      scope === 'billing:refund' ||
      scope === 'billing:gateways:write'
    ) {
      next.add('billing:read');
    }
    if (scope === 'offers:redeem') {
      next.add('offers:read');
    }
    if (scope === 'offers:write') {
      next.add('offers:read');
      next.add('offers:redeem');
    }
    if (scope === 'offers:webhooks:write') {
      next.add('offers:webhooks:read');
    }
    if (scope === 'inventory:write') {
      next.add('inventory:read');
    }
    if (scope === 'notifications:send') {
      next.add('notifications:read');
    }
    if (scope === 'notifications:config:write') {
      next.add('notifications:read');
      next.add('notifications:send');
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
    if (scope === 'crm:read') {
      next.delete('crm:write');
      next.delete('bookings:write');
    }
    if (scope === 'catalog:read') {
      next.delete('catalog:write');
      next.delete('bookings:write');
    }
    if (scope === 'catalog:webhooks:read') {
      next.delete('catalog:webhooks:write');
    }
    if (scope === 'bookings:read') {
      next.delete('bookings:write');
    }
    if (scope === 'events:read') {
      next.delete('events:write');
      next.delete('bookings:read');
      next.delete('bookings:write');
    }
    if (scope === 'events:write') {
      next.delete('bookings:write');
    }
    if (scope === 'billing:read') {
      next.delete('billing:write');
      next.delete('billing:refund');
      next.delete('billing:gateways:write');
    }
    if (scope === 'offers:read') {
      next.delete('offers:redeem');
      next.delete('offers:write');
    }
    if (scope === 'offers:redeem') {
      next.delete('offers:write');
    }
    if (scope === 'offers:webhooks:read') {
      next.delete('offers:webhooks:write');
    }
    if (scope === 'inventory:read') {
      next.delete('inventory:write');
    }
    if (scope === 'notifications:read') {
      next.delete('notifications:send');
      next.delete('notifications:config:write');
    }
    if (scope === 'notifications:send') {
      next.delete('notifications:config:write');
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
