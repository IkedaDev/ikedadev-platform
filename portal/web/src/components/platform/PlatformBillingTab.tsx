import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Play,
  Plus,
  Receipt,
  Repeat,
  ShieldAlert,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  BillingInterval,
  GatewayProvider,
  Invoice,
  PlatformBillingWebhook,
  PlatformCheckoutGatewayOption,
  PlatformRecurringSetupResult,
  PlatformSubscription,
  PlatformSubscriptionCheckoutResult,
  PlatformSubscriptionStatus,
  PlatformTenant,
} from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useModal,
  useToast,
  type StatusTone,
} from '../../ui';

const PLATFORM_WEBHOOK_EVENT_OPTIONS = [
  { id: 'platform.subscription.expiring_soon', label: 'Vencimiento próximo (expiring_soon)' },
  { id: 'platform.subscription.past_due', label: 'En mora (past_due)' },
  { id: 'platform.subscription.suspended', label: 'Suspendido / desactivar web (suspended)' },
  { id: 'platform.subscription.canceled', label: 'Cancelado (canceled)' },
  { id: 'platform.subscription.reactivated', label: 'Reactivado / habilitar web (reactivated)' },
] as const;

const STATUS_META: Record<PlatformSubscriptionStatus, { label: string; tone: StatusTone }> = {
  TRIALING: { label: 'Prueba (TRIALING)', tone: 'blue' },
  ACTIVE: { label: 'Activa (ACTIVE)', tone: 'emerald' },
  PAST_DUE: { label: 'En mora (PAST_DUE)', tone: 'amber' },
  SUSPENDED: { label: 'Suspendida (SUSPENDED)', tone: 'red' },
  CANCELED: { label: 'Cancelada (CANCELED)', tone: 'gray' },
};

const CURRENCY_DECIMALS: Record<string, number> = {
  CLP: 0,
  USD: 2,
  ARS: 2,
};

const MANUAL_PAYMENT_METHODS = [
  { value: 'bank_transfer', label: 'Transferencia bancaria' },
  { value: 'cash', label: 'Efectivo' },
  { value: 'agreement', label: 'Acuerdo comercial' },
  { value: 'pos', label: 'Terminal POS' },
] as const;

function formatMinorMoney(amount: number, currency: string, minorUnitDecimals: number): string {
  const divisor = 10 ** Math.max(0, minorUnitDecimals);
  const major = amount / divisor;
  try {
    return new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: minorUnitDecimals,
      maximumFractionDigits: minorUnitDecimals,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(minorUnitDecimals)}`;
  }
}

function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function dateInputToEndOfDayIso(dateStr: string): string | undefined {
  const trimmed = dateStr.trim();
  if (!trimmed) return undefined;
  return new Date(`${trimmed}T23:59:59.000Z`).toISOString();
}

export interface PlatformBillingTabProps {
  tenant: PlatformTenant;
  onDirtyChange: (dirty: boolean) => void;
}

export function PlatformBillingTab({ tenant, onDirtyChange }: PlatformBillingTabProps) {
  const { toast } = useToast();
  const { confirm } = useModal();

  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState<PlatformSubscription | null>(null);
  const [webhooks, setWebhooks] = useState<PlatformBillingWebhook[]>([]);
  const [gateways, setGateways] = useState<PlatformCheckoutGatewayOption[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);

  // Dynamic SaaS checkout state
  const [selectedGatewayKey, setSelectedGatewayKey] = useState('');
  const [payerEmail, setPayerEmail] = useState('');
  const [manualMethod, setManualMethod] = useState('bank_transfer');
  const [checkoutNotes, setCheckoutNotes] = useState('');
  const [generatingCheckout, setGeneratingCheckout] = useState(false);
  const [checkoutResult, setCheckoutResult] = useState<PlatformSubscriptionCheckoutResult | null>(
    null,
  );
  const [copiedCheckoutUrl, setCopiedCheckoutUrl] = useState(false);
  const [settingUpRecurring, setSettingUpRecurring] = useState(false);
  const [cancelingRecurring, setCancelingRecurring] = useState(false);
  const [recurringResult, setRecurringResult] = useState<PlatformRecurringSetupResult | null>(null);
  const [copiedRecurringUrl, setCopiedRecurringUrl] = useState(false);

  // Subscription form state
  const [planCode, setPlanCode] = useState('IKEDA-PRO');
  const [planName, setPlanName] = useState('Plan Profesional');
  const [status, setStatus] = useState<PlatformSubscriptionStatus>('ACTIVE');
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('MONTH');
  const [currency, setCurrency] = useState('CLP');
  const [amountMajor, setAmountMajor] = useState('49990');
  const [periodEndDate, setPeriodEndDate] = useState('');
  const [graceEndDate, setGraceEndDate] = useState('');
  const [savingSub, setSavingSub] = useState(false);

  // Suspension webhook form state
  const [showNewHook, setShowNewHook] = useState(false);
  const [hookName, setHookName] = useState('');
  const [hookUrl, setHookUrl] = useState('');
  const [hookSecret, setHookSecret] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>([
    'platform.subscription.past_due',
    'platform.subscription.suspended',
    'platform.subscription.reactivated',
  ]);
  const [savingHook, setSavingHook] = useState(false);
  const [busyHookId, setBusyHookId] = useState<string | null>(null);

  const hydrateSubForm = useCallback((sub: PlatformSubscription | null) => {
    if (!sub) return;
    setPlanCode(sub.plan_code);
    setPlanName(sub.plan_name);
    setStatus(sub.status);
    setBillingInterval(sub.billing_interval);
    setCurrency(sub.currency);
    const divisor = 10 ** Math.max(0, sub.minor_unit_decimals);
    setAmountMajor(String(sub.amount / divisor));
    setPeriodEndDate(toDateInputValue(sub.current_period_end));
    setGraceEndDate(toDateInputValue(sub.grace_period_ends_at));
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [sub, hooks, gwList, invList] = await Promise.all([
        bffClient.getPlatformTenantSubscription(tenant.id),
        bffClient.listPlatformTenantBillingWebhooks(tenant.id),
        bffClient.listPlatformTenantSubscriptionGateways(tenant.id).catch(() => []),
        bffClient.listPlatformTenantSubscriptionInvoices(tenant.id).catch(() => []),
      ]);
      setSubscription(sub);
      hydrateSubForm(sub);
      setWebhooks(hooks);
      setGateways(gwList);
      setInvoices(invList);
      if (gwList.length > 0) {
        const preferred =
          gwList.find((g) => sub && g.provider === sub.gateway_provider) ??
          gwList.find((g) => g.is_default) ??
          gwList[0];
        setSelectedGatewayKey(
          `${preferred.provider}:${preferred.environment ?? 'ANY'}`,
        );
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la suscripción SaaS ni los webhooks de suspensión.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [tenant.id, hydrateSubForm, toast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveSubscription = async (e: FormEvent) => {
    e.preventDefault();
    if (!planCode.trim() || !planName.trim() || savingSub) {
      toast.error('Código y nombre del plan son obligatorios.');
      return;
    }
    const decimals = CURRENCY_DECIMALS[currency] ?? 2;
    const parsedAmount = Number(amountMajor);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      toast.error('Ingresa un monto válido.');
      return;
    }

    if (
      subscription &&
      subscription.status !== 'SUSPENDED' &&
      status === 'SUSPENDED'
    ) {
      const ok = await confirm({
        title: `Suspender suscripción de "${tenant.name}"`,
        message:
          'Se dispararán los webhooks firmados de suspensión para desactivar la web del negocio de forma no destructiva (sin borrar datos). ¿Deseas continuar?',
        variant: 'danger',
        confirmLabel: 'Suspender suscripción',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;
    }

    const amountMinor = Math.round(parsedAmount * 10 ** decimals);
    const periodEndIso = dateInputToEndOfDayIso(periodEndDate);
    const graceEndIso = dateInputToEndOfDayIso(graceEndDate);

    setSavingSub(true);
    try {
      let saved: PlatformSubscription;
      if (subscription) {
        saved = await bffClient.updatePlatformTenantSubscription(tenant.id, subscription.id, {
          plan_code: planCode.trim().toUpperCase(),
          plan_name: planName.trim(),
          status,
          currency,
          amount: amountMinor,
          current_period_end: periodEndIso,
          grace_period_ends_at: graceEndIso ?? null,
        });
      } else {
        saved = await bffClient.createPlatformTenantSubscription(tenant.id, {
          plan_code: planCode.trim().toUpperCase(),
          plan_name: planName.trim(),
          status,
          billing_interval: billingInterval,
          currency,
          amount: amountMinor,
          current_period_end: periodEndIso,
          grace_period_ends_at: graceEndIso ?? null,
        });
      }
      setSubscription(saved);
      hydrateSubForm(saved);
      onDirtyChange(false);
      toast.success('Suscripción SaaS guardada correctamente.');
      // Reload webhooks to reflect any freshly triggered last_triggered_at / last_status_code
      const refreshedHooks = await bffClient.listPlatformTenantBillingWebhooks(tenant.id).catch(() => webhooks);
      setWebhooks(refreshedHooks);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar la suscripción.');
      }
    } finally {
      setSavingSub(false);
    }
  };

  const selectedGateway = gateways.find(
    (g) => `${g.provider}:${g.environment ?? 'ANY'}` === selectedGatewayKey,
  );

  const selectedGatewaySupportsCurrency =
    !selectedGateway ||
    !subscription ||
    selectedGateway.supported_currencies.length === 0 ||
    selectedGateway.supported_currencies.some(
      (c) => c.toUpperCase() === subscription.currency.toUpperCase(),
    );

  const handleGenerateCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (!subscription || !selectedGateway || generatingCheckout) return;

    if (!selectedGatewaySupportsCurrency) {
      toast.error(
        `La pasarela "${selectedGateway.display_name}" no soporta la moneda ${subscription.currency}.`,
      );
      return;
    }

    if (selectedGateway.provider === 'MANUAL') {
      const ok = await confirm({
        title: `Registrar cobro manual de "${tenant.name}"`,
        message: `Se emitirá la factura por ${formatMinorMoney(subscription.amount, subscription.currency, subscription.minor_unit_decimals)} y se activará/extenderá automáticamente la suscripción SaaS.`,
        variant: 'primary',
        confirmLabel: 'Confirmar cobro manual',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;
    }

    setGeneratingCheckout(true);
    setCopiedCheckoutUrl(false);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `plat-sub-${crypto.randomUUID()}`
          : `plat-sub-${Date.now()}`;

      const payload: Record<string, unknown> = {
        provider: selectedGateway.provider as GatewayProvider,
        ...(selectedGateway.environment ? { environment: selectedGateway.environment } : {}),
        ...(payerEmail.trim() ? { payer_email: payerEmail.trim() } : {}),
        ...(selectedGateway.provider === 'MANUAL' ? { payment_method_type: manualMethod } : {}),
        ...(checkoutNotes.trim() ? { notes: checkoutNotes.trim() } : {}),
      };

      const result = await bffClient.checkoutPlatformTenantSubscription(
        tenant.id,
        subscription.id,
        payload,
        idempotencyKey,
      );

      setCheckoutResult(result);
      setSubscription(result.subscription);
      hydrateSubForm(result.subscription);
      setCheckoutNotes('');
      const refreshedInvoices = await bffClient
        .listPlatformTenantSubscriptionInvoices(tenant.id)
        .catch(() => invoices);
      setInvoices(refreshedInvoices);

      if (result.transaction.status === 'APPROVED') {
        toast.success('Cobro confirmado y vigencia de suscripción SaaS actualizada.');
        const refreshedHooks = await bffClient
          .listPlatformTenantBillingWebhooks(tenant.id)
          .catch(() => webhooks);
        setWebhooks(refreshedHooks);
      } else {
        toast.success('Enlace de cobro generado correctamente.');
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo generar el cobro.');
      }
    } finally {
      setGeneratingCheckout(false);
    }
  };

  const handleCopyCheckoutUrl = async (url: string, isRecurring = false) => {
    try {
      await navigator.clipboard.writeText(url);
      if (isRecurring) {
        setCopiedRecurringUrl(true);
      } else {
        setCopiedCheckoutUrl(true);
      }
      toast.success('Enlace copiado al portapapeles.');
    } catch {
      toast.error('No se pudo copiar automáticamente el enlace.');
    }
  };

  const handleSetupRecurring = async () => {
    if (
      !subscription ||
      !selectedGateway ||
      !selectedGateway.supports_auto_recurring ||
      !selectedGatewaySupportsCurrency ||
      settingUpRecurring
    ) {
      return;
    }

    setSettingUpRecurring(true);
    setCopiedRecurringUrl(false);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `plat-rec-${crypto.randomUUID()}`
          : `plat-rec-${Date.now()}`;

      const result = await bffClient.setupPlatformTenantRecurring(
        tenant.id,
        subscription.id,
        {
          provider: selectedGateway.provider as GatewayProvider,
          ...(selectedGateway.environment ? { environment: selectedGateway.environment } : {}),
          ...(payerEmail.trim() ? { payer_email: payerEmail.trim() } : {}),
        },
        idempotencyKey,
      );

      setRecurringResult(result);
      setSubscription(result.subscription);
      hydrateSubForm(result.subscription);
      toast.success('Enlace de autorización de débito automático generado.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo iniciar la suscripción recurrente.',
        );
      }
    } finally {
      setSettingUpRecurring(false);
    }
  };

  const handleCancelRecurring = async () => {
    if (!subscription || cancelingRecurring) return;
    const ok = await confirm({
      title: `Cancelar débito automático de "${tenant.name}"`,
      message:
        'Se cancelará la suscripción recurrente en la pasarela y el negocio volverá a cobro por factura sin perder los días ya pagados del periodo vigente.',
      variant: 'danger',
      confirmLabel: 'Cancelar débito automático',
      cancelLabel: 'Mantener activo',
    });
    if (!ok) return;

    setCancelingRecurring(true);
    try {
      const updated = await bffClient.cancelPlatformTenantRecurring(tenant.id, subscription.id);
      setSubscription(updated);
      hydrateSubForm(updated);
      setRecurringResult(null);
      toast.success('Débito automático cancelado. La vigencia pagada permanece intacta.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo cancelar el débito automático.',
        );
      }
    } finally {
      setCancelingRecurring(false);
    }
  };

  const toggleHookEvent = (eventId: string) => {
    setHookEvents((prev) =>
      prev.includes(eventId) ? prev.filter((e) => e !== eventId) : [...prev, eventId],
    );
  };

  const handleCreateHook = async (e: FormEvent) => {
    e.preventDefault();
    if (!hookName.trim() || !hookUrl.trim() || hookEvents.length === 0 || savingHook) {
      toast.error('Completa nombre, URL HTTPS y al menos un evento.');
      return;
    }
    setSavingHook(true);
    try {
      const created = await bffClient.createPlatformTenantBillingWebhook(tenant.id, {
        name: hookName.trim(),
        target_url: hookUrl.trim(),
        signing_secret: hookSecret.trim() || undefined,
        events: hookEvents,
        is_active: true,
      });
      setWebhooks((prev) => [created, ...prev]);
      setHookName('');
      setHookUrl('');
      setHookSecret('');
      setShowNewHook(false);
      toast.success('Webhook de suspensión creado.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear el webhook.');
      }
    } finally {
      setSavingHook(false);
    }
  };

  const handleTestHook = async (hook: PlatformBillingWebhook) => {
    setBusyHookId(hook.id);
    try {
      const res = await bffClient.testPlatformTenantBillingWebhook(tenant.id, hook.id);
      if (res.ok) {
        toast.success(`HTTP ${res.status_code}`, {
          title: 'Webhook de suspensión respondió correctamente',
        });
      } else {
        toast.error(res.error || `HTTP ${res.status_code || 'sin respuesta'}`, {
          title: 'Error al probar webhook de suspensión',
        });
      }
      const refreshed = await bffClient.listPlatformTenantBillingWebhooks(tenant.id);
      setWebhooks(refreshed);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo probar el webhook.');
      }
    } finally {
      setBusyHookId(null);
    }
  };

  const handleDeleteHook = async (hook: PlatformBillingWebhook) => {
    const ok = await confirm({
      title: `Eliminar webhook "${hook.name}"`,
      message: 'Dejará de enviarse señal de suspensión/reactivación a esta URL. ¿Continuar?',
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    setBusyHookId(hook.id);
    try {
      await bffClient.deletePlatformTenantBillingWebhook(tenant.id, hook.id);
      setWebhooks((prev) => prev.filter((w) => w.id !== hook.id));
      toast.success('Webhook de suspensión eliminado.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el webhook.');
      }
    } finally {
      setBusyHookId(null);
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
      {/* SECTION 1: Platform SaaS Subscription */}
      <form className="stack-md" onSubmit={handleSaveSubscription}>
        <div className="row-between row-wrap gap-sm">
          <div className="row-xs">
            <CreditCard size={16} />
            <h4 className="platform-section-title">Suscripción SaaS a la Plataforma</h4>
          </div>
          {subscription ? (
            <div className="row-xs row-wrap">
              <StatusBadge
                label={
                  subscription.billing_mode === 'AUTO_RECURRING'
                    ? 'Débito automático'
                    : 'Por factura'
                }
                tone={subscription.billing_mode === 'AUTO_RECURRING' ? 'blue' : 'gray'}
              />
              <StatusBadge
                label={STATUS_META[subscription.status].label}
                tone={STATUS_META[subscription.status].tone}
              />
            </div>
          ) : (
            <StatusBadge label="Sin suscripción asignada" tone="gray" />
          )}
        </div>

        <div className="form-grid-2">
          <Input
            label="Código de plan"
            required
            value={planCode}
            onChange={(e) => {
              setPlanCode(e.target.value.toUpperCase());
              onDirtyChange(true);
            }}
            placeholder="IKEDA-PRO"
          />
          <Input
            label="Nombre del plan"
            required
            value={planName}
            onChange={(e) => {
              setPlanName(e.target.value);
              onDirtyChange(true);
            }}
            placeholder="Plan Profesional"
          />
        </div>

        <div className="form-grid-3">
          <Select
            label="Estado SaaS"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as PlatformSubscriptionStatus);
              onDirtyChange(true);
            }}
          >
            <option value="TRIALING">Prueba (TRIALING)</option>
            <option value="ACTIVE">Activa (ACTIVE)</option>
            <option value="PAST_DUE">En mora (PAST_DUE)</option>
            <option value="SUSPENDED">Suspendida (SUSPENDED)</option>
            <option value="CANCELED">Cancelada (CANCELED)</option>
          </Select>
          <Select
            label="Moneda"
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              onDirtyChange(true);
            }}
          >
            <option value="CLP">CLP</option>
            <option value="USD">USD</option>
            <option value="ARS">ARS</option>
          </Select>
          <Input
            label={`Monto (${currency})`}
            type="number"
            min={0}
            step={currency === 'CLP' ? 1 : 0.01}
            required
            value={amountMajor}
            onChange={(e) => {
              setAmountMajor(e.target.value);
              onDirtyChange(true);
            }}
          />
        </div>

        <div className="form-grid-3">
          {!subscription && (
            <Select
              label="Ciclo de cobro"
              value={billingInterval}
              onChange={(e) => {
                setBillingInterval(e.target.value as BillingInterval);
                onDirtyChange(true);
              }}
            >
              <option value="MONTH">Mensual</option>
              <option value="YEAR">Anual</option>
              <option value="WEEK">Semanal</option>
              <option value="DAY">Diario</option>
            </Select>
          )}
          <Input
            label="Vencimiento del periodo"
            type="date"
            value={periodEndDate}
            onChange={(e) => {
              setPeriodEndDate(e.target.value);
              onDirtyChange(true);
            }}
          />
          <Input
            label="Fin periodo de gracia (opcional)"
            type="date"
            value={graceEndDate}
            onChange={(e) => {
              setGraceEndDate(e.target.value);
              onDirtyChange(true);
            }}
          />
        </div>

        <div className="row-end">
          <Button type="submit" variant="primary" isLoading={savingSub}>
            {subscription ? 'Actualizar suscripción' : 'Crear suscripción SaaS'}
          </Button>
        </div>
      </form>

      {/* SECTION 1B: Dynamic SaaS Subscription Checkout */}
      {subscription && subscription.status !== 'CANCELED' && (
        <form className="card stack-md" onSubmit={handleGenerateCheckout}>
          <div className="row-between row-wrap gap-sm">
            <div className="row-xs">
              <Receipt size={16} />
              <h4 className="platform-section-title">Generar cobro de suscripción SaaS</h4>
            </div>
            <StatusBadge
              label={formatMinorMoney(
                subscription.amount,
                subscription.currency,
                subscription.minor_unit_decimals,
              )}
              tone="blue"
            />
          </div>

          <div className="form-grid-2">
            <Select
              label="Medio / Pasarela de cobro"
              value={selectedGatewayKey}
              onChange={(e) => setSelectedGatewayKey(e.target.value)}
              disabled={gateways.length === 0 || generatingCheckout}
            >
              {gateways.length === 0 ? (
                <option value="">Sin pasarelas disponibles</option>
              ) : (
                gateways.map((gw) => {
                  const key = `${gw.provider}:${gw.environment ?? 'ANY'}`;
                  const envSuffix = gw.environment ? ` (${gw.environment})` : '';
                  return (
                    <option key={key} value={key}>
                      {gw.display_name}
                      {envSuffix}
                    </option>
                  );
                })
              )}
            </Select>

            {selectedGateway?.provider === 'MANUAL' ? (
              <Select
                label="Método de pago manual"
                value={manualMethod}
                onChange={(e) => setManualMethod(e.target.value)}
                disabled={generatingCheckout}
              >
                {MANUAL_PAYMENT_METHODS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                label="Correo del pagador (opcional)"
                type="email"
                value={payerEmail}
                onChange={(e) => setPayerEmail(e.target.value)}
                placeholder="finanzas@negocio.cl"
                disabled={generatingCheckout}
              />
            )}
          </div>

          <Input
            label="Nota de factura (opcional)"
            value={checkoutNotes}
            onChange={(e) => setCheckoutNotes(e.target.value)}
            placeholder="Ej: Renovación mensual plan SaaS"
            disabled={generatingCheckout}
          />

          {!selectedGatewaySupportsCurrency && selectedGateway && (
            <div className="alert-banner alert-banner-warning" role="alert">
              <div className="alert-banner-body text-xs">
                La pasarela <strong>{selectedGateway.display_name}</strong> solo soporta{' '}
                {selectedGateway.supported_currencies.join(', ')} y esta suscripción está en{' '}
                <strong>{subscription.currency}</strong>. Selecciona otra pasarela o cobro manual.
              </div>
            </div>
          )}

          {subscription.billing_mode === 'AUTO_RECURRING' && (
            <div className="alert-banner alert-banner-info" role="note">
              <Repeat size={16} />
              <div className="alert-banner-body text-xs">
                <div className="row-between row-wrap gap-sm">
                  <span>
                    <strong>Débito automático activo</strong> vía{' '}
                    <strong>{subscription.gateway_provider}</strong>. Cada cobro recurrente
                    generará factura pagada y extenderá el periodo automáticamente.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    icon={<XCircle size={13} />}
                    isLoading={cancelingRecurring}
                    onClick={() => void handleCancelRecurring()}
                  >
                    Cancelar débito automático
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="row-end row-wrap gap-sm">
            {subscription.billing_mode !== 'AUTO_RECURRING' &&
              selectedGateway?.supports_auto_recurring &&
              selectedGatewaySupportsCurrency && (
                <Button
                  type="button"
                  variant="secondary"
                  icon={<Repeat size={14} />}
                  isLoading={settingUpRecurring}
                  disabled={generatingCheckout || settingUpRecurring}
                  onClick={() => void handleSetupRecurring()}
                >
                  Activar débito automático
                </Button>
              )}
            <Button
              type="submit"
              variant="primary"
              isLoading={generatingCheckout}
              disabled={
                !selectedGateway ||
                !selectedGatewaySupportsCurrency ||
                generatingCheckout ||
                settingUpRecurring
              }
            >
              {selectedGateway?.requires_checkout_url
                ? 'Generar enlace de pago'
                : 'Registrar cobro manual'}
            </Button>
          </div>

          {recurringResult?.checkout_url && (
            <div className="platform-credential-row">
              <div className="min-w-0">
                <div className="text-xs text-muted">
                  Enlace de autorización de débito automático
                </div>
                <code className="platform-code-value">{recurringResult.checkout_url}</code>
              </div>
              <div className="row-xs">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={copiedRecurringUrl ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => void handleCopyCheckoutUrl(recurringResult.checkout_url ?? '', true)}
                >
                  {copiedRecurringUrl ? 'Copiado' : 'Copiar'}
                </Button>
                <a
                  href={recurringResult.checkout_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                >
                  <ExternalLink size={14} />
                  <span>Abrir</span>
                </a>
              </div>
            </div>
          )}

          {checkoutResult && (
            <div className="stack-sm">
              <div className="row-between row-wrap gap-sm">
                <div className="row-xs row-wrap">
                  <strong className="text-sm">{checkoutResult.invoice.invoice_number}</strong>
                  <StatusBadge
                    label={
                      checkoutResult.invoice.status === 'PAID' ? 'Factura pagada' : 'Factura abierta'
                    }
                    tone={checkoutResult.invoice.status === 'PAID' ? 'emerald' : 'blue'}
                  />
                  <StatusBadge
                    label={`${checkoutResult.transaction.gateway_provider} · ${checkoutResult.transaction.status}`}
                    tone={
                      checkoutResult.transaction.status === 'APPROVED'
                        ? 'emerald'
                        : checkoutResult.transaction.status === 'PENDING'
                          ? 'amber'
                          : 'gray'
                    }
                  />
                </div>
                <span className="text-xs text-muted">
                  Vigencia hasta: {formatDateTime(checkoutResult.subscription.current_period_end)}
                </span>
              </div>

              {checkoutResult.transaction.checkout_url && (
                <div className="platform-credential-row">
                  <div className="min-w-0">
                    <div className="text-xs text-muted">Enlace de pago</div>
                    <code className="platform-code-value">
                      {checkoutResult.transaction.checkout_url}
                    </code>
                  </div>
                  <div className="row-xs">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={copiedCheckoutUrl ? <Check size={14} /> : <Copy size={14} />}
                      onClick={() =>
                        void handleCopyCheckoutUrl(checkoutResult.transaction.checkout_url ?? '')
                      }
                    >
                      {copiedCheckoutUrl ? 'Copiado' : 'Copiar'}
                    </Button>
                    <a
                      href={checkoutResult.transaction.checkout_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-sm"
                    >
                      <ExternalLink size={14} />
                      <span>Abrir</span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {/* SECTION 1C: Tenant SaaS Invoice History */}
      {subscription && (
        <div className="stack-sm">
          <div className="row-xs">
            <Receipt size={16} />
            <h4 className="platform-section-title">Historial de cobros del negocio</h4>
          </div>
          {invoices.length === 0 ? (
            <div className="platform-empty-box text-sm text-muted">
              <span>Aún no se han emitido facturas SaaS para este negocio.</span>
            </div>
          ) : (
            <div className="stack-xs">
              {invoices.map((inv) => (
                <div key={inv.id} className="platform-list-row">
                  <div className="stack-xs min-w-0">
                    <div className="row-xs row-wrap">
                      <strong className="text-sm">{inv.invoice_number}</strong>
                      <StatusBadge
                        label={
                          inv.status === 'PAID'
                            ? 'Pagada'
                            : inv.status === 'OPEN'
                              ? 'Abierta'
                              : inv.status === 'VOID'
                                ? 'Anulada'
                                : inv.status === 'DRAFT'
                                  ? 'Borrador'
                                  : inv.status === 'REFUNDED'
                                    ? 'Reembolsada'
                                    : inv.status === 'PARTIALLY_REFUNDED'
                                      ? 'Reembolso parcial'
                                      : inv.status
                        }
                        tone={
                          inv.status === 'PAID'
                            ? 'emerald'
                            : inv.status === 'OPEN'
                              ? 'blue'
                              : 'gray'
                        }
                      />
                    </div>
                    <span className="text-xs text-muted">
                      Emitida: {formatDateTime(inv.created_at)}
                      {inv.paid_at ? ` · Pagada: ${formatDateTime(inv.paid_at)}` : ''}
                    </span>
                  </div>
                  <strong className="text-sm">
                    {formatMinorMoney(inv.total_amount, inv.currency, inv.minor_unit_decimals)}
                  </strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: Exclusive platform:admin Suspension / Website Status Webhooks */}
      <div className="stack-md">
        <div className="row-between row-wrap gap-sm">
          <div className="row-xs">
            <ShieldAlert size={16} />
            <h4 className="platform-section-title">
              Webhook de Suspensión / Estado de Web (Solo Plataforma)
            </h4>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => setShowNewHook((v) => !v)}
          >
            {showNewHook ? 'Cancelar' : 'Agregar webhook'}
          </Button>
        </div>

        <div className="alert-banner alert-banner-info" role="note">
          <div className="alert-banner-body text-xs">
            Canal exclusivo de <strong>platform:admin</strong> (separado de los Deploy Hooks de
            contenido). Al pasar la suscripción a mora, suspensión o reactivación, se envía un POST
            firmado con <code>X-Ikeda-Signature</code> (HMAC-SHA256) y{' '}
            <code>site_action: &quot;suspend&quot; | &quot;warn&quot; | &quot;activate&quot;</code>{' '}
            para pausar o reactivar la web sin eliminar datos.
          </div>
        </div>

        {showNewHook && (
          <form className="card stack-md" onSubmit={handleCreateHook}>
            <Input
              label="Nombre descriptivo"
              required
              value={hookName}
              onChange={(e) => setHookName(e.target.value)}
              placeholder="Ej: Cloudflare Worker Suspensión Web"
            />
            <Input
              label="URL de destino (https:// público)"
              required
              value={hookUrl}
              onChange={(e) => setHookUrl(e.target.value)}
              placeholder="https://site-controller.ejemplo.cl/webhooks/ikeda-billing"
            />
            <Input
              label="Secreto HMAC-SHA256 (opcional, recomendado)"
              type="password"
              value={hookSecret}
              onChange={(e) => setHookSecret(e.target.value)}
              placeholder="whsec_..."
              hint="Nunca se vuelve a mostrar tras guardarse."
            />
            <div className="field">
              <span className="field-label">Eventos que disparan este webhook</span>
              <div className="stack-xs">
                {PLATFORM_WEBHOOK_EVENT_OPTIONS.map((ev) => (
                  <Checkbox
                    key={ev.id}
                    checked={hookEvents.includes(ev.id)}
                    onChange={() => toggleHookEvent(ev.id)}
                  >
                    <span className="text-xs">{ev.label}</span>
                  </Checkbox>
                ))}
              </div>
            </div>
            <div className="row-end gap-sm">
              <Button type="button" variant="ghost" onClick={() => setShowNewHook(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                variant="primary"
                isLoading={savingHook}
                disabled={hookEvents.length === 0 || savingHook}
              >
                Guardar webhook
              </Button>
            </div>
          </form>
        )}

        {webhooks.length === 0 ? (
          <div className="platform-empty-box text-sm text-muted">
            <div className="row-xs">
              <Webhook size={15} />
              <span>Este negocio aún no tiene webhooks de suspensión/estado configurados.</span>
            </div>
          </div>
        ) : (
          <div className="stack-xs">
            {webhooks.map((hook) => (
              <div key={hook.id} className="platform-list-row">
                <div className="stack-xs min-w-0">
                  <div className="row-xs row-wrap">
                    <strong className="text-sm">{hook.name}</strong>
                    <StatusBadge
                      label={hook.is_active ? 'Activo' : 'Inactivo'}
                      tone={hook.is_active ? 'emerald' : 'gray'}
                    />
                    {hook.has_signing_secret && <StatusBadge label="HMAC firmado" tone="blue" />}
                    {hook.last_status_code !== null && (
                      <StatusBadge
                        label={`HTTP ${hook.last_status_code}`}
                        tone={
                          hook.last_status_code >= 200 && hook.last_status_code < 300
                            ? 'emerald'
                            : 'red'
                        }
                      />
                    )}
                  </div>
                  <code className="text-xs text-muted truncate">{hook.target_url}</code>
                  <div className="chip-list">
                    {hook.events.map((ev) => (
                      <StatusBadge key={ev} label={ev} tone="gray" />
                    ))}
                  </div>
                  {hook.last_triggered_at && (
                    <span className="text-xs text-muted">
                      Último envío: {formatDateTime(hook.last_triggered_at)}
                    </span>
                  )}
                </div>

                <div className="row-xs row-wrap">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    icon={<Play size={13} />}
                    isLoading={busyHookId === hook.id}
                    disabled={busyHookId !== null}
                    onClick={() => void handleTestHook(hook)}
                  >
                    Probar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={13} />}
                    disabled={busyHookId !== null}
                    onClick={() => void handleDeleteHook(hook)}
                    aria-label={`Eliminar ${hook.name}`}
                    title="Eliminar webhook"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
