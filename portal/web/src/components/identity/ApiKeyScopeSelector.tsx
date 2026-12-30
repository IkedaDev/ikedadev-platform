import { ChevronDown, ChevronRight, Eraser, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ApiKeyScopeCatalog,
  ScopeApiGroup,
  ScopeFeatureGroup,
  TenantFeatures,
} from '../../types/api';
import { Button, Checkbox, StatusBadge } from '../../ui';

export interface ScopePreset {
  id: string;
  label: string;
  description: string;
  scopes: string[];
}

export const API_KEY_SCOPE_PRESETS: ScopePreset[] = [
  {
    id: 'astro-site',
    label: 'Web Astro — Solo Sitio Web',
    description: 'Lectura exclusiva de secciones dinámicas',
    scopes: ['content:sections:read'],
  },
  {
    id: 'astro-blog-site',
    label: 'Web Astro — Contenido (Sitio, Blog y Galería)',
    description: 'Lectura de secciones dinámicas, blog y galerías activas',
    scopes: ['content:blog:read', 'content:sections:read', 'content:gallery:read'],
  },
  {
    id: 'astro-site-catalog-offers',
    label: 'Web Astro — Sitio + Catálogo + Ofertas',
    description: 'Solo lectura de secciones dinámicas, blog, catálogo y promociones públicas',
    scopes: ['content:sections:read', 'content:blog:read', 'catalog:read', 'offers:read'],
  },
  {
    id: 'booking-bot',
    label: 'BFF / Bot de Reservas',
    description: 'Catálogo, agenda, CRM y reservas completas',
    scopes: [
      'catalog:read',
      'events:read',
      'events:write',
      'crm:read',
      'crm:write',
      'bookings:read',
      'bookings:write',
    ],
  },
  {
    id: 'ssr-customer-portal',
    label: 'Web SSR / BFF — Acceso Clientes (B2C)',
    description: 'Emisión server-to-server de OTP, verificación de correo y recuperación B2C',
    scopes: ['customer_auth:read', 'customer_auth:write'],
  },
];

const FALLBACK_SCOPE_GROUPS: ScopeApiGroup[] = [
  {
    api: 'content',
    label: 'Contenido',
    feature_flag: null,
    features: [
      {
        id: 'blog',
        label: 'Blog (Artículos, Revisiones y Taxonomías)',
        feature_flag: 'blog',
        scopes: [
          {
            scope: 'content:blog:read',
            api: 'content',
            feature: 'blog',
            action: 'read',
            description: 'Leer artículos, categorías, etiquetas, revisiones y tokens de vista previa.',
          },
          {
            scope: 'content:blog:write',
            api: 'content',
            feature: 'blog',
            action: 'write',
            description: 'Crear y editar borradores (DRAFT) y gestionar categorías y etiquetas.',
          },
          {
            scope: 'content:blog:publish',
            api: 'content',
            feature: 'blog',
            action: 'publish',
            description: 'Publicar, programar, archivar, restaurar revisiones, editar publicados y eliminar artículos.',
          },
        ],
      },
      {
        id: 'sections',
        label: 'Mi Sitio Web (Secciones Dinámicas)',
        feature_flag: 'site_sections',
        scopes: [
          {
            scope: 'content:sections:read',
            api: 'content',
            feature: 'sections',
            action: 'read',
            description: 'Leer secciones publicadas y borradores del sitio web.',
          },
          {
            scope: 'content:sections:write',
            api: 'content',
            feature: 'sections',
            action: 'write',
            description: 'Editar el contenido de secciones en estado borrador (DRAFT).',
          },
          {
            scope: 'content:sections:publish',
            api: 'content',
            feature: 'sections',
            action: 'publish',
            description: 'Crear secciones, editar estructura no bloqueada, publicar/despublicar y eliminar.',
          },
        ],
      },
      {
        id: 'gallery',
        label: 'Galería (Álbumes e Imágenes)',
        feature_flag: 'gallery',
        scopes: [
          {
            scope: 'content:gallery:read',
            api: 'content',
            feature: 'gallery',
            action: 'read',
            description: 'Leer galerías publicadas, borradores y sus imágenes.',
          },
          {
            scope: 'content:gallery:write',
            api: 'content',
            feature: 'gallery',
            action: 'write',
            description: 'Crear y editar galerías e imágenes únicamente en estado borrador (DRAFT).',
          },
          {
            scope: 'content:gallery:publish',
            api: 'content',
            feature: 'gallery',
            action: 'publish',
            description: 'Publicar/despublicar galerías, editar o reordenar publicadas y eliminar.',
          },
        ],
      },
      {
        id: 'webhooks',
        label: 'Deploy Hooks (Webhooks SSG)',
        feature_flag: null,
        scopes: [
          {
            scope: 'content:webhooks:read',
            api: 'content',
            feature: 'webhooks',
            action: 'read',
            description: 'Listar webhooks de despliegue configurados.',
          },
          {
            scope: 'content:webhooks:write',
            api: 'content',
            feature: 'webhooks',
            action: 'write',
            description: 'Crear, editar, probar y eliminar webhooks de despliegue.',
          },
        ],
      },
    ],
  },
  {
    api: 'media',
    label: 'Medios',
    feature_flag: 'media',
    features: [
      {
        id: 'general',
        label: 'Biblioteca de Medios',
        scopes: [
          {
            scope: 'media:read',
            api: 'media',
            feature: 'general',
            action: 'read',
            description: 'Listar, buscar archivos multimedia y consultar cuota de almacenamiento.',
          },
          {
            scope: 'media:write',
            api: 'media',
            feature: 'general',
            action: 'write',
            description: 'Subir archivos y editar texto alternativo fuera de branding.',
          },
          {
            scope: 'media:delete',
            api: 'media',
            feature: 'general',
            action: 'delete',
            description: 'Enviar a papelera, restaurar y purgar archivos permanentemente.',
          },
        ],
      },
    ],
  },
  {
    api: 'crm',
    label: 'CRM',
    feature_flag: 'crm',
    features: [
      {
        id: 'general',
        label: 'Clientes',
        scopes: [
          {
            scope: 'crm:read',
            api: 'crm',
            feature: 'general',
            action: 'read',
            description: 'Consultar y buscar clientes del tenant.',
          },
          {
            scope: 'crm:write',
            api: 'crm',
            feature: 'general',
            action: 'write',
            description: 'Crear, editar y eliminar clientes.',
          },
        ],
      },
    ],
  },
  {
    api: 'catalog',
    label: 'Catálogo',
    feature_flag: 'catalog',
    features: [
      {
        id: 'general',
        label: 'Servicios, Productos y Categorías',
        scopes: [
          {
            scope: 'catalog:read',
            api: 'catalog',
            feature: 'general',
            action: 'read',
            description: 'Leer categorías, ítems, variantes y consultas batch.',
          },
          {
            scope: 'catalog:write',
            api: 'catalog',
            feature: 'general',
            action: 'write',
            description: 'Crear, editar y eliminar categorías, ítems y variantes.',
          },
        ],
      },
    ],
  },
  {
    api: 'events',
    label: 'Agenda / Eventos',
    feature_flag: 'events',
    features: [
      {
        id: 'general',
        label: 'Calendarios y Disponibilidad',
        scopes: [
          {
            scope: 'events:read',
            api: 'events',
            feature: 'general',
            action: 'read',
            description: 'Leer calendarios, eventos y bloques de disponibilidad.',
          },
          {
            scope: 'events:write',
            api: 'events',
            feature: 'general',
            action: 'write',
            description: 'Crear, editar y eliminar calendarios, eventos y excepciones.',
          },
        ],
      },
    ],
  },
  {
    api: 'bookings',
    label: 'Reservas',
    feature_flag: 'bookings',
    features: [
      {
        id: 'general',
        label: 'Gestión de Reservas',
        scopes: [
          {
            scope: 'bookings:read',
            api: 'bookings',
            feature: 'general',
            action: 'read',
            description: 'Consultar y buscar reservas del tenant.',
          },
          {
            scope: 'bookings:write',
            api: 'bookings',
            feature: 'general',
            action: 'write',
            description: 'Crear, confirmar, completar, cancelar y eliminar reservas.',
          },
        ],
      },
    ],
  },
  {
    api: 'telemetry',
    label: 'Telemetría',
    feature_flag: 'telemetry',
    features: [
      {
        id: 'general',
        label: 'Actividad y Métricas',
        scopes: [
          {
            scope: 'telemetry:read',
            api: 'telemetry',
            feature: 'general',
            action: 'read',
            description: 'Consultar timeline de clientes, búsqueda de eventos y métricas.',
          },
          {
            scope: 'telemetry:write',
            api: 'telemetry',
            feature: 'general',
            action: 'write',
            description: 'Ingestar eventos de tracking y auditoría (individual y batch).',
          },
        ],
      },
    ],
  },
  {
    api: 'billing',
    label: 'Cobros y Suscripciones',
    feature_flag: 'billing',
    features: [
      {
        id: 'general',
        label: 'Facturas, Planes y Pasarelas',
        scopes: [
          {
            scope: 'billing:read',
            api: 'billing',
            feature: 'general',
            action: 'read',
            description: 'Consultar facturas, planes, suscripciones y estado de pasarelas.',
          },
          {
            scope: 'billing:write',
            api: 'billing',
            feature: 'general',
            action: 'write',
            description: 'Emitir facturas, iniciar cobros, gestionar planes y suscripciones.',
          },
          {
            scope: 'billing:refund',
            api: 'billing',
            feature: 'general',
            action: 'refund',
            description: 'Procesar reembolsos totales o parciales sobre cobros pagados.',
          },
          {
            scope: 'billing:gateways:write',
            api: 'billing',
            feature: 'general',
            action: 'write',
            description: 'Configurar credenciales y webhooks de pasarelas de pago.',
          },
        ],
      },
    ],
  },
  {
    api: 'offers',
    label: 'Ofertas y Cupones',
    feature_flag: 'offers',
    features: [
      {
        id: 'general',
        label: 'Promociones y Cupones',
        feature_flag: 'offers',
        scopes: [
          {
            scope: 'offers:read',
            api: 'offers',
            feature: 'general',
            action: 'read',
            description:
              'Consultar promociones activas, buscar ofertas, evaluar descuentos y ver historial de canjes.',
          },
          {
            scope: 'offers:redeem',
            api: 'offers',
            feature: 'general',
            action: 'redeem',
            description:
              'Canjear promociones/cupones con idempotencia y revertir canjes en caso de cancelación.',
          },
          {
            scope: 'offers:write',
            api: 'offers',
            feature: 'general',
            action: 'write',
            description:
              'Crear, editar y eliminar promociones, cupones y horarios Happy Hour del negocio.',
          },
        ],
      },
      {
        id: 'webhooks',
        label: 'Deploy Hooks (Webhooks SSG)',
        feature_flag: 'offers',
        scopes: [
          {
            scope: 'offers:webhooks:read',
            api: 'offers',
            feature: 'webhooks',
            action: 'read',
            description: 'Listar webhooks de despliegue de ofertas configurados.',
          },
          {
            scope: 'offers:webhooks:write',
            api: 'offers',
            feature: 'webhooks',
            action: 'write',
            description:
              'Crear, editar, probar, publicar cambios pendientes y eliminar webhooks de ofertas.',
          },
        ],
      },
    ],
  },
  {
    api: 'inventory',
    label: 'Inventario',
    feature_flag: 'inventory',
    features: [
      {
        id: 'general',
        label: 'Stock, Bodegas, Kardex y Reservas',
        feature_flag: 'inventory',
        scopes: [
          {
            scope: 'inventory:read',
            api: 'inventory',
            feature: 'general',
            action: 'read',
            description:
              'Consultar niveles de stock, disponibilidad batch, resumen KPI, bodegas, reservas y Kardex.',
          },
          {
            scope: 'inventory:write',
            api: 'inventory',
            feature: 'general',
            action: 'write',
            description:
              'Registrar entradas y salidas operativas (IN/OUT) y gestionar reservas de stock (crear, confirmar, liberar).',
          },
          {
            scope: 'inventory:manage',
            api: 'inventory',
            feature: 'general',
            action: 'manage',
            description:
              'Ejecutar ajustes manuales, transferencias entre bodegas, configuración de umbrales/backorder y CRUD de bodegas.',
          },
        ],
      },
    ],
  },
  {
    api: 'identity',
    label: 'Identidad',
    feature_flag: null,
    features: [
      {
        id: 'general',
        label: 'Usuarios y Claves del Tenant',
        scopes: [
          {
            scope: 'identity:read',
            api: 'identity',
            feature: 'general',
            action: 'read',
            description: 'Leer usuarios y API Keys del tenant.',
          },
          {
            scope: 'identity:write',
            api: 'identity',
            feature: 'general',
            action: 'write',
            description: 'Gestionar usuarios y API Keys del tenant (nunca privilegios de administrador).',
          },
        ],
      },
      {
        id: 'customer_auth',
        label: 'Acceso Clientes (B2C)',
        feature_flag: 'customer_auth',
        scopes: [
          {
            scope: 'customer_auth:read',
            api: 'identity',
            feature: 'customer_auth',
            action: 'read',
            description:
              'Leer configuración B2C, proveedores OAuth (redactados) y cuentas de clientes finales.',
          },
          {
            scope: 'customer_auth:write',
            api: 'identity',
            feature: 'customer_auth',
            action: 'write',
            description:
              'Administrar configuración B2C, cuentas y emitir códigos server-to-server (OTP, reset y verificación).',
          },
        ],
      },
    ],
  },
];

function formatActionLabel(action: string): string {
  switch (action) {
    case 'read':
      return 'Leer';
    case 'write':
      return 'Escribir';
    case 'publish':
      return 'Publicar';
    case 'delete':
      return 'Eliminar';
    case 'redeem':
      return 'Canjear';
    case 'manage':
      return 'Administrar';
    default:
      return action;
  }
}

function isFeatureFlagEnabled(
  flag: string | null | undefined,
  features: TenantFeatures | undefined,
): boolean {
  if (!flag || !features) return true;
  if (flag === 'blog') {
    const legacy = typeof features.content === 'boolean' ? features.content : undefined;
    return (features.blog ?? legacy ?? true) !== false;
  }
  if (flag === 'site_sections') {
    const legacy = typeof features.content === 'boolean' ? features.content : undefined;
    return (features.site_sections ?? legacy ?? true) !== false;
  }
  if (
    flag === 'gallery' ||
    flag === 'billing' ||
    flag === 'notifications' ||
    flag === 'offers' ||
    flag === 'inventory' ||
    flag === 'customer_auth'
  ) {
    return features[flag] === true;
  }
  const key = flag as keyof TenantFeatures;
  return features[key] !== false;
}

export function isScopeAllowedForFeatures(
  scope: string,
  features: TenantFeatures | undefined,
): boolean {
  if (!features) return true;
  if (scope.startsWith('content:blog:')) return isFeatureFlagEnabled('blog', features);
  if (scope.startsWith('content:sections:')) return isFeatureFlagEnabled('site_sections', features);
  if (scope.startsWith('content:gallery:')) return isFeatureFlagEnabled('gallery', features);
  if (
    scope.startsWith('content:webhooks:') ||
    scope === 'content:read' ||
    scope === 'content:write' ||
    scope === 'content:publish'
  ) {
    return (
      isFeatureFlagEnabled('blog', features) ||
      isFeatureFlagEnabled('site_sections', features) ||
      isFeatureFlagEnabled('gallery', features)
    );
  }
  if (scope.startsWith('media:')) return isFeatureFlagEnabled('media', features);
  if (scope.startsWith('crm:')) return isFeatureFlagEnabled('crm', features);
  if (scope.startsWith('catalog:')) return isFeatureFlagEnabled('catalog', features);
  if (scope.startsWith('events:')) return isFeatureFlagEnabled('events', features);
  if (scope.startsWith('bookings:')) return isFeatureFlagEnabled('bookings', features);
  if (scope.startsWith('billing:')) return isFeatureFlagEnabled('billing', features);
  if (scope.startsWith('notifications:')) return isFeatureFlagEnabled('notifications', features);
  if (scope.startsWith('offers:')) return isFeatureFlagEnabled('offers', features);
  if (scope.startsWith('inventory:')) return isFeatureFlagEnabled('inventory', features);
  if (scope.startsWith('customer_auth:')) return isFeatureFlagEnabled('customer_auth', features);
  if (scope.startsWith('telemetry:')) return isFeatureFlagEnabled('telemetry', features);
  return true;
}

function isFeatureGroupInactive(
  feature: ScopeFeatureGroup,
  group: ScopeApiGroup,
  features: TenantFeatures | undefined,
): boolean {
  if (!features) return false;
  if (group.api === 'content' && feature.id === 'blog') {
    return !isFeatureFlagEnabled('blog', features);
  }
  if (group.api === 'content' && feature.id === 'sections') {
    return !isFeatureFlagEnabled('site_sections', features);
  }
  if (group.api === 'content' && feature.id === 'gallery') {
    return !isFeatureFlagEnabled('gallery', features);
  }
  if (group.api === 'content' && feature.id === 'webhooks') {
    return (
      !isFeatureFlagEnabled('blog', features) &&
      !isFeatureFlagEnabled('site_sections', features) &&
      !isFeatureFlagEnabled('gallery', features)
    );
  }
  if (feature.feature_flag) {
    return !isFeatureFlagEnabled(feature.feature_flag, features);
  }
  return !isFeatureFlagEnabled(group.feature_flag, features);
}

function isApiGroupCompletelyInactive(
  group: ScopeApiGroup,
  features: TenantFeatures | undefined,
): boolean {
  if (!features) return false;
  return group.features.every((f) => isFeatureGroupInactive(f, group, features));
}

export interface ApiKeyScopeSelectorProps {
  catalog: ApiKeyScopeCatalog | null;
  selectedScopes: string[];
  onChange: (scopes: string[]) => void;
  tenantFeatures?: TenantFeatures;
  disabled?: boolean;
}

export function ApiKeyScopeSelector({
  catalog,
  selectedScopes,
  onChange,
  tenantFeatures,
  disabled = false,
}: ApiKeyScopeSelectorProps) {
  const groups = useMemo(
    () => (catalog?.groups && catalog.groups.length > 0 ? catalog.groups : FALLBACK_SCOPE_GROUPS),
    [catalog],
  );

  const [expandedApis, setExpandedApis] = useState<Record<string, boolean>>({
    content: true,
  });

  const selectedSet = useMemo(() => new Set(selectedScopes), [selectedScopes]);

  const toggleExpand = (api: string) => {
    setExpandedApis((prev) => ({ ...prev, [api]: !prev[api] }));
  };

  const toggleScope = (scope: string) => {
    if (disabled) return;
    if (selectedSet.has(scope)) {
      onChange(selectedScopes.filter((s) => s !== scope));
    } else {
      onChange([...selectedScopes, scope]);
    }
  };

  const toggleApiGroupAll = (group: ScopeApiGroup) => {
    if (disabled) return;
    const activeGroupScopes = group.features
      .filter((f) => !isFeatureGroupInactive(f, group, tenantFeatures))
      .flatMap((f) => f.scopes.map((s) => s.scope));
    if (activeGroupScopes.length === 0) return;
    const allSelected = activeGroupScopes.every((s) => selectedSet.has(s));
    if (allSelected) {
      const removeSet = new Set(activeGroupScopes);
      onChange(selectedScopes.filter((s) => !removeSet.has(s)));
    } else {
      const next = new Set(selectedScopes);
      for (const s of activeGroupScopes) next.add(s);
      onChange(Array.from(next));
    }
  };

  const applyPreset = (scopes: string[]) => {
    if (disabled) return;
    const filtered = scopes.filter((s) => isScopeAllowedForFeatures(s, tenantFeatures));
    if (filtered.length === 0) return;
    onChange(filtered);
    const nextExpanded: Record<string, boolean> = { ...expandedApis };
    for (const group of groups) {
      const hasMatch = group.features.some((f) =>
        f.scopes.some((s) => filtered.includes(s.scope)),
      );
      if (hasMatch) {
        nextExpanded[group.api] = true;
      }
    }
    setExpandedApis(nextExpanded);
  };

  return (
    <div className="stack-md">
      {/* Quick Presets */}
      <div className="stack-xs">
        <div className="row-between row-wrap">
          <span className="field-label row-xs">
            <Sparkles size={14} />
            Plantillas rápidas
          </span>
          <span className="text-xs text-muted">
            {selectedScopes.length}{' '}
            {selectedScopes.length === 1 ? 'permiso seleccionado' : 'permisos seleccionados'}
          </span>
        </div>
        <div className="scope-presets-row">
          {API_KEY_SCOPE_PRESETS.map((preset) => {
            const availablePresetScopes = preset.scopes.filter((s) =>
              isScopeAllowedForFeatures(s, tenantFeatures),
            );
            const presetUnavailable = availablePresetScopes.length === 0;
            const isActive =
              !presetUnavailable &&
              availablePresetScopes.length === selectedScopes.length &&
              availablePresetScopes.every((s) => selectedSet.has(s));
            return (
              <button
                key={preset.id}
                type="button"
                className={`scope-preset-btn ${isActive ? 'is-active' : ''}`}
                onClick={() => applyPreset(availablePresetScopes)}
                disabled={disabled || presetUnavailable}
                title={
                  presetUnavailable
                    ? 'Requiere módulos actualmente inactivos en este negocio'
                    : preset.description
                }
              >
                {preset.label}
              </button>
            );
          })}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<Eraser size={13} />}
            onClick={() => onChange([])}
            disabled={disabled || selectedScopes.length === 0}
          >
            Limpiar selección
          </Button>
        </div>
      </div>

      {/* Hierarchical Selector by API & Functionality */}
      <div className="stack-xs">
        <span className="field-label">Permisos por API y funcionalidad</span>
        <div className="scope-groups-list">
          {groups.map((group) => {
            const allGroupScopes = group.features.flatMap((f) => f.scopes.map((s) => s.scope));
            const activeGroupScopes = group.features
              .filter((f) => !isFeatureGroupInactive(f, group, tenantFeatures))
              .flatMap((f) => f.scopes.map((s) => s.scope));
            const selectedCount = allGroupScopes.filter((s) => selectedSet.has(s)).length;
            const allSelected =
              activeGroupScopes.length > 0 &&
              activeGroupScopes.every((s) => selectedSet.has(s));
            const isExpanded = Boolean(expandedApis[group.api]);
            const groupInactive = isApiGroupCompletelyInactive(group, tenantFeatures);

            return (
              <div
                key={group.api}
                className={`scope-api-card ${selectedCount > 0 ? 'has-selection' : ''}`}
              >
                <div className="scope-api-header">
                  <button
                    type="button"
                    className="scope-api-toggle"
                    onClick={() => toggleExpand(group.api)}
                    aria-expanded={isExpanded}
                  >
                    <span className="scope-api-chevron" aria-hidden="true">
                      {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    </span>
                    <span className="font-semibold text-sm">{group.label}</span>
                    <StatusBadge
                      label={`${selectedCount}/${allGroupScopes.length}`}
                      tone={selectedCount > 0 ? 'blue' : 'gray'}
                    />
                    {groupInactive && <StatusBadge label="Módulo inactivo" tone="amber" />}
                  </button>

                  <button
                    type="button"
                    className="scope-select-all-btn"
                    onClick={() => toggleApiGroupAll(group)}
                    disabled={disabled || activeGroupScopes.length === 0}
                  >
                    {allSelected ? 'Ninguno' : 'Seleccionar todos'}
                  </button>
                </div>

                {isExpanded && (
                  <div className="scope-api-body">
                    {group.features.map((feature) => {
                      const featureInactive = isFeatureGroupInactive(feature, group, tenantFeatures);
                      return (
                        <div key={feature.id} className="scope-feature-block">
                          {group.features.length > 1 && (
                            <div className="row-xs row-wrap">
                              <span className="scope-feature-title">{feature.label}</span>
                              {featureInactive && <StatusBadge label="Módulo inactivo" tone="amber" />}
                            </div>
                          )}
                          <div className="scope-checkbox-grid">
                            {feature.scopes.map((item) => {
                              const checked = selectedSet.has(item.scope);
                              return (
                                <Checkbox
                                  key={item.scope}
                                  wrapperClassName={`scope-checkbox-item ${checked ? 'is-checked' : ''}`}
                                  checked={checked}
                                  onChange={() => toggleScope(item.scope)}
                                  disabled={disabled || featureInactive}
                                >
                                  <div className="stack-xs min-w-0">
                                    <div className="row-xs row-wrap">
                                      <span className="text-sm font-semibold">
                                        {formatActionLabel(item.action)}
                                      </span>
                                      <code className="scope-code-pill">{item.scope}</code>
                                    </div>
                                    <span className="text-xs text-muted">{item.description}</span>
                                  </div>
                                </Checkbox>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Table Cell Summary Component for Assigned Scopes
// ---------------------------------------------------------------------------

interface SummarizedScopeGroup {
  key: string;
  label: string;
  rawScopes: string[];
}

function summarizeScopes(scopes: string[]): SummarizedScopeGroup[] {
  const buckets = new Map<string, { label: string; actions: string[]; rawScopes: string[] }>();

  const add = (key: string, groupLabel: string, actionLabel: string, raw: string) => {
    const existing = buckets.get(key);
    if (existing) {
      if (!existing.actions.includes(actionLabel)) existing.actions.push(actionLabel);
      existing.rawScopes.push(raw);
    } else {
      buckets.set(key, { label: groupLabel, actions: [actionLabel], rawScopes: [raw] });
    }
  };

  for (const scope of scopes) {
    const parts = scope.split(':');
    if (parts.length === 3 && parts[0] === 'content') {
      const featureMap: Record<string, string> = {
        blog: 'Blog',
        sections: 'Sitio Web',
        gallery: 'Galería',
        webhooks: 'Deploy Hooks',
      };
      const featureLabel = featureMap[parts[1]] ?? parts[1];
      add(`content:${parts[1]}`, featureLabel, formatActionLabel(parts[2]), scope);
    } else if (parts.length === 3 && parts[1] === 'webhooks') {
      const apiLabel =
        parts[0] === 'catalog'
          ? 'Deploy Hooks (Catálogo)'
          : parts[0] === 'offers'
            ? 'Deploy Hooks (Ofertas)'
            : `Deploy Hooks (${parts[0]})`;
      add(`${parts[0]}:webhooks`, apiLabel, formatActionLabel(parts[2]), scope);
    } else if (parts.length === 2) {
      const apiMap: Record<string, string> = {
        content: 'Contenido',
        media: 'Medios',
        crm: 'CRM',
        catalog: 'Catálogo',
        events: 'Agenda',
        bookings: 'Reservas',
        billing: 'Cobros',
        notifications: 'Notificaciones',
        offers: 'Ofertas',
        telemetry: 'Telemetría',
        identity: 'Identidad',
        tenant: 'Tenant',
        platform: 'Plataforma',
      };
      const apiLabel = apiMap[parts[0]] ?? parts[0];
      add(parts[0], apiLabel, formatActionLabel(parts[1]), scope);
    } else {
      add(scope, scope, '', scope);
    }
  }

  return Array.from(buckets.entries()).map(([key, val]) => ({
    key,
    label: val.actions.filter(Boolean).length > 0
      ? `${val.label}: ${val.actions.filter(Boolean).join(', ')}`
      : val.label,
    rawScopes: val.rawScopes,
  }));
}

export function ApiKeyScopeBadges({ scopes }: { scopes: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const groups = useMemo(() => summarizeScopes(scopes), [scopes]);

  if (scopes.length === 0) {
    return <span className="text-muted">—</span>;
  }

  const MAX_VISIBLE = 3;
  const visible = expanded ? groups : groups.slice(0, MAX_VISIBLE);
  const hiddenCount = groups.length - MAX_VISIBLE;

  return (
    <div className="scope-summary-cell">
      <div className="chip-list">
        {visible.map((g) => (
          <span key={g.key} title={g.rawScopes.join(', ')}>
            <StatusBadge label={g.label} tone="blue" />
          </span>
        ))}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="scope-more-btn"
            onClick={() => setExpanded((prev) => !prev)}
            title={scopes.join(', ')}
          >
            {expanded ? 'Ver menos' : `+${hiddenCount} más`}
          </button>
        )}
      </div>
    </div>
  );
}
