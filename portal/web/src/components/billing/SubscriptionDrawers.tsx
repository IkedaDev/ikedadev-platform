import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { BillingInterval, Client, GatewayProvider, SubscriptionPlan } from '../../types/api';
import { Button, Checkbox, Input, Select, Textarea, useToast } from '../../ui';
import {
  CURRENCY_OPTIONS,
  currencyDecimals,
  formatMinorMoney,
  generateIdempotencyKey,
} from './billingHelpers';

export function PlanForm({
  initialPlan,
  onClose,
  onSaved,
}: {
  initialPlan: SubscriptionPlan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [code, setCode] = useState(initialPlan?.code ?? '');
  const [name, setName] = useState(initialPlan?.name ?? '');
  const [description, setDescription] = useState(initialPlan?.description ?? '');
  const [currency, setCurrency] = useState(initialPlan?.currency ?? 'CLP');
  const [amountMajor, setAmountMajor] = useState(() => {
    if (!initialPlan) return '';
    return String(initialPlan.amount / 10 ** Math.max(0, initialPlan.minor_unit_decimals));
  });
  const [interval, setInterval] = useState<BillingInterval>(initialPlan?.billing_interval ?? 'MONTH');
  const [trialDays, setTrialDays] = useState(String(initialPlan?.trial_days ?? 0));
  const [graceDays, setGraceDays] = useState(String(initialPlan?.grace_period_days ?? 3));
  const [isActive, setIsActive] = useState(initialPlan?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || (!initialPlan && !code.trim()) || saving) return;
    const decimals = currencyDecimals(currency);
    const parsed = Number(amountMajor);
    if (!Number.isFinite(parsed) || parsed < 0) {
      toast.error('Ingresa un precio válido.');
      return;
    }
    const amountMinor = Math.round(parsed * 10 ** decimals);

    setSaving(true);
    try {
      if (initialPlan) {
        await bffClient.updateBillingPlan(initialPlan.id, {
          name: name.trim(),
          description: description.trim() || undefined,
          currency,
          amount: amountMinor,
          trial_days: Math.max(0, Math.round(Number(trialDays) || 0)),
          grace_period_days: Math.max(0, Math.round(Number(graceDays) || 0)),
          is_active: isActive,
        });
      } else {
        await bffClient.createBillingPlan({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          description: description.trim() || undefined,
          billing_interval: interval,
          interval_count: 1,
          currency,
          amount: amountMinor,
          trial_days: Math.max(0, Math.round(Number(trialDays) || 0)),
          grace_period_days: Math.max(0, Math.round(Number(graceDays) || 0)),
          is_active: isActive,
        });
      }
      onSaved();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar el plan.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      {!initialPlan && (
        <Input
          label="Código único"
          required
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="GYM-PRO-MENSUAL"
        />
      )}
      <Input
        label="Nombre del plan"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Membresía Full Mensual"
      />
      <div className="form-grid-2">
        <Select label="Moneda" value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {CURRENCY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
        <Input
          label={`Monto (${currency})`}
          type="number"
          min={0}
          step={currencyDecimals(currency) === 0 ? 1 : 0.01}
          required
          value={amountMajor}
          onChange={(e) => setAmountMajor(e.target.value)}
        />
      </div>
      {!initialPlan && (
        <Select
          label="Frecuencia de cobro"
          value={interval}
          onChange={(e) => setInterval(e.target.value as BillingInterval)}
        >
          <option value="DAY">Diario</option>
          <option value="WEEK">Semanal</option>
          <option value="MONTH">Mensual</option>
          <option value="YEAR">Anual</option>
        </Select>
      )}
      <div className="form-grid-2">
        <Input
          label="Días de prueba"
          type="number"
          min={0}
          max={365}
          value={trialDays}
          onChange={(e) => setTrialDays(e.target.value)}
        />
        <Input
          label="Días de gracia ante mora"
          type="number"
          min={0}
          max={90}
          value={graceDays}
          onChange={(e) => setGraceDays(e.target.value)}
        />
      </div>
      <Textarea
        label="Descripción (opcional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)}>
        Plan activo y disponible para nuevas suscripciones
      </Checkbox>
      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          {initialPlan ? 'Guardar cambios' : 'Crear plan'}
        </Button>
      </div>
    </form>
  );
}

export function CreateSubscriptionForm({
  plans,
  clients,
  onClose,
  onCreated,
}: {
  plans: SubscriptionPlan[];
  clients: Client[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [provider, setProvider] = useState<GatewayProvider>('MANUAL');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!planId || !clientId || saving) {
      toast.error('Selecciona un plan activo y un cliente.');
      return;
    }
    setSaving(true);
    try {
      await bffClient.createBillingSubscription(
        {
          plan_id: planId,
          client_id: clientId,
          gateway_provider: provider,
        },
        generateIdempotencyKey('sub'),
      );
      onCreated();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear la suscripción.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Select label="Plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
        {plans.length === 0 && <option value="">Sin planes activos</option>}
        {plans.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({formatMinorMoney(p.amount, p.currency, p.minor_unit_decimals)})
          </option>
        ))}
      </Select>

      <Select label="Cliente" value={clientId} onChange={(e) => setClientId(e.target.value)}>
        {clients.length === 0 && <option value="">Sin clientes disponibles</option>}
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.full_name} {c.email ? `(${c.email})` : ''}
          </option>
        ))}
      </Select>

      <Select
        label="Pasarela"
        value={provider}
        onChange={(e) => setProvider(e.target.value as GatewayProvider)}
      >
        <option value="MANUAL">Cobro manual</option>
        <option value="MERCADOPAGO">Mercado Pago</option>
      </Select>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={!planId || !clientId || saving}
        >
          Crear suscripción
        </Button>
      </div>
    </form>
  );
}
