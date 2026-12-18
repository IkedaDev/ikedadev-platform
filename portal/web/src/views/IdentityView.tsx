import {
  Check,
  Copy,
  Eye,
  KeyRound,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { canViewAsUser, usePermissions } from '../auth/permissions';
import {
  ApiKeyScopeBadges,
  ApiKeyScopeSelector,
} from '../components/identity/ApiKeyScopeSelector';
import { useTheme } from '../context/ThemeProvider';
import type {
  ApiKeyScopeCatalog,
  ApiKeySummary,
  AuthUser,
  CreatedApiKey,
  TenantFeatures,
  TenantUser,
} from '../types/api';
import {
  Button,
  Checkbox,
  DataTable,
  Input,
  Select,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

type IdentityTab = 'team' | 'integrations';

function formatRoleLabel(roles: string[]): string {
  if (roles.includes('platform:admin')) {
    return 'Plataforma';
  }
  if (roles.includes('tenant:admin')) {
    return 'Administrador';
  }
  return 'Colaborador';
}

interface UserScopeOption {
  scope: string;
  label: string;
  description: string;
}

interface UserScopeGroup {
  id: string;
  label: string;
  featureKey?: keyof Omit<TenantFeatures, 'content'>;
  requiresAnyFeature?: Array<keyof Omit<TenantFeatures, 'content'>>;
  options: UserScopeOption[];
}

const USER_SCOPE_GROUPS: UserScopeGroup[] = [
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

const USER_SCOPE_LABELS = new Map<string, string>(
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

function isUserScopeGroupInactive(
  group: UserScopeGroup,
  features?: TenantFeatures,
): boolean {
  if (!features) return false;
  if (group.requiresAnyFeature && group.requiresAnyFeature.length > 0) {
    return group.requiresAnyFeature.every((k) => features[k] === false);
  }
  if (group.featureKey) {
    return features[group.featureKey] === false;
  }
  return false;
}

function getDefaultScopesForFeatures(features?: TenantFeatures): string[] {
  const allowed = new Set(
    USER_SCOPE_GROUPS.filter((g) => !isUserScopeGroupInactive(g, features)).flatMap((g) =>
      g.options.map((o) => o.scope),
    ),
  );
  return DEFAULT_COLLABORATOR_SCOPES.filter((s) => allowed.has(s));
}

function extractGranularScopes(roles: string[]): string[] {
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

function toggleUserScope(current: string[], scope: string): string[] {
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
  }

  return Array.from(next);
}

interface UserPermissionsSelectorProps {
  selectedScopes: string[];
  onChange: (scopes: string[]) => void;
  tenantFeatures?: TenantFeatures;
  disabled?: boolean;
}

function UserPermissionsSelector({
  selectedScopes,
  onChange,
  tenantFeatures,
  disabled = false,
}: UserPermissionsSelectorProps) {
  const selectedSet = useMemo(() => new Set(selectedScopes), [selectedScopes]);
  const allActiveScopes = useMemo(
    () =>
      USER_SCOPE_GROUPS.filter((g) => !isUserScopeGroupInactive(g, tenantFeatures)).flatMap((g) =>
        g.options.map((o) => o.scope),
      ),
    [tenantFeatures],
  );
  const defaultOperational = useMemo(
    () => getDefaultScopesForFeatures(tenantFeatures),
    [tenantFeatures],
  );

  return (
    <div className="stack-sm">
      <div className="row-between row-wrap gap-xs">
        <span className="text-sm font-semibold">Permisos granulares del colaborador</span>
        <span className="text-xs text-muted">
          {selectedScopes.length} {selectedScopes.length === 1 ? 'permiso' : 'permisos'}
        </span>
      </div>

      <div className="scope-presets-row">
        <button
          type="button"
          className="scope-preset-btn"
          disabled={disabled}
          onClick={() => onChange(defaultOperational)}
        >
          Operativo recomendado
        </button>
        <button
          type="button"
          className="scope-preset-btn"
          disabled={disabled}
          onClick={() => onChange(allActiveScopes)}
        >
          Todos los módulos activos
        </button>
        <button
          type="button"
          className="scope-preset-btn"
          disabled={disabled}
          onClick={() => onChange([])}
        >
          Solo lectura
        </button>
      </div>

      {selectedSet.has('bookings:write') && (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body text-xs">
            Crear reservas requiere permisos de agenda (<code>events:write</code>), por lo que se
            mantiene activo automáticamente junto con <code>bookings:write</code>.
          </div>
        </div>
      )}

      <div className="scope-groups-list">
        {USER_SCOPE_GROUPS.map((group) => {
          const groupSelectedCount = group.options.filter((o) => selectedSet.has(o.scope)).length;
          const groupInactive = isUserScopeGroupInactive(group, tenantFeatures);
          return (
            <div
              key={group.id}
              className={`scope-api-card ${groupSelectedCount > 0 ? 'has-selection' : ''}`}
            >
              <div className="scope-api-header">
                <div className="row-xs row-wrap">
                  <span className="font-semibold text-sm">{group.label}</span>
                  {groupInactive && <StatusBadge label="Módulo inactivo" tone="amber" />}
                </div>
                <span className="text-xs text-muted">
                  {groupSelectedCount}/{group.options.length}
                </span>
              </div>
              <div className="scope-api-body">
                <div className="scope-checkbox-grid">
                  {group.options.map((opt) => {
                    const checked = selectedSet.has(opt.scope);
                    return (
                      <Checkbox
                        key={opt.scope}
                        wrapperClassName={`scope-checkbox-item ${checked ? 'is-checked' : ''}`}
                        checked={checked}
                        disabled={disabled || groupInactive}
                        onChange={() => onChange(toggleUserScope(selectedScopes, opt.scope))}
                      >
                        <div className="stack-xs min-w-0">
                          <span className="text-sm font-medium">{opt.label}</span>
                          <span className="text-xs text-muted">{opt.description}</span>
                        </div>
                      </Checkbox>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface UserPermissionsBadgesProps {
  roles: string[];
}

function UserPermissionsBadges({ roles }: UserPermissionsBadgesProps) {
  if (roles.includes('platform:admin')) {
    return <StatusBadge label="Acceso de plataforma" tone="blue" />;
  }
  if (roles.includes('tenant:admin')) {
    return <StatusBadge label="Acceso total" tone="blue" />;
  }
  const granular = extractGranularScopes(roles);
  if (granular.length === 0) {
    return <StatusBadge label="Solo lectura" tone="gray" />;
  }
  const visible = granular.slice(0, 3);
  const remaining = granular.length - visible.length;
  return (
    <div className="scope-summary-cell row-xs row-wrap">
      {visible.map((scope) => (
        <span key={scope} className="scope-code-pill" title={scope}>
          {USER_SCOPE_LABELS.get(scope) ?? scope}
        </span>
      ))}
      {remaining > 0 && (
        <span className="text-xs text-muted" title={granular.slice(3).join(', ')}>
          +{remaining} más
        </span>
      )}
    </div>
  );
}

interface UserDrawerFormProps {
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (created: TenantUser) => void;
  onCancel: () => void;
}

function UserDrawerForm({
  tenantFeatures,
  onDirtyChange,
  onSaved,
  onCancel,
}: UserDrawerFormProps) {
  const { toast } = useToast();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'tenant:member' | 'tenant:admin'>('tenant:member');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(() =>
    getDefaultScopesForFeatures(tenantFeatures),
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!fullName.trim() || !email.trim()) {
      setFormError('Nombre y correo electrónico son obligatorios.');
      return;
    }
    const trimmedPassword = password.trim();
    if (trimmedPassword && trimmedPassword.length < 8) {
      setFormError('La contraseña inicial debe tener al menos 8 caracteres.');
      return;
    }

    const rolesToAssign =
      role === 'tenant:admin' ? ['tenant:admin'] : ['tenant:member', ...selectedScopes];

    setSaving(true);
    try {
      const created = await bffClient.createUser({
        full_name: fullName.trim(),
        email: email.trim(),
        initial_password: trimmedPassword || undefined,
        roles: rolesToAssign,
      });
      toast.success(`Miembro "${fullName.trim()}" agregado al equipo.`);
      onDirtyChange(false);
      onSaved(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error agregando miembro';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <Input
        label="Nombre completo"
        required
        value={fullName}
        onChange={(e) => {
          setFullName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Ana María López"
      />

      <Input
        label="Correo electrónico"
        required
        type="email"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="ana@tunegocio.cl"
      />

      <Input
        label="Contraseña inicial (opcional)"
        type="password"
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Mínimo 8 caracteres (vacío = generar)"
        hint="Si la dejas vacía, se generará una contraseña segura temporal para compartir una única vez."
      />

      <Select
        label="Rol en el equipo"
        value={role}
        onChange={(e) => {
          setRole(e.target.value as 'tenant:member' | 'tenant:admin');
          onDirtyChange(true);
        }}
      >
        <option value="tenant:member">Colaborador (permisos granulares por módulo)</option>
        <option value="tenant:admin">Administrador (acceso total y ajustes)</option>
      </Select>

      {role === 'tenant:member' ? (
        <UserPermissionsSelector
          selectedScopes={selectedScopes}
          onChange={(next) => {
            setSelectedScopes(next);
            onDirtyChange(true);
          }}
          tenantFeatures={tenantFeatures}
          disabled={saving}
        />
      ) : (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body text-xs">
            El rol Administrador tiene acceso total a todos los módulos habilitados, ajustes de
            marca y gestión de equipo.
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Agregar miembro
        </Button>
      </div>
    </form>
  );
}

interface EditUserPermissionsFormProps {
  target: TenantUser;
  callerIsPlatformAdmin: boolean;
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (updated: TenantUser) => void;
  onCancel: () => void;
}

function EditUserPermissionsForm({
  target,
  callerIsPlatformAdmin,
  tenantFeatures,
  onDirtyChange,
  onSaved,
  onCancel,
}: EditUserPermissionsFormProps) {
  const { toast } = useToast();
  const initialRole: 'tenant:member' | 'tenant:admin' = target.roles.includes('tenant:admin')
    ? 'tenant:admin'
    : 'tenant:member';
  const [role, setRole] = useState<'tenant:member' | 'tenant:admin'>(initialRole);
  const [selectedScopes, setSelectedScopes] = useState<string[]>(() =>
    extractGranularScopes(target.roles),
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const nextRoles =
      role === 'tenant:admin' ? ['tenant:admin'] : ['tenant:member', ...selectedScopes];

    setSaving(true);
    try {
      const updated = await bffClient.updateUserRoles(target.id, nextRoles);
      toast.success(
        `Permisos de "${target.full_name}" actualizados. Los cambios aplicarán en su próximo inicio de sesión o refresco automático.`,
      );
      onDirtyChange(false);
      onSaved(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudieron actualizar los permisos.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <div className="stack-xs">
        <div className="font-semibold">{target.full_name}</div>
        <div className="text-xs text-muted">{target.email}</div>
      </div>

      {callerIsPlatformAdmin && (
        <Select
          label="Rol en el equipo"
          value={role}
          disabled={saving}
          onChange={(e) => {
            setRole(e.target.value as 'tenant:member' | 'tenant:admin');
            onDirtyChange(true);
          }}
        >
          <option value="tenant:member">Colaborador (permisos granulares por módulo)</option>
          <option value="tenant:admin">Administrador (acceso total y ajustes)</option>
        </Select>
      )}

      {role === 'tenant:member' ? (
        <UserPermissionsSelector
          selectedScopes={selectedScopes}
          onChange={(next) => {
            setSelectedScopes(next);
            onDirtyChange(true);
          }}
          tenantFeatures={tenantFeatures}
          disabled={saving}
        />
      ) : (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body text-xs">
            El rol Administrador tiene acceso total a todos los módulos habilitados del negocio.
            Para asignar permisos granulares específicos, cambia el rol a Colaborador.
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Guardar permisos
        </Button>
      </div>
    </form>
  );
}

interface ApiKeyDrawerFormProps {
  catalog: ApiKeyScopeCatalog | null;
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onCreated: (created: CreatedApiKey) => void;
  onCancel: () => void;
}

function ApiKeyDrawerForm({
  catalog,
  tenantFeatures,
  onDirtyChange,
  onCreated,
  onCancel,
}: ApiKeyDrawerFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([
    'content:sections:read',
  ]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError('El nombre de la clave es obligatorio.');
      return;
    }
    if (selectedPermissions.length === 0) {
      setFormError('Selecciona al menos un permiso para esta integración.');
      return;
    }

    setSaving(true);
    try {
      const created = await bffClient.createApiKey({
        name: name.trim(),
        scopes: selectedPermissions,
      });
      toast.success(`Clave "${created.key.name}" generada correctamente.`);
      onDirtyChange(false);
      onCreated(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error generando clave de integración';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <Input
        label="Nombre de la integración"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Sitio web Astro (producción)"
      />

      <ApiKeyScopeSelector
        catalog={catalog}
        selectedScopes={selectedPermissions}
        onChange={(next) => {
          setSelectedPermissions(next);
          onDirtyChange(true);
        }}
        tenantFeatures={tenantFeatures}
        disabled={saving}
      />

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" isLoading={saving}>
          Generar clave
        </Button>
      </div>
    </form>
  );
}

function ApiKeyRevealContent({ createdKey }: { createdKey: CreatedApiKey }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(createdKey.raw_key);
      setCopied(true);
      toast.info('Clave copiada al portapapeles.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error('No se pudo copiar al portapapeles.');
    }
  };

  return (
    <div className="stack-md">
      <div className="alert-banner alert-banner-warning">
        <div className="alert-banner-body">
          Esta clave se muestra <strong>una sola vez</strong> por seguridad. Guárdala en un lugar
          seguro antes de cerrar esta ventana.
        </div>
      </div>

      <div className="text-sm">
        <strong>{createdKey.key.name}</strong>{' '}
        <span className="text-muted">({createdKey.key.key_prefix}...)</span>
      </div>

      <div className="code-box row-between">
        <span>{createdKey.raw_key}</span>
        <Button
          variant="secondary"
          size="sm"
          icon={copied ? <Check size={14} /> : <Copy size={14} />}
          onClick={handleCopy}
        >
          {copied ? 'Copiada' : 'Copiar'}
        </Button>
      </div>
    </div>
  );
}

export interface IdentityViewProps {
  user: AuthUser;
  viewAsActive?: boolean;
  startingViewAsUserId?: string | null;
  onStartViewAs?: (target: TenantUser) => Promise<void> | void;
}

export function IdentityView({
  user,
  viewAsActive = false,
  startingViewAsUserId = null,
  onStartViewAs,
}: IdentityViewProps) {
  const { can, isPlatformAdmin } = usePermissions(user);
  const { settings } = useTheme();
  const canWrite = can('identity:write');
  const { openDrawer, closeDrawer } = useDrawer();
  const { openModal, closeModal, confirm } = useModal();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<IdentityTab>('team');
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeySummary[]>([]);
  const [scopeCatalog, setScopeCatalog] = useState<ApiKeyScopeCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [u, k, catalog] = await Promise.all([
        bffClient.listUsers(),
        canWrite ? bffClient.listApiKeys() : Promise.resolve<ApiKeySummary[]>([]),
        canWrite
          ? bffClient.listApiKeyScopes().catch(() => null)
          : Promise.resolve<ApiKeyScopeCatalog | null>(null),
      ]);
      setUsers(u);
      setApiKeys(k);
      if (catalog) setScopeCatalog(catalog);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No tienes permisos para administrar el equipo y los accesos.',
      );
    } finally {
      setLoading(false);
    }
  }, [canWrite]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const showRevealModal = useCallback(
    (created: CreatedApiKey) => {
      const modalId = openModal({
        title: 'Clave generada — Guárdala ahora',
        subtitle: 'Copia y almacena esta clave en un lugar seguro.',
        size: 'md',
        closeOnBackdrop: false,
        content: <ApiKeyRevealContent createdKey={created} />,
        footer: (
          <Button variant="primary" onClick={() => closeModal(modalId)}>
            Entendido, ya la guardé
          </Button>
        ),
      });
    },
    [openModal, closeModal],
  );

  const showGeneratedPasswordModal = useCallback(
    (created: TenantUser) => {
      if (!created.generated_password) return;
      const pwd = created.generated_password;
      const modalId = openModal({
        title: 'Contraseña temporal generada',
        subtitle: `Comparte esta contraseña con ${created.full_name} (${created.email}). Solo se mostrará esta vez.`,
        size: 'sm',
        closeOnBackdrop: false,
        content: (
          <div className="stack-md">
            <div className="alert-banner alert-banner-warning">
              <div className="alert-banner-body">
                Al iniciar sesión por primera vez, el sistema pedirá al usuario cambiar esta
                contraseña.
              </div>
            </div>
            <div className="input-action-row">
              <code className="code-block">{pwd}</code>
              <Button
                variant="secondary"
                size="sm"
                icon={<Copy size={14} />}
                onClick={() => {
                  void navigator.clipboard.writeText(pwd);
                  toast.success('Contraseña copiada al portapapeles.');
                }}
              >
                Copiar
              </Button>
            </div>
          </div>
        ),
        footer: (
          <Button variant="primary" onClick={() => closeModal(modalId)}>
            Entendido, ya la guardé
          </Button>
        ),
      });
    },
    [openModal, closeModal, toast],
  );

  const openCreateUserDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Agregar miembro al equipo',
      subtitle: 'Invita a una persona y define su rol y permisos granulares.',
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <UserDrawerForm
          tenantFeatures={settings.features}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onSaved={(created) => {
            closeDrawer(true);
            void loadData();
            if (created.generated_password) {
              showGeneratedPasswordModal(created);
            }
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, loadData, showGeneratedPasswordModal, settings.features]);

  const openEditUserPermissionsDrawer = useCallback(
    (target: TenantUser) => {
      dirtyRef.current = false;
      openDrawer({
        title: 'Permisos de miembro',
        subtitle: isPlatformAdmin
          ? 'Ajusta el rol y los permisos granulares de este miembro.'
          : 'Activa o desactiva los módulos y acciones permitidas para este colaborador.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <EditUserPermissionsForm
            target={target}
            callerIsPlatformAdmin={isPlatformAdmin}
            tenantFeatures={settings.features}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadData();
            }}
          />
        ),
      });
    },
    [openDrawer, closeDrawer, loadData, isPlatformAdmin, settings.features],
  );

  const openCreateApiKeyDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Nueva clave de integración',
      subtitle: 'Asigna únicamente los permisos granulares que necesita la aplicación externa.',
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ApiKeyDrawerForm
          catalog={scopeCatalog}
          tenantFeatures={settings.features}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onCreated={(created) => {
            closeDrawer(true);
            void loadData();
            showRevealModal(created);
          }}
        />
      ),
    });
  }, [openDrawer, closeDrawer, loadData, showRevealModal, scopeCatalog, settings.features]);

  const handleDeleteUser = useCallback(
    async (user: TenantUser) => {
      if (busyRowId === user.id) return;
      const ok = await confirm({
        title: 'Quitar miembro del equipo',
        message: `¿Deshabilitar y eliminar el acceso de "${user.full_name}" (${user.email})?`,
        variant: 'danger',
        confirmLabel: 'Eliminar acceso',
      });
      if (!ok) return;

      setBusyRowId(user.id);
      try {
        await bffClient.deleteUser(user.id);
        toast.success(`Acceso de "${user.full_name}" eliminado.`);
        await loadData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando miembro');
        }
      } finally {
        setBusyRowId((prev) => (prev === user.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData],
  );

  const handleRevokeKey = useCallback(
    async (key: ApiKeySummary) => {
      if (busyRowId === key.id) return;
      const ok = await confirm({
        title: 'Revocar clave de integración',
        message: `¿Revocar la clave "${key.name}"? Las aplicaciones conectadas con esta clave dejarán de tener acceso.`,
        variant: 'danger',
        confirmLabel: 'Revocar',
      });
      if (!ok) return;

      setBusyRowId(key.id);
      try {
        await bffClient.revokeApiKey(key.id);
        toast.success(`Clave "${key.name}" revocada.`);
        await loadData();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error revocando clave');
        }
      } finally {
        setBusyRowId((prev) => (prev === key.id ? null : prev));
      }
    },
    [busyRowId, confirm, toast, loadData],
  );

  const userColumns = useMemo<DataTableColumn<TenantUser>[]>(
    () => [
      {
        key: 'full_name',
        header: 'Nombre',
        sortable: true,
        sortValue: (u) => u.full_name,
        render: (u) => <span className="font-semibold">{u.full_name}</span>,
      },
      {
        key: 'email',
        header: 'Correo electrónico',
        sortable: true,
        sortValue: (u) => u.email,
        render: (u) => u.email,
      },
      {
        key: 'roles',
        header: 'Rol',
        render: (u) => {
          const roleLabel = formatRoleLabel(u.roles);
          return (
            <StatusBadge
              label={roleLabel}
              tone={roleLabel === 'Colaborador' ? 'gray' : 'blue'}
            />
          );
        },
      },
      {
        key: 'permissions',
        header: 'Permisos',
        hideOnMobile: true,
        render: (u) => <UserPermissionsBadges roles={u.roles} />,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (u) => (
          <StatusBadge
            label={u.is_active ? 'Activo' : 'Inactivo'}
            tone={u.is_active ? 'green' : 'gray'}
          />
        ),
      },
      {
        key: 'actions',
        header: 'Acción',
        align: 'right',
        render: (u) => {
          const isSelf = u.id === user.id;
          const targetIsPlatformAdmin =
            u.roles.includes('platform:admin') || u.roles.includes('*');
          const targetIsTenantAdmin = u.roles.includes('tenant:admin');
          const canEditPermissions =
            canWrite &&
            !isSelf &&
            !targetIsPlatformAdmin &&
            (isPlatformAdmin || !targetIsTenantAdmin);
          const canPreviewUser =
            !viewAsActive && Boolean(onStartViewAs) && canViewAsUser(user, u);

          return (
            <div className="row-xs row-end row-wrap">
              {canPreviewUser && onStartViewAs && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Eye size={13} />}
                  onClick={() => void onStartViewAs(u)}
                  disabled={busyRowId === u.id || Boolean(startingViewAsUserId)}
                  isLoading={startingViewAsUserId === u.id}
                  title={`Ver el portal en modo solo lectura como ${u.full_name}`}
                >
                  Ver como
                </Button>
              )}
              {canEditPermissions && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<SlidersHorizontal size={13} />}
                  onClick={() => openEditUserPermissionsDrawer(u)}
                  disabled={busyRowId === u.id}
                >
                  Permisos
                </Button>
              )}
              <Button
                variant="danger"
                size="sm"
                icon={<Trash2 size={13} />}
                onClick={() => handleDeleteUser(u)}
                disabled={busyRowId === u.id || isSelf || (targetIsPlatformAdmin && !isPlatformAdmin)}
                isLoading={busyRowId === u.id}
                aria-label={`Eliminar miembro ${u.full_name}`}
                title={isSelf ? 'No puedes eliminar tu propia cuenta' : 'Eliminar acceso'}
              />
            </div>
          );
        },
      },
    ],
    [
      busyRowId,
      canWrite,
      handleDeleteUser,
      isPlatformAdmin,
      onStartViewAs,
      openEditUserPermissionsDrawer,
      startingViewAsUserId,
      user,
      viewAsActive,
    ],
  );

  const apiKeyColumns = useMemo<DataTableColumn<ApiKeySummary>[]>(
    () => [
      {
        key: 'name',
        header: 'Nombre',
        sortable: true,
        sortValue: (k) => k.name,
        render: (k) => <span className="font-semibold">{k.name}</span>,
      },
      {
        key: 'prefix',
        header: 'Identificador',
        render: (k) => <code className="text-xs">{k.key_prefix}••••••••</code>,
      },
      {
        key: 'scopes',
        header: 'Permisos',
        hideOnMobile: true,
        render: (k) => <ApiKeyScopeBadges scopes={k.scopes} />,
      },
      {
        key: 'created_at',
        header: 'Creada',
        hideOnMobile: true,
        sortable: true,
        sortValue: (k) => k.created_at,
        render: (k) => <span className="text-xs">{formatDateTime(k.created_at)}</span>,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (k) => {
          const isRevoked = Boolean(k.revoked_at) || !k.is_active;
          return (
            <StatusBadge
              label={isRevoked ? 'Revocada' : 'Activa'}
              tone={isRevoked ? 'red' : 'green'}
            />
          );
        },
      },
      {
        key: 'actions',
        header: 'Acción',
        align: 'right',
        render: (k) => {
          const isRevoked = Boolean(k.revoked_at) || !k.is_active;
          if (isRevoked) return <span className="text-xs text-muted">—</span>;
          return (
            <div className="row-end">
              <Button
                variant="danger"
                size="sm"
                onClick={() => handleRevokeKey(k)}
                disabled={busyRowId === k.id}
                isLoading={busyRowId === k.id}
              >
                Revocar
              </Button>
            </div>
          );
        },
      },
    ],
    [busyRowId, handleRevokeKey],
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Equipo y Accesos</h1>
          <p className="page-subtitle">
            Administra a los miembros de tu equipo y las integraciones conectadas a tu cuenta.
          </p>
        </div>
        <div className="page-actions">
          {activeTab === 'team' ? (
            <Button
              variant="primary"
              icon={<UserPlus size={15} />}
              onClick={openCreateUserDrawer}
            >
              Agregar miembro
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={<KeyRound size={15} />}
              onClick={openCreateApiKeyDrawer}
            >
              Nueva clave
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      <div className="row-between row-wrap">
        <div className="tabs">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'team' ? 'active' : ''}`}
            onClick={() => setActiveTab('team')}
          >
            Equipo ({users.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'integrations' ? 'active' : ''}`}
            onClick={() => setActiveTab('integrations')}
          >
            Integraciones (Avanzado) ({apiKeys.length})
          </button>
        </div>
      </div>

      {activeTab === 'team' ? (
        <DataTable<TenantUser>
          columns={userColumns}
          data={users}
          rowKey={(u) => u.id}
          isLoading={loading}
          emptyTitle="Sin miembros registrados"
          emptyDescription="Agrega a los colaboradores de tu negocio para que puedan ingresar al portal."
          emptyIcon={<Users size={22} />}
          emptyAction={
            <Button
              variant="primary"
              size="sm"
              icon={<UserPlus size={14} />}
              onClick={openCreateUserDrawer}
            >
              Agregar miembro
            </Button>
          }
        />
      ) : (
        <div className="stack-sm">
          <div className="alert-banner alert-banner-info">
            <div className="alert-banner-body">
              Las claves de integración permiten conectar tu sitio web o sistemas externos con tu
              cuenta. Solo se muestran una vez al crearlas.
            </div>
          </div>

          <DataTable<ApiKeySummary>
            columns={apiKeyColumns}
            data={apiKeys}
            rowKey={(k) => k.id}
            isLoading={loading}
            emptyTitle="Sin integraciones configuradas"
            emptyDescription="Crea una clave cuando necesites conectar una aplicación externa."
            emptyIcon={<ShieldCheck size={22} />}
            emptyAction={
              <Button
                variant="primary"
                size="sm"
                icon={<KeyRound size={14} />}
                onClick={openCreateApiKeyDrawer}
              >
                Nueva clave
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
