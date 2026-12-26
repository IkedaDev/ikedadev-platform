import { Check, Copy, KeyRound, Link2, Mail, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { EffectiveFeatures, Permission } from '../../auth/permissions';
import type { Client, CustomerAccountView } from '../../types/api';
import { Button, Input, Select, StatusBadge, formatDateTime, useToast } from '../../ui';
import { resolveCustomerAuthUiCapabilities } from './customerAuthVisibility';

type FirstAccessMode = 'only_enable' | 'send_email' | 'generate_link';
type ReissueActivationMode = 'send_email' | 'generate_link';

export interface CreateCustomerAccountDrawerProps {
  mode?: 'create' | 'activation';
  /** Required when mode === 'activation'. */
  existingAccount?: CustomerAccountView;
  /** When opened from CRM, locks crm_client_id and prefills email/full_name. */
  lockedCrmClient?: Pick<Client, 'id' | 'full_name' | 'email'>;
  effectiveFeatures: Pick<EffectiveFeatures, 'customer_auth' | 'notifications' | 'crm'>;
  can: (permission: Permission) => boolean;
  allowedOrigins: readonly string[];
  passwordEnabled: boolean;
  onCreated?: (account: CustomerAccountView) => void;
  onClose: () => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ActivationOutcomeState {
  email: string;
  emailSent: boolean;
  emailWarning: string | null;
  activationUrl: string | null;
  expiresAt: string | null;
}

export function CreateCustomerAccountDrawer({
  mode = 'create',
  existingAccount,
  lockedCrmClient,
  effectiveFeatures,
  can,
  allowedOrigins,
  passwordEnabled,
  onCreated,
  onClose,
}: CreateCustomerAccountDrawerProps) {
  const { toast } = useToast();

  const caps = useMemo(
    () =>
      resolveCustomerAuthUiCapabilities({
        effectiveFeatures,
        can,
        allowedOrigins,
        passwordEnabled,
      }),
    [effectiveFeatures, can, allowedOrigins, passwordEnabled],
  );

  const [email, setEmail] = useState(
    existingAccount?.email ?? lockedCrmClient?.email ?? '',
  );
  const [fullName, setFullName] = useState(
    existingAccount?.full_name ?? lockedCrmClient?.full_name ?? '',
  );
  const [selectedCrmId, setSelectedCrmId] = useState(lockedCrmClient?.id ?? '');
  const [crmSearch, setCrmSearch] = useState('');
  const [crmOptions, setCrmOptions] = useState<Client[]>([]);
  const [loadingCrm, setLoadingCrm] = useState(false);

  const defaultCreateAccess: FirstAccessMode = caps.canSendActivationEmail
    ? 'send_email'
    : caps.canGenerateActivationLink
      ? 'generate_link'
      : 'only_enable';

  const defaultReissueAccess: ReissueActivationMode = caps.canSendActivationEmail
    ? 'send_email'
    : 'generate_link';

  const [createAccessMode, setCreateAccessMode] = useState<FirstAccessMode>(defaultCreateAccess);
  const [reissueAccessMode, setReissueAccessMode] =
    useState<ReissueActivationMode>(defaultReissueAccess);
  const [selectedOrigin, setSelectedOrigin] = useState(allowedOrigins[0] ?? '');

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ActivationOutcomeState | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (allowedOrigins.length > 0 && !allowedOrigins.includes(selectedOrigin)) {
      setSelectedOrigin(allowedOrigins[0]);
    }
  }, [allowedOrigins, selectedOrigin]);

  // Clear any activation URL from memory when unmounting
  useEffect(() => {
    return () => {
      setOutcome(null);
    };
  }, []);

  // Optional CRM client lookup only in create mode when CRM is enabled & readable and not locked
  useEffect(() => {
    if (mode !== 'create' || lockedCrmClient || !caps.canSelectCrmClient) {
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setLoadingCrm(true);
      const trimmed = crmSearch.trim();
      void bffClient
        .searchClients(
          {
            ...(trimmed
              ? {
                  filter: {
                    or: [
                      { field: 'full_name', operator: 'contains', value: trimmed },
                      { field: 'email', operator: 'contains', value: trimmed },
                    ],
                  },
                }
              : {}),
            orderBy: [{ field: 'created_at', direction: 'desc' }],
            pagination: { page: 1, limit: 20 },
          },
        )
        .then((res) => {
          if (active) setCrmOptions(res.data ?? []);
        })
        .catch(() => {
          if (active) setCrmOptions([]);
        })
        .finally(() => {
          if (active) setLoadingCrm(false);
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, lockedCrmClient, caps.canSelectCrmClient, crmSearch]);

  const handleCloseClean = () => {
    setOutcome(null);
    setCopied(false);
    onClose();
  };

  const handleCopyUrl = async () => {
    if (!outcome?.activationUrl) return;
    try {
      await navigator.clipboard.writeText(outcome.activationUrl);
      setCopied(true);
      toast.success('Enlace de activación copiado al portapapeles.');
    } catch {
      toast.error('No pudimos copiar el enlace. Selecciónalo manualmente desde el campo.');
    }
  };

  const handleSelectCrmClient = (crmId: string) => {
    setSelectedCrmId(crmId);
    const chosen = crmOptions.find((c) => c.id === crmId);
    if (chosen) {
      if (!email.trim() && chosen.email) {
        setEmail(chosen.email);
      }
      if (!fullName.trim() && chosen.full_name) {
        setFullName(chosen.full_name);
      }
    }
  };

  const handleSubmitCreate = async () => {
    if (saving) return;
    setFormError(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !EMAIL_RE.test(normalizedEmail)) {
      setFormError('Ingresa un correo electrónico válido.');
      return;
    }

    const sendEmail = createAccessMode === 'send_email' && caps.canSendActivationEmail;
    const generateLink = createAccessMode === 'generate_link' && caps.canGenerateActivationLink;

    setSaving(true);
    try {
      const result = await bffClient.createCustomerAuthAccount({
        email: normalizedEmail,
        ...(fullName.trim() ? { full_name: fullName.trim() } : {}),
        ...(lockedCrmClient?.id
          ? { crm_client_id: lockedCrmClient.id }
          : selectedCrmId
            ? { crm_client_id: selectedCrmId }
            : {}),
        send_activation_email: sendEmail,
        generate_activation_link: generateLink,
        ...((sendEmail || generateLink) && selectedOrigin
          ? { activation_origin: selectedOrigin }
          : {}),
      });

      onCreated?.(result.account);

      if (result.activation_url) {
        setOutcome({
          email: result.account.email,
          emailSent: result.email_sent,
          emailWarning: result.email_warning,
          activationUrl: result.activation_url,
          expiresAt: result.expires_at ?? null,
        });
        return;
      }

      if (result.email_sent) {
        toast.success(`Cuenta creada e invitación enviada a ${result.account.email}.`);
      } else {
        toast.success(`Acceso B2C habilitado para ${result.account.email}.`);
      }
      handleCloseClean();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo crear la cuenta de cliente.';
      setFormError(message);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitReissue = async () => {
    if (saving || !existingAccount) return;
    setFormError(null);

    const sendEmail = reissueAccessMode === 'send_email' && caps.canSendActivationEmail;
    const generateLink = reissueAccessMode === 'generate_link' && caps.canGenerateActivationLink;
    if (!sendEmail && !generateLink) {
      setFormError('No hay métodos de activación por contraseña disponibles para esta cuenta.');
      return;
    }

    setSaving(true);
    try {
      const result = await bffClient.issueCustomerAuthActivationLink(existingAccount.id, {
        send_email: sendEmail,
        generate_link: generateLink,
        ...(selectedOrigin ? { activation_origin: selectedOrigin } : {}),
      });

      if (result.activation_url) {
        setOutcome({
          email: existingAccount.email,
          emailSent: result.email_sent,
          emailWarning: result.email_warning,
          activationUrl: result.activation_url,
          expiresAt: result.expires_at,
        });
        return;
      }

      toast.success(`Invitación de activación enviada a ${existingAccount.email}.`);
      handleCloseClean();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo generar el enlace de activación.';
      setFormError(message);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(message);
      }
    } finally {
      setSaving(false);
    }
  };

  // Confirmation screen with copyable activation URL (never persisted; cleared on close/unmount)
  if (outcome) {
    return (
      <div className="stack-lg">
        <div
          className={`alert-banner ${
            outcome.emailWarning ? 'alert-banner-warning' : 'alert-banner-success'
          }`}
          role="status"
        >
          <div className="alert-banner-body stack-xs">
            <span className="font-semibold">
              {mode === 'create'
                ? 'Cuenta de cliente creada correctamente'
                : 'Enlace de activación generado'}
            </span>
            <span className="text-sm">
              {outcome.emailWarning
                ? outcome.emailWarning
                : `Comparte este enlace privado con ${outcome.email} (por ejemplo, por WhatsApp) para que defina su contraseña.`}
            </span>
          </div>
        </div>

        <div className="card card-compact stack-md">
          <div className="input-action-row">
            <Input
              label="Enlace de activación (un solo uso)"
              value={outcome.activationUrl ?? ''}
              readOnly
              aria-label="Enlace de activación de un solo uso"
            />
            <Button
              type="button"
              variant="primary"
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
              onClick={() => void handleCopyUrl()}
            >
              {copied ? 'Copiado' : 'Copiar enlace'}
            </Button>
          </div>
          {outcome.expiresAt && (
            <p className="text-xs text-muted">
              Válido hasta {formatDateTime(outcome.expiresAt)}. Por seguridad, este enlace no se
              vuelve a mostrar al cerrar este panel.
            </p>
          )}
        </div>

        <div className="row-end row-wrap">
          <Button type="button" variant="primary" onClick={handleCloseClean}>
            Listo, cerrar
          </Button>
        </div>
      </div>
    );
  }

  // Re-issue activation mode
  if (mode === 'activation' && existingAccount) {
    return (
      <div className="stack-lg">
        <div className="card card-compact stack-xs">
          <span className="text-xs font-semibold text-muted">Cuenta seleccionada</span>
          <span className="font-semibold">{existingAccount.full_name || 'Sin nombre'}</span>
          <span className="text-sm text-muted">{existingAccount.email}</span>
        </div>

        {!passwordEnabled ? (
          <div className="alert-banner alert-banner-info" role="status">
            <div className="alert-banner-body text-sm">
              El inicio de sesión con contraseña está desactivado en tu negocio. Esta clienta entra
              directamente con los métodos sin contraseña configurados (código OTP o login social).
            </div>
          </div>
        ) : allowedOrigins.length === 0 ? (
          <div className="alert-banner alert-banner-warning" role="status">
            <div className="alert-banner-body text-sm">
              Configura al menos un dominio en <strong>Orígenes de redirección</strong> (pestaña
              Métodos y Seguridad) para poder generar enlaces de activación.
            </div>
          </div>
        ) : (
          <div className="stack-md">
            <Select
              label="Cómo entregar la activación"
              value={reissueAccessMode}
              disabled={saving}
              onChange={(e) => setReissueAccessMode(e.target.value as ReissueActivationMode)}
            >
              {caps.canSendActivationEmail && (
                <option value="send_email">Enviar invitación de activación por correo</option>
              )}
              {caps.canGenerateActivationLink && (
                <option value="generate_link">
                  Generar enlace de activación para copiar (WhatsApp)
                </option>
              )}
            </Select>

            {allowedOrigins.length > 1 && (
              <Select
                label="Sitio web de destino"
                value={selectedOrigin}
                disabled={saving}
                onChange={(e) => setSelectedOrigin(e.target.value)}
              >
                {allowedOrigins.map((origin) => (
                  <option key={origin} value={origin}>
                    {origin}
                  </option>
                ))}
              </Select>
            )}

            <p className="text-xs text-muted">
              Al emitir un nuevo enlace, cualquier enlace de activación o recuperación anterior de
              esta cuenta quedará invalidado automáticamente.
            </p>
          </div>
        )}

        {formError && (
          <div className="alert-banner alert-banner-danger" role="alert">
            <div className="alert-banner-body text-sm">{formError}</div>
          </div>
        )}

        <div className="row-end row-wrap">
          <Button type="button" variant="secondary" onClick={handleCloseClean} disabled={saving}>
            Cancelar
          </Button>
          {caps.canUsePasswordActivation && allowedOrigins.length > 0 && (
            <Button
              type="button"
              variant="primary"
              icon={reissueAccessMode === 'send_email' ? <Mail size={14} /> : <KeyRound size={14} />}
              isLoading={saving}
              onClick={() => void handleSubmitReissue()}
            >
              {reissueAccessMode === 'send_email' ? 'Enviar invitación' : 'Generar enlace'}
            </Button>
          )}
        </div>
      </div>
    );
  }

  // Create mode
  const showOriginSelect =
    (createAccessMode === 'send_email' || createAccessMode === 'generate_link') &&
    allowedOrigins.length > 1;

  return (
    <div className="stack-lg">
      <div className="stack-md">
        <Input
          label="Correo electrónico"
          type="email"
          placeholder="cliente@ejemplo.cl"
          value={email}
          disabled={saving}
          required
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          label="Nombre completo (opcional)"
          placeholder="Ej: Camila Soto"
          value={fullName}
          disabled={saving}
          maxLength={150}
          onChange={(e) => setFullName(e.target.value)}
        />

        {lockedCrmClient ? (
          <div className="card card-compact stack-xs">
            <div className="row-between row-wrap">
              <span className="text-xs font-semibold text-muted">Ficha CRM vinculada</span>
              <StatusBadge label="Vinculada" tone="blue" />
            </div>
            <span className="text-sm font-semibold">{lockedCrmClient.full_name}</span>
          </div>
        ) : (
          caps.canSelectCrmClient && (
            <div className="stack-xs">
              <Input
                label="Buscar ficha CRM (opcional)"
                placeholder="Filtrar clientes por nombre o correo..."
                value={crmSearch}
                disabled={saving}
                onChange={(e) => setCrmSearch(e.target.value)}
              />
              <Select
                label="Vincular con ficha CRM"
                value={selectedCrmId}
                disabled={saving || loadingCrm}
                onChange={(e) => handleSelectCrmClient(e.target.value)}
              >
                <option value="">Sin vincular a ficha CRM</option>
                {crmOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name}
                    {c.email ? ` (${c.email})` : ''}
                  </option>
                ))}
              </Select>
            </div>
          )
        )}
      </div>

      <div className="stack-sm">
        <span className="text-xs font-semibold text-muted">Primer acceso (sin contraseña manual)</span>

        {!passwordEnabled && (
          <div className="alert-banner alert-banner-info" role="status">
            <div className="alert-banner-body text-sm">
              El acceso con contraseña está desactivado en tu configuración. La cuenta se habilitará
              sin contraseña para que la clienta ingrese directamente con código OTP o login social.
            </div>
          </div>
        )}

        <Select
          label="Opción de primer acceso"
          value={createAccessMode}
          disabled={saving}
          onChange={(e) => setCreateAccessMode(e.target.value as FirstAccessMode)}
        >
          <option value="only_enable">
            Solo habilitar acceso (OTP por correo o Google)
          </option>
          {caps.canSendActivationEmail && (
            <option value="send_email">Enviar invitación de activación por correo</option>
          )}
          {caps.canGenerateActivationLink && (
            <option value="generate_link">
              Generar enlace de activación para copiar (WhatsApp)
            </option>
          )}
        </Select>

        {passwordEnabled && allowedOrigins.length === 0 && (
          <p className="text-xs text-muted">
            Para enviar invitaciones por correo o generar enlaces de activación, agrega primero el
            dominio de tu sitio en <strong>Métodos y Seguridad → Orígenes de redirección</strong>.
          </p>
        )}

        {passwordEnabled &&
          allowedOrigins.length > 0 &&
          !caps.canSendActivationEmail && (
            <p className="text-xs text-muted">
              El envío automático por correo requiere el módulo de Notificaciones activo y permiso
              de envío de correos. Puedes usar el enlace copiable para WhatsApp.
            </p>
          )}

        {showOriginSelect && (
          <Select
            label="Sitio web de destino"
            value={selectedOrigin}
            disabled={saving}
            onChange={(e) => setSelectedOrigin(e.target.value)}
          >
            {allowedOrigins.map((origin) => (
              <option key={origin} value={origin}>
                {origin}
              </option>
            ))}
          </Select>
        )}
      </div>

      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body text-sm">{formError}</div>
        </div>
      )}

      <div className="row-end row-wrap">
        <Button type="button" variant="secondary" onClick={handleCloseClean} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant="primary"
          icon={
            createAccessMode === 'send_email' ? (
              <Mail size={14} />
            ) : createAccessMode === 'generate_link' ? (
              <Link2 size={14} />
            ) : (
              <ShieldCheck size={14} />
            )
          }
          isLoading={saving}
          onClick={() => void handleSubmitCreate()}
        >
          {createAccessMode === 'send_email'
            ? 'Crear y enviar invitación'
            : createAccessMode === 'generate_link'
              ? 'Crear y generar enlace'
              : 'Crear acceso'}
        </Button>
      </div>
    </div>
  );
}
