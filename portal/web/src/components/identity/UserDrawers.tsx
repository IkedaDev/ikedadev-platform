import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { TenantFeatures, TenantUser } from '../../types/api';
import { Button, Input, Select, useToast } from '../../ui';
import { UserPermissionsSelector } from './UserPermissionsSelector';
import {
  buildCollaboratorRoles,
  extractGranularScopes,
  getDefaultScopesForFeatures,
} from './userScopeConfig';

export interface UserDrawerFormProps {
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (created: TenantUser) => void;
  onCancel: () => void;
}

export function UserDrawerForm({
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

export interface EditUserPermissionsFormProps {
  target: TenantUser;
  callerIsPlatformAdmin: boolean;
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (updated: TenantUser) => void;
  onCancel: () => void;
}

export function EditUserPermissionsForm({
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
      role === 'tenant:admin'
        ? ['tenant:admin']
        : buildCollaboratorRoles(selectedScopes, target.roles);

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
