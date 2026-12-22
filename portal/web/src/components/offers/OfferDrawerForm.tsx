import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CreateOfferPayload,
  DiscountType,
  Offer,
  OfferSchedule,
  OfferTargetInput,
  OfferType,
  UpdateOfferPayload,
} from '../../types/api';
import { Button, Checkbox, Input, Select, Textarea, useToast } from '../../ui';
import {
  bpsToHumanPercent,
  datetimeLocalToIso,
  humanPercentToBps,
  isoToDatetimeLocal,
  validateScheduleWindows,
} from './offerFormatters';
import { OfferScheduleEditor } from './OfferScheduleEditor';
import { OfferTargetsSelector } from './OfferTargetsSelector';

export interface OfferDrawerFormProps {
  initial?: Offer | null;
  defaultCurrency: string;
  defaultTimezone: string;
  catalogAvailable: boolean;
  hasBookingsOrEvents: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: (offer: Offer) => void;
  onCancel: () => void;
}

export function OfferDrawerForm({
  initial,
  defaultCurrency,
  defaultTimezone,
  catalogAvailable,
  hasBookingsOrEvents,
  onDirtyChange,
  onSaved,
  onCancel,
}: OfferDrawerFormProps) {
  const { toast } = useToast();
  const isEditing = Boolean(initial);

  const [offerType, setOfferType] = useState<OfferType>(initial?.offer_type ?? 'PROMOTION');
  const [code, setCode] = useState(initial?.code ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [discountType, setDiscountType] = useState<DiscountType>(
    initial?.discount_type ?? 'PERCENTAGE_BPS',
  );
  const [percentInput, setPercentInput] = useState(() =>
    initial?.discount_type === 'PERCENTAGE_BPS' ? bpsToHumanPercent(initial.discount_value) : '15',
  );
  const [fixedAmountInput, setFixedAmountInput] = useState(() =>
    initial?.discount_type === 'FIXED_AMOUNT' ? String(initial.discount_value) : '5000',
  );
  const [maxDiscountInput, setMaxDiscountInput] = useState(() =>
    initial?.max_discount_amount ? String(initial.max_discount_amount) : '',
  );
  const [currency, setCurrency] = useState(initial?.currency ?? defaultCurrency ?? 'CLP');
  const [startsAt, setStartsAt] = useState(() =>
    isoToDatetimeLocal(initial?.starts_at ?? new Date().toISOString()),
  );
  const [endsAt, setEndsAt] = useState(() => isoToDatetimeLocal(initial?.ends_at));
  const [minSubtotalInput, setMinSubtotalInput] = useState(() =>
    String(initial?.min_subtotal_amount ?? 0),
  );
  const [maxRedemptionsInput, setMaxRedemptionsInput] = useState(() =>
    initial?.max_redemptions ? String(initial.max_redemptions) : '',
  );
  const [maxPerClientInput, setMaxPerClientInput] = useState(() =>
    initial?.max_redemptions_per_client ? String(initial.max_redemptions_per_client) : '',
  );
  const [priorityInput, setPriorityInput] = useState(() => String(initial?.priority ?? 0));
  const [isStackable, setIsStackable] = useState(initial?.is_stackable ?? false);
  const [isPublic, setIsPublic] = useState(
    initial ? initial.is_public : offerType === 'PROMOTION',
  );
  const [isActive, setIsActive] = useState(initial?.is_active ?? true);

  const [targets, setTargets] = useState<OfferTargetInput[]>(() =>
    initial && initial.targets.length > 0
      ? initial.targets.map((t) => ({ scope_type: t.scope_type, target_id: t.target_id }))
      : [{ scope_type: 'ALL', target_id: null }],
  );
  const [targetsModified, setTargetsModified] = useState(false);

  const [schedule, setSchedule] = useState<OfferSchedule | undefined>(
    initial?.conditions?.schedule,
  );
  const [saving, setSaving] = useState(false);

  const markDirty = () => onDirtyChange?.(true);

  const handleOfferTypeChange = (next: OfferType) => {
    setOfferType(next);
    if (next === 'COUPON') {
      setIsPublic(false);
    }
    markDirty();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error('Ingresa un nombre para la oferta.');
      return;
    }

    let discountValue: number;
    let maxDiscountAmount: number | null = null;
    if (discountType === 'PERCENTAGE_BPS') {
      const bps = humanPercentToBps(percentInput);
      if (bps === null) {
        toast.error('Ingresa un porcentaje válido mayor a 0 y hasta 100%.');
        return;
      }
      discountValue = bps;
      if (maxDiscountInput.trim()) {
        const parsedCap = Number(maxDiscountInput.trim());
        if (!Number.isInteger(parsedCap) || parsedCap <= 0) {
          toast.error('El tope máximo de descuento debe ser un entero positivo.');
          return;
        }
        maxDiscountAmount = parsedCap;
      }
    } else {
      const parsedFixed = Number(fixedAmountInput.trim());
      if (!Number.isInteger(parsedFixed) || parsedFixed <= 0) {
        toast.error('El monto fijo de descuento debe ser un entero positivo.');
        return;
      }
      discountValue = parsedFixed;
    }

    const startsIso = datetimeLocalToIso(startsAt);
    if (!startsIso) {
      toast.error('Selecciona una fecha y hora de inicio válida.');
      return;
    }
    const endsIso = endsAt.trim() ? datetimeLocalToIso(endsAt) : null;
    if (endsAt.trim() && !endsIso) {
      toast.error('La fecha de término no es válida.');
      return;
    }
    if (endsIso && new Date(endsIso).getTime() <= new Date(startsIso).getTime()) {
      toast.error('La fecha de término debe ser posterior a la de inicio.');
      return;
    }

    const minSubtotal = Number(minSubtotalInput.trim() || '0');
    if (!Number.isInteger(minSubtotal) || minSubtotal < 0) {
      toast.error('El monto mínimo debe ser un entero mayor o igual a 0.');
      return;
    }

    const maxRedemptions = maxRedemptionsInput.trim()
      ? Number(maxRedemptionsInput.trim())
      : null;
    if (maxRedemptions !== null && (!Number.isInteger(maxRedemptions) || maxRedemptions <= 0)) {
      toast.error('El límite total de canjes debe ser un entero positivo.');
      return;
    }

    const maxPerClient = maxPerClientInput.trim() ? Number(maxPerClientInput.trim()) : null;
    if (maxPerClient !== null && (!Number.isInteger(maxPerClient) || maxPerClient <= 0)) {
      toast.error('El límite por cliente debe ser un entero positivo.');
      return;
    }

    const priority = Number(priorityInput.trim() || '0');
    if (!Number.isInteger(priority)) {
      toast.error('La prioridad debe ser un número entero.');
      return;
    }

    if (targets.length === 0) {
      toast.error('Define al menos un alcance (Todo el catálogo o un objetivo específico).');
      return;
    }

    if (schedule) {
      const schedErr = validateScheduleWindows(schedule.windows);
      if (schedErr) {
        toast.error(schedErr);
        return;
      }
    }

    const normalizedCode = offerType === 'COUPON' ? code.trim().toUpperCase() : null;
    if (offerType === 'COUPON' && (!normalizedCode || !/^[A-Z0-9_-]{2,64}$/.test(normalizedCode))) {
      toast.error('El código de cupón debe tener 2 a 64 caracteres (letras, números, - o _).');
      return;
    }

    const conditions = schedule ? { schedule } : {};

    setSaving(true);
    try {
      let saved: Offer;
      if (isEditing && initial) {
        const patch: UpdateOfferPayload = {
          name: trimmedName,
          description: description.trim() || null,
          discount_type: discountType,
          discount_value: discountValue,
          max_discount_amount: discountType === 'PERCENTAGE_BPS' ? maxDiscountAmount : null,
          currency: currency.trim().toUpperCase(),
          starts_at: startsIso,
          ends_at: endsIso,
          min_subtotal_amount: minSubtotal,
          max_redemptions: maxRedemptions,
          max_redemptions_per_client: maxPerClient,
          conditions_version: 1,
          conditions,
          priority,
          is_stackable: isStackable,
          is_public: offerType === 'COUPON' ? false : isPublic,
          is_active: isActive,
          // Only send targets if modified (or catalog is available) to preserve legacy targets on downgrade
          ...(targetsModified ? { targets } : {}),
        };
        saved = await bffClient.updateOffer(initial.id, patch);
        toast.success('Oferta actualizada correctamente.');
      } else {
        const payload: CreateOfferPayload = {
          offer_type: offerType,
          code: normalizedCode,
          name: trimmedName,
          description: description.trim() || null,
          discount_type: discountType,
          discount_value: discountValue,
          max_discount_amount: discountType === 'PERCENTAGE_BPS' ? maxDiscountAmount : null,
          currency: currency.trim().toUpperCase(),
          starts_at: startsIso,
          ends_at: endsIso,
          min_subtotal_amount: minSubtotal,
          max_redemptions: maxRedemptions,
          max_redemptions_per_client: maxPerClient,
          conditions_version: 1,
          conditions,
          priority,
          is_stackable: isStackable,
          is_public: offerType === 'COUPON' ? false : isPublic,
          is_active: isActive,
          targets,
        };
        saved = await bffClient.createOffer(payload);
        toast.success('Oferta creada correctamente.');
      }
      onDirtyChange?.(false);
      onSaved(saved);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo guardar la oferta.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <div className="form-grid-2">
        <Select
          label="Tipo de oferta"
          value={offerType}
          disabled={isEditing || saving}
          onChange={(e) => handleOfferTypeChange(e.target.value as OfferType)}
        >
          <option value="PROMOTION">Promoción automática</option>
          <option value="COUPON">Cupón con código</option>
        </Select>

        {offerType === 'COUPON' ? (
          <Input
            label="Código del cupón"
            value={code}
            disabled={isEditing || saving}
            placeholder="Ej: BIENVENIDA15"
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              markDirty();
            }}
            required
          />
        ) : (
          <Input
            label="Prioridad (mayor gana)"
            type="number"
            value={priorityInput}
            disabled={saving}
            onChange={(e) => {
              setPriorityInput(e.target.value);
              markDirty();
            }}
          />
        )}
      </div>

      <Input
        label="Nombre visible"
        value={name}
        disabled={saving}
        placeholder="Ej: Happy Hour Masajes 15%"
        onChange={(e) => {
          setName(e.target.value);
          markDirty();
        }}
        required
      />

      <Textarea
        label="Descripción (opcional)"
        value={description}
        disabled={saving}
        rows={2}
        placeholder="Detalles o condiciones visibles para el equipo o el sitio público"
        onChange={(e) => {
          setDescription(e.target.value);
          markDirty();
        }}
      />

      <div className="form-grid-2">
        <Select
          label="Tipo de descuento"
          value={discountType}
          disabled={saving}
          onChange={(e) => {
            setDiscountType(e.target.value as DiscountType);
            markDirty();
          }}
        >
          <option value="PERCENTAGE_BPS">Porcentaje (%)</option>
          <option value="FIXED_AMOUNT">Monto fijo</option>
        </Select>

        {discountType === 'PERCENTAGE_BPS' ? (
          <Input
            label="Porcentaje de descuento (%)"
            type="number"
            step="0.01"
            min="0.01"
            max="100"
            value={percentInput}
            disabled={saving}
            placeholder="Ej: 15 o 15.5"
            onChange={(e) => {
              setPercentInput(e.target.value);
              markDirty();
            }}
            required
          />
        ) : (
          <Input
            label={`Monto fijo (${currency})`}
            type="number"
            min="1"
            step="1"
            value={fixedAmountInput}
            disabled={saving}
            placeholder="Ej: 5000"
            onChange={(e) => {
              setFixedAmountInput(e.target.value);
              markDirty();
            }}
            required
          />
        )}
      </div>

      <div className="form-grid-2">
        <Select
          label="Moneda"
          value={currency}
          disabled={saving}
          onChange={(e) => {
            setCurrency(e.target.value);
            markDirty();
          }}
        >
          <option value="CLP">CLP — Peso chileno</option>
          <option value="USD">USD — Dólar estadounidense</option>
          <option value="ARS">ARS — Peso argentino</option>
          <option value="EUR">EUR — Euro</option>
        </Select>

        {discountType === 'PERCENTAGE_BPS' ? (
          <Input
            label={`Tope máximo de descuento (${currency}, opcional)`}
            type="number"
            min="1"
            step="1"
            value={maxDiscountInput}
            disabled={saving}
            placeholder="Sin tope"
            onChange={(e) => {
              setMaxDiscountInput(e.target.value);
              markDirty();
            }}
          />
        ) : (
          <Input
            label={`Monto mínimo de compra (${currency})`}
            type="number"
            min="0"
            step="1"
            value={minSubtotalInput}
            disabled={saving}
            onChange={(e) => {
              setMinSubtotalInput(e.target.value);
              markDirty();
            }}
          />
        )}
      </div>

      {discountType === 'PERCENTAGE_BPS' && (
        <div className="form-grid-2">
          <Input
            label={`Monto mínimo de compra (${currency})`}
            type="number"
            min="0"
            step="1"
            value={minSubtotalInput}
            disabled={saving}
            onChange={(e) => {
              setMinSubtotalInput(e.target.value);
              markDirty();
            }}
          />
          {offerType === 'COUPON' && (
            <Input
              label="Prioridad (mayor gana)"
              type="number"
              value={priorityInput}
              disabled={saving}
              onChange={(e) => {
                setPriorityInput(e.target.value);
                markDirty();
              }}
            />
          )}
        </div>
      )}

      <div className="form-grid-2">
        <Input
          label="Vigente desde"
          type="datetime-local"
          value={startsAt}
          disabled={saving}
          onChange={(e) => {
            setStartsAt(e.target.value);
            markDirty();
          }}
          required
        />
        <Input
          label="Vigente hasta (opcional)"
          type="datetime-local"
          value={endsAt}
          disabled={saving}
          onChange={(e) => {
            setEndsAt(e.target.value);
            markDirty();
          }}
        />
      </div>

      <div className="form-grid-2">
        <Input
          label="Límite total de canjes (opcional)"
          type="number"
          min="1"
          step="1"
          value={maxRedemptionsInput}
          disabled={saving}
          placeholder="Ilimitado"
          onChange={(e) => {
            setMaxRedemptionsInput(e.target.value);
            markDirty();
          }}
        />
        <Input
          label="Límite por cliente (opcional)"
          type="number"
          min="1"
          step="1"
          value={maxPerClientInput}
          disabled={saving}
          placeholder="Sin límite por cliente"
          onChange={(e) => {
            setMaxPerClientInput(e.target.value);
            markDirty();
          }}
        />
      </div>

      <OfferTargetsSelector
        value={targets}
        catalogAvailable={catalogAvailable}
        disabled={saving}
        onChange={(next) => {
          setTargets(next);
          setTargetsModified(true);
          markDirty();
        }}
      />

      <OfferScheduleEditor
        value={schedule}
        defaultTimezone={defaultTimezone}
        hasBookingsOrEvents={hasBookingsOrEvents}
        disabled={saving}
        onChange={(next) => {
          setSchedule(next);
          markDirty();
        }}
      />

      <div className="offer-section-card stack-xs">
        <Checkbox
          label="Oferta activa"
          checked={isActive}
          disabled={saving}
          onChange={(e) => {
            setIsActive(e.target.checked);
            markDirty();
          }}
        />
        <Checkbox
          label="Acumulable (permite combinar 1 promoción + 1 cupón si ambos son acumulables)"
          checked={isStackable}
          disabled={saving}
          onChange={(e) => {
            setIsStackable(e.target.checked);
            markDirty();
          }}
        />
        {offerType === 'PROMOTION' && (
          <Checkbox
            label="Visible en sitio web público (se expone en GET /v1/offers/active con su horario Happy Hour)"
            checked={isPublic}
            disabled={saving}
            onChange={(e) => {
              setIsPublic(e.target.checked);
              markDirty();
            }}
          />
        )}
      </div>

      <div className="row-end row-sm">
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          {isEditing ? 'Guardar cambios' : 'Crear oferta'}
        </Button>
      </div>
    </form>
  );
}
