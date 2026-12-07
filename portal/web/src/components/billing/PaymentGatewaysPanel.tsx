import { CreditCard, KeyRound, Pencil, Plus, ShieldCheck, Star, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  GatewayEnvironment,
  GatewayProvider,
  PaymentGatewayPublicView,
} from '../../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useModal,
  useToast,
} from '../../ui';

const PROVIDER_OPTIONS: Array<{ value: GatewayProvider; label: string; external: boolean }> = [
  { value: 'MERCADOPAGO', label: 'Mercado Pago (Checkout Pro + Webhooks)', external: true },
  { value: 'MANUAL', label: 'Cobro Manual (Transferencia / Efectivo / POS)', external: false },
  { value: 'STRIPE', label: 'Stripe (próximamente)', external: true },
  { value: 'TRANSBANK', label: 'Transbank Webpay (próximamente)', external: true },
  { value: 'KHIPU', label: 'Khipu (próximamente)', external: true },
  { value: 'PAYPAL', label: 'PayPal (próximamente)', external: true },
];

const SUPPORTED_CURRENCY_OPTIONS = [
  { code: 'CLP', label: 'CLP (Peso chileno)' },
  { code: 'USD', label: 'USD (Dólar)' },
  { code: 'ARS', label: 'ARS (Peso argentino)' },
  { code: 'EUR', label: 'EUR (Euro)' },
  { code: 'MXN', label: 'MXN (Peso mexicano)' },
] as const;

export interface PaymentGatewaysPanelProps {
  mode: 'tenant' | 'platform';
  canManage: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function PaymentGatewaysPanel({
  mode,
  canManage,
  onDirtyChange,
}: PaymentGatewaysPanelProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [gateways, setGateways] = useState<PaymentGatewayPublicView[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<PaymentGatewayPublicView | null>(null);

  // Form fields (secrets are write-only and never pre-populated from API responses)
  const [provider, setProvider] = useState<GatewayProvider>('MERCADOPAGO');
  const [displayName, setDisplayName] = useState('');
  const [environment, setEnvironment] = useState<GatewayEnvironment>('SANDBOX');
  const [currencies, setCurrencies] = useState<string[]>(['CLP']);
  const [accessToken, setAccessToken] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadGateways = useCallback(async () => {
    setLoading(true);
    try {
      const list =
        mode === 'platform'
          ? await bffClient.listPlatformBillingGateways()
          : await bffClient.listBillingGateways();
      setGateways(list);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudieron cargar las pasarelas de pago.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [mode, toast]);

  useEffect(() => {
    void loadGateways();
  }, [loadGateways]);

  const resetForm = useCallback(() => {
    setEditing(null);
    setProvider('MERCADOPAGO');
    setDisplayName('');
    setEnvironment('SANDBOX');
    setCurrencies(['CLP']);
    setAccessToken('');
    setWebhookSecret('');
    setIsActive(true);
    setIsDefault(gateways.length === 0);
    setShowForm(false);
    onDirtyChange?.(false);
  }, [gateways.length, onDirtyChange]);

  const openCreateForm = () => {
    setEditing(null);
    setProvider('MERCADOPAGO');
    setDisplayName(mode === 'platform' ? 'Mercado Pago Plataforma' : 'Mercado Pago');
    setEnvironment('SANDBOX');
    setCurrencies(['CLP']);
    setAccessToken('');
    setWebhookSecret('');
    setIsActive(true);
    setIsDefault(gateways.length === 0);
    setShowForm(true);
    onDirtyChange?.(true);
  };

  const openEditForm = (gw: PaymentGatewayPublicView) => {
    setEditing(gw);
    setProvider(gw.provider);
    setDisplayName(gw.display_name);
    setEnvironment(gw.environment);
    setCurrencies(gw.supported_currencies.length > 0 ? [...gw.supported_currencies] : ['CLP']);
    setAccessToken('');
    setWebhookSecret('');
    setIsActive(gw.is_active);
    setIsDefault(gw.is_default);
    setShowForm(true);
    onDirtyChange?.(true);
  };

  const toggleCurrency = (code: string) => {
    setCurrencies((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
    onDirtyChange?.(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage || saving) return;

    if (!displayName.trim()) {
      toast.error('Ingresa un nombre visible para la pasarela.');
      return;
    }
    if (currencies.length === 0) {
      toast.error('Selecciona al menos una moneda soportada.');
      return;
    }

    const requiresCredentials = provider !== 'MANUAL';
    if (!editing && requiresCredentials && !accessToken.trim()) {
      toast.error('Ingresa el Access Token de la pasarela.');
      return;
    }

    const credentialsPatch: Record<string, string> = {};
    if (accessToken.trim()) {
      credentialsPatch.access_token = accessToken.trim();
    }
    if (webhookSecret.trim()) {
      credentialsPatch.webhook_secret = webhookSecret.trim();
    }

    setSaving(true);
    try {
      if (editing) {
        const payload: Record<string, unknown> = {
          display_name: displayName.trim(),
          environment,
          supported_currencies: currencies,
          is_active: isActive,
          is_default: isDefault,
          ...(Object.keys(credentialsPatch).length > 0 ? { credentials: credentialsPatch } : {}),
        };
        if (mode === 'platform') {
          await bffClient.updatePlatformBillingGateway(editing.id, payload);
        } else {
          await bffClient.updateBillingGateway(editing.id, payload);
        }
        toast.success('Pasarela actualizada correctamente.');
      } else {
        const payload: Record<string, unknown> = {
          provider,
          display_name: displayName.trim(),
          environment,
          supported_currencies: currencies,
          credentials: credentialsPatch,
          is_active: isActive,
          is_default: isDefault,
        };
        if (mode === 'platform') {
          await bffClient.createPlatformBillingGateway(payload);
        } else {
          await bffClient.createBillingGateway(payload);
        }
        toast.success('Pasarela de pago configurada correctamente.');
      }

      resetForm();
      await loadGateways();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar la pasarela.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSetDefault = async (gw: PaymentGatewayPublicView) => {
    if (!canManage || busyId !== null || gw.is_default) return;
    setBusyId(gw.id);
    try {
      const payload = { is_default: true, is_active: true };
      if (mode === 'platform') {
        await bffClient.updatePlatformBillingGateway(gw.id, payload);
      } else {
        await bffClient.updateBillingGateway(gw.id, payload);
      }
      toast.success(`"${gw.display_name}" marcada como pasarela por defecto.`);
      await loadGateways();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo actualizar la pasarela.');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (gw: PaymentGatewayPublicView) => {
    if (!canManage || busyId !== null) return;
    const ok = await confirm({
      title: `Eliminar pasarela "${gw.display_name}"`,
      message:
        'Las credenciales asociadas dejarán de usarse para nuevos cobros. Las facturas y transacciones históricas se conservan. ¿Continuar?',
      variant: 'danger',
      confirmLabel: 'Eliminar pasarela',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setBusyId(gw.id);
    try {
      if (mode === 'platform') {
        await bffClient.deletePlatformBillingGateway(gw.id);
      } else {
        await bffClient.deleteBillingGateway(gw.id);
      }
      toast.success(`Pasarela "${gw.display_name}" eliminada.`);
      await loadGateways();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar la pasarela.');
      }
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className="stack-md">
        <Skeleton variant="line-lg" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <div className="row-between row-wrap gap-sm">
        <div className="stack-xs">
          <div className="row-xs">
            <CreditCard size={16} />
            <h4 className="platform-section-title">
              {mode === 'platform'
                ? 'Pasarelas de Cobro de Plataforma (Colector SaaS)'
                : 'Pasarelas de Pago del Negocio'}
            </h4>
          </div>
          <p className="text-xs text-muted">
            {mode === 'platform'
              ? 'Credenciales de tu tenant de plataforma usadas para cobrar suscripciones SaaS a los negocios clientes.'
              : 'Configura tus credenciales propias (ej. Mercado Pago) para cobrar facturas y suscripciones a tus clientes.'}
          </p>
        </div>

        {canManage && !showForm && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={openCreateForm}
          >
            Nueva pasarela
          </Button>
        )}
      </div>

      <div className="alert-banner alert-banner-info" role="note">
        <div className="alert-banner-body text-xs">
          Las credenciales (<code>access_token</code> y <code>webhook_secret</code>) se almacenan de
          forma segura y <strong>nunca se vuelven a mostrar</strong> en respuestas de API. Para
          Mercado Pago, configura la URL de notificaciones en tu panel de desarrollador apuntando a{' '}
          <code>POST /v1/webhooks/gateways/mercadopago?tenant_id=&lt;tu_tenant_id&gt;</code>.
        </div>
      </div>

      {showForm && canManage && (
        <form className="card stack-md" onSubmit={handleSubmit}>
          <div className="row-between row-wrap gap-sm">
            <strong className="text-sm">
              {editing ? `Editar pasarela: ${editing.display_name}` : 'Nueva pasarela de pago'}
            </strong>
            <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
              Cancelar
            </Button>
          </div>

          <div className="form-grid-2">
            <Select
              label="Proveedor"
              value={provider}
              disabled={Boolean(editing) || saving}
              onChange={(e) => {
                const next = e.target.value as GatewayProvider;
                setProvider(next);
                onDirtyChange?.(true);
              }}
            >
              {PROVIDER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>

            <Select
              label="Entorno"
              value={environment}
              disabled={saving}
              onChange={(e) => {
                setEnvironment(e.target.value as GatewayEnvironment);
                onDirtyChange?.(true);
              }}
            >
              <option value="SANDBOX">SANDBOX (Pruebas)</option>
              <option value="PRODUCTION">PRODUCTION (Producción)</option>
            </Select>
          </div>

          <Input
            label="Nombre descriptivo"
            required
            value={displayName}
            disabled={saving}
            onChange={(e) => {
              setDisplayName(e.target.value);
              onDirtyChange?.(true);
            }}
            placeholder={
              mode === 'platform' ? 'Mercado Pago Plataforma (CLP)' : 'Mercado Pago Principal'
            }
          />

          <div className="field">
            <span className="field-label">Monedas soportadas (ISO 4217)</span>
            <div className="row-wrap gap-sm">
              {SUPPORTED_CURRENCY_OPTIONS.map((c) => (
                <Checkbox
                  key={c.code}
                  checked={currencies.includes(c.code)}
                  disabled={saving}
                  onChange={() => toggleCurrency(c.code)}
                >
                  <span className="text-xs">{c.label}</span>
                </Checkbox>
              ))}
            </div>
          </div>

          {provider !== 'MANUAL' && (
            <div className="form-grid-2">
              <Input
                label={editing ? 'Access Token (rotar opcionalmente)' : 'Access Token'}
                type="password"
                required={!editing}
                value={accessToken}
                disabled={saving}
                onChange={(e) => {
                  setAccessToken(e.target.value);
                  onDirtyChange?.(true);
                }}
                placeholder="APP_USR-..."
                hint={
                  editing
                    ? 'Déjalo vacío para conservar el Access Token actual.'
                    : 'Token privado de producción o pruebas del proveedor.'
                }
              />

              <Input
                label={
                  editing ? 'Webhook Secret HMAC (rotar opcionalmente)' : 'Webhook Secret HMAC'
                }
                type="password"
                value={webhookSecret}
                disabled={saving}
                onChange={(e) => {
                  setWebhookSecret(e.target.value);
                  onDirtyChange?.(true);
                }}
                placeholder="Clave secreta de firma de webhooks"
                hint={
                  editing
                    ? 'Déjalo vacío para conservar el secreto actual.'
                    : 'Recomendado para verificar la firma x-signature en webhooks.'
                }
              />
            </div>
          )}

          <div className="row-wrap gap-md">
            <Checkbox
              checked={isActive}
              disabled={saving}
              onChange={(e) => {
                setIsActive(e.target.checked);
                onDirtyChange?.(true);
              }}
            >
              <span className="text-sm">Pasarela activa</span>
            </Checkbox>

            <Checkbox
              checked={isDefault}
              disabled={saving}
              onChange={(e) => {
                setIsDefault(e.target.checked);
                onDirtyChange?.(true);
              }}
            >
              <span className="text-sm">Usar como pasarela por defecto</span>
            </Checkbox>
          </div>

          <div className="row-end gap-sm">
            <Button type="button" variant="ghost" onClick={resetForm} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" isLoading={saving}>
              {editing ? 'Guardar cambios' : 'Guardar pasarela'}
            </Button>
          </div>
        </form>
      )}

      {gateways.length === 0 ? (
        <EmptyState
          icon={<CreditCard size={28} />}
          title="Sin pasarelas configuradas"
          description={
            mode === 'platform'
              ? 'Agrega tu cuenta de Mercado Pago u otra pasarela para generar enlaces de cobro SaaS. El cobro manual siempre está disponible.'
              : 'Configura tu primera pasarela de pago para emitir enlaces de cobro a tus clientes.'
          }
          action={
            canManage && !showForm ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={openCreateForm}
              >
                Configurar pasarela
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="stack-sm">
          {gateways.map((gw) => (
            <div key={gw.id} className="platform-list-row">
              <div className="stack-xs min-w-0">
                <div className="row-xs row-wrap">
                  <strong className="text-sm">{gw.display_name}</strong>
                  <StatusBadge label={gw.provider} tone="blue" />
                  <StatusBadge
                    label={gw.environment}
                    tone={gw.environment === 'PRODUCTION' ? 'emerald' : 'amber'}
                  />
                  <StatusBadge
                    label={gw.is_active ? 'Activa' : 'Inactiva'}
                    tone={gw.is_active ? 'emerald' : 'gray'}
                  />
                  {gw.is_default && <StatusBadge label="Por defecto" tone="emerald" />}
                </div>

                <div className="row-xs row-wrap">
                  {gw.supported_currencies.map((curr) => (
                    <StatusBadge key={curr} label={curr} tone="gray" />
                  ))}
                  {gw.has_credentials && (
                    <span className="row-xs text-xs text-muted">
                      <KeyRound size={12} />
                      <span>Credenciales guardadas</span>
                    </span>
                  )}
                  {gw.has_webhook_secret && (
                    <span className="row-xs text-xs text-muted">
                      <ShieldCheck size={12} />
                      <span>Webhook HMAC configurado</span>
                    </span>
                  )}
                </div>

                <span className="text-xs text-muted">
                  Actualizada: {formatDateTime(gw.updated_at)}
                </span>
              </div>

              {canManage && (
                <div className="row-xs row-wrap">
                  {!gw.is_default && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={<Star size={13} />}
                      isLoading={busyId === gw.id}
                      disabled={busyId !== null}
                      onClick={() => void handleSetDefault(gw)}
                    >
                      Por defecto
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    icon={<Pencil size={13} />}
                    disabled={busyId !== null}
                    onClick={() => openEditForm(gw)}
                  >
                    Editar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={13} />}
                    disabled={busyId !== null}
                    onClick={() => void handleDelete(gw)}
                    aria-label={`Eliminar ${gw.display_name}`}
                    title="Eliminar pasarela"
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
