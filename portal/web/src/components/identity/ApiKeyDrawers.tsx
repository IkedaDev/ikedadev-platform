import { Check, Copy } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { ApiKeyScopeCatalog, CreatedApiKey, TenantFeatures } from '../../types/api';
import { Button, Input, useToast } from '../../ui';
import { ApiKeyScopeSelector } from './ApiKeyScopeSelector';

export interface ApiKeyDrawerFormProps {
  catalog: ApiKeyScopeCatalog | null;
  tenantFeatures?: TenantFeatures;
  onDirtyChange: (dirty: boolean) => void;
  onCreated: (created: CreatedApiKey) => void;
  onCancel: () => void;
}

export function ApiKeyDrawerForm({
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

export function ApiKeyRevealContent({ createdKey }: { createdKey: CreatedApiKey }) {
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
