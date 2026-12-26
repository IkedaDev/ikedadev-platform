import { useMemo } from 'react';
import type { TenantFeatures } from '../../types/api';
import { Checkbox, StatusBadge } from '../../ui';
import {
  USER_SCOPE_GROUPS,
  USER_SCOPE_LABELS,
  extractGranularScopes,
  getDefaultScopesForFeatures,
  getReadOnlyScopesForFeatures,
  isUserScopeGroupInactive,
  toggleUserScope,
} from './userScopeConfig';

export interface UserPermissionsSelectorProps {
  selectedScopes: string[];
  onChange: (scopes: string[]) => void;
  tenantFeatures?: TenantFeatures;
  disabled?: boolean;
}

export function UserPermissionsSelector({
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
  const readOnlyScopes = useMemo(
    () => getReadOnlyScopesForFeatures(tenantFeatures),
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
          onClick={() => onChange(readOnlyScopes)}
        >
          Solo lectura
        </button>
        <button
          type="button"
          className="scope-preset-btn"
          disabled={disabled}
          onClick={() => onChange([])}
        >
          Limpiar
        </button>
      </div>

      {selectedSet.has('bookings:write') && (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body text-xs">
            Crear reservas requiere permisos de agenda (<code>events:write</code>), clientes (
            <code>crm:read</code>) y catálogo (<code>catalog:read</code>), por lo que se mantienen
            activos automáticamente junto con <code>bookings:write</code>.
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

export interface UserPermissionsBadgesProps {
  roles: string[];
}

export function UserPermissionsBadges({ roles }: UserPermissionsBadgesProps) {
  if (roles.includes('platform:admin')) {
    return <StatusBadge label="Acceso de plataforma" tone="blue" />;
  }
  if (roles.includes('tenant:admin')) {
    return <StatusBadge label="Acceso total" tone="blue" />;
  }
  const granular = extractGranularScopes(roles);
  if (granular.length === 0) {
    return <StatusBadge label="Sin permisos" tone="gray" />;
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
