import { AlertTriangle, Check, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { OnboardTenantResult } from '../../types/api';
import { Button, useToast } from '../../ui';
import { buildPortalAccessUrl, buildWelcomeSummary } from './platformHelpers';

export interface OnboardingCredentialsModalProps {
  result: OnboardTenantResult;
  suppliedPassword?: string;
  onClose: () => void;
}

export function OnboardingCredentialsModal({
  result,
  suppliedPassword,
  onClose,
}: OnboardingCredentialsModalProps) {
  const { toast } = useToast();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const accessUrl = buildPortalAccessUrl(result.tenant.slug);
  const adminPassword = result.initialAdmin?.generated_password || suppliedPassword || '';

  const handleCopy = async (id: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(id);
      toast.success(`${label} copiado al portapapeles.`);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === id ? null : curr));
      }, 2000);
    } catch {
      toast.error('No se pudo copiar automáticamente. Selecciónalo manualmente.');
    }
  };

  const handleCopySummary = () => {
    const summary = buildWelcomeSummary(result, suppliedPassword);
    void handleCopy('summary', summary, 'Resumen de bienvenida');
  };

  return (
    <div className="stack-md">
      <div className="alert-banner alert-banner-success" role="status">
        <ShieldCheck size={18} />
        <div className="alert-banner-body">
          <strong>{result.tenant.name}</strong> fue dado de alta correctamente. Guarda estas
          credenciales ahora: las contraseñas temporales y API Keys se muestran{' '}
          <strong>una sola vez</strong>.
        </div>
      </div>

      {result.warnings && result.warnings.length > 0 && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <AlertTriangle size={18} />
          <div className="alert-banner-body">
            <strong>Avisos del alta parcial:</strong>
            <ul className="platform-warning-list">
              {result.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="platform-credential-card">
        <div className="platform-credential-row">
          <div className="min-w-0">
            <div className="text-xs text-muted">ID del Negocio (UUID)</div>
            <code className="platform-code-value">{result.tenant.id}</code>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={copiedKey === 'tenantId' ? <Check size={14} /> : <Copy size={14} />}
            onClick={() => void handleCopy('tenantId', result.tenant.id, 'UUID del negocio')}
          >
            {copiedKey === 'tenantId' ? 'Copiado' : 'Copiar'}
          </Button>
        </div>

        <div className="platform-credential-row">
          <div className="min-w-0">
            <div className="text-xs text-muted">URL de acceso al portal</div>
            <code className="platform-code-value">{accessUrl}</code>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={copiedKey === 'url' ? <Check size={14} /> : <Copy size={14} />}
            onClick={() => void handleCopy('url', accessUrl, 'URL de acceso')}
          >
            {copiedKey === 'url' ? 'Copiado' : 'Copiar'}
          </Button>
        </div>

        {result.initialAdmin && (
          <>
            <div className="platform-credential-row">
              <div className="min-w-0">
                <div className="text-xs text-muted">Correo del Administrador</div>
                <code className="platform-code-value">{result.initialAdmin.user.email}</code>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={copiedKey === 'email' ? <Check size={14} /> : <Copy size={14} />}
                onClick={() =>
                  void handleCopy('email', result.initialAdmin!.user.email, 'Correo del admin')
                }
              >
                {copiedKey === 'email' ? 'Copiado' : 'Copiar'}
              </Button>
            </div>

            {adminPassword && (
              <div className="platform-credential-row">
                <div className="min-w-0">
                  <div className="text-xs text-muted">
                    Contraseña temporal (cambio obligatorio al ingresar)
                  </div>
                  <code className="platform-code-value">{adminPassword}</code>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={copiedKey === 'password' ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => void handleCopy('password', adminPassword, 'Contraseña temporal')}
                >
                  {copiedKey === 'password' ? 'Copiado' : 'Copiar'}
                </Button>
              </div>
            )}
          </>
        )}

        {result.initialApiKey && (
          <div className="platform-credential-row">
            <div className="min-w-0">
              <div className="text-xs text-muted row-xs">
                <KeyRound size={12} />
                <span>API Key M2M ({result.initialApiKey.key.name})</span>
              </div>
              <code className="platform-code-value">{result.initialApiKey.raw_key}</code>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={copiedKey === 'apiKey' ? <Check size={14} /> : <Copy size={14} />}
              onClick={() =>
                void handleCopy('apiKey', result.initialApiKey!.raw_key, 'API Key')
              }
            >
              {copiedKey === 'apiKey' ? 'Copiado' : 'Copiar'}
            </Button>
          </div>
        )}
      </div>

      <div className="row-between row-wrap">
        <Button
          variant="primary"
          icon={copiedKey === 'summary' ? <Check size={15} /> : <Copy size={15} />}
          onClick={handleCopySummary}
        >
          {copiedKey === 'summary' ? 'Resumen copiado' : 'Copiar resumen de bienvenida'}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Listo
        </Button>
      </div>
    </div>
  );
}
