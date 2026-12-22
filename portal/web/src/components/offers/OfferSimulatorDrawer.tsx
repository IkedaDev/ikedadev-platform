import { Calculator, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type {
  CatalogItem,
  CatalogVariant,
  Client,
  OfferEvaluationResult,
} from '../../types/api';
import { Button, Input, Select, StatusBadge, useToast } from '../../ui';
import {
  couponStatusToSpanish,
  datetimeLocalToIso,
  formatMinorMoney,
  isoToDatetimeLocal,
} from './offerFormatters';

export interface OfferSimulatorDrawerProps {
  defaultCurrency: string;
  catalogAvailable: boolean;
  crmAvailable: boolean;
  hasBookingsOrEvents: boolean;
}

interface CatalogSimRow {
  item_id: string;
  variant_id: string;
  quantity: number;
}

export function OfferSimulatorDrawer({
  defaultCurrency,
  catalogAvailable,
  crmAvailable,
  hasBookingsOrEvents,
}: OfferSimulatorDrawerProps) {
  const { toast } = useToast();

  // Catalog options (loaded ONLY when catalogAvailable)
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [variantsByItem, setVariantsByItem] = useState<Record<string, CatalogVariant[]>>({});
  const [simRows, setSimRows] = useState<CatalogSimRow[]>([
    { item_id: '', variant_id: '', quantity: 1 },
  ]);

  // Manual mode (used when !catalogAvailable)
  const [manualSubtotal, setManualSubtotal] = useState('25000');
  const [manualCurrency, setManualCurrency] = useState(defaultCurrency || 'CLP');

  // Optional CRM clients (loaded ONLY when crmAvailable)
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedClientId, setSelectedClientId] = useState('');

  // Common simulation inputs
  const [couponCode, setCouponCode] = useState('');
  const [scheduleAtLocal, setScheduleAtLocal] = useState(() =>
    isoToDatetimeLocal(new Date().toISOString()),
  );
  const [evaluating, setEvaluating] = useState(false);
  const [result, setResult] = useState<OfferEvaluationResult | null>(null);

  useEffect(() => {
    if (!catalogAvailable) return;
    let cancelled = false;
    bffClient
      .searchItems({ pagination: { page: 1, limit: 100 } })
      .then((res) => {
        if (!cancelled) setCatalogItems(res.data.filter((it) => it.is_active));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [catalogAvailable]);

  useEffect(() => {
    if (!crmAvailable) return;
    let cancelled = false;
    bffClient
      .searchClients({ pagination: { page: 1, limit: 50 } })
      .then((res) => {
        if (!cancelled) setClients(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [crmAvailable]);

  const ensureVariantsLoaded = (itemId: string) => {
    if (!itemId || variantsByItem[itemId] || !catalogAvailable) return;
    bffClient
      .listItemVariants(itemId)
      .then((vars) => {
        setVariantsByItem((prev) => ({
          ...prev,
          [itemId]: vars.filter((v) => v.is_active),
        }));
      })
      .catch(() => {});
  };

  const updateRow = (idx: number, patch: Partial<CatalogSimRow>) => {
    setSimRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const handleSimulate = async (e: FormEvent) => {
    e.preventDefault();
    if (evaluating) return;

    const scheduleIso = scheduleAtLocal.trim() ? datetimeLocalToIso(scheduleAtLocal) : null;

    setEvaluating(true);
    try {
      if (catalogAvailable) {
        const validItems = simRows
          .filter((r) => Boolean(r.item_id))
          .map((r) => ({
            item_id: r.item_id,
            variant_id: r.variant_id || null,
            quantity: Math.max(1, Math.floor(r.quantity || 1)),
          }));
        if (validItems.length === 0) {
          toast.error('Selecciona al menos un producto o servicio del catálogo.');
          setEvaluating(false);
          return;
        }
        const res = await bffClient.evaluateOffers({
          items: validItems,
          coupon_code: couponCode.trim() ? couponCode.trim().toUpperCase() : null,
          client_id: selectedClientId || null,
          schedule_at: scheduleIso,
        });
        setResult(res);
      } else {
        const parsedAmount = Number(manualSubtotal.trim());
        if (!Number.isInteger(parsedAmount) || parsedAmount < 0) {
          toast.error('Ingresa un monto de prueba entero mayor o igual a 0.');
          setEvaluating(false);
          return;
        }
        const res = await bffClient.evaluateOffers({
          manual_lines: [
            {
              unit_price: parsedAmount,
              quantity: 1,
              currency: manualCurrency.trim().toUpperCase(),
            },
          ],
          coupon_code: couponCode.trim() ? couponCode.trim().toUpperCase() : null,
          client_id: selectedClientId || null,
          schedule_at: scheduleIso,
        });
        setResult(res);
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo simular el descuento.');
      }
    } finally {
      setEvaluating(false);
    }
  };

  const couponFeedback = result?.coupon_status ? couponStatusToSpanish(result.coupon_status) : null;

  return (
    <form className="stack-md" onSubmit={handleSimulate}>
      {catalogAvailable ? (
        <div className="offer-section-card stack-sm">
          <div className="row-between row-wrap">
            <span className="font-semibold text-sm">Ítems del carrito</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() =>
                setSimRows((prev) => [...prev, { item_id: '', variant_id: '', quantity: 1 }])
              }
            >
              Agregar línea
            </Button>
          </div>

          {simRows.map((row, idx) => {
            const variants = row.item_id ? (variantsByItem[row.item_id] ?? []) : [];
            return (
              <div key={idx} className="offer-window-row stack-xs">
                <div className="row-between">
                  <span className="text-xs text-muted font-semibold">Línea #{idx + 1}</span>
                  {simRows.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={14} />}
                      onClick={() => setSimRows((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Quitar línea ${idx + 1}`}
                    />
                  )}
                </div>

                <div className="form-grid-2">
                  <Select
                    label="Producto / Servicio"
                    value={row.item_id}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      updateRow(idx, { item_id: nextId, variant_id: '' });
                      ensureVariantsLoaded(nextId);
                    }}
                  >
                    <option value="">Selecciona un ítem…</option>
                    {catalogItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.name} ({formatMinorMoney(it.base_price, it.currency)})
                      </option>
                    ))}
                  </Select>

                  <Input
                    label="Cantidad"
                    type="number"
                    min="1"
                    step="1"
                    value={String(row.quantity)}
                    onChange={(e) => updateRow(idx, { quantity: Number(e.target.value) || 1 })}
                  />
                </div>

                {variants.length > 0 && (
                  <Select
                    label="Variante (opcional)"
                    value={row.variant_id}
                    onChange={(e) => updateRow(idx, { variant_id: e.target.value })}
                  >
                    <option value="">Precio base del ítem</option>
                    {variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                        {typeof v.price_override === 'number'
                          ? ` (${formatMinorMoney(v.price_override, defaultCurrency)})`
                          : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="offer-section-card stack-sm">
          <span className="font-semibold text-sm">Simulación manual (sin catálogo activo)</span>
          <div className="form-grid-2">
            <Input
              label="Subtotal de prueba"
              type="number"
              min="0"
              step="1"
              value={manualSubtotal}
              onChange={(e) => setManualSubtotal(e.target.value)}
              required
            />
            <Select
              label="Moneda"
              value={manualCurrency}
              onChange={(e) => setManualCurrency(e.target.value)}
            >
              <option value="CLP">CLP</option>
              <option value="USD">USD</option>
              <option value="ARS">ARS</option>
              <option value="EUR">EUR</option>
            </Select>
          </div>
        </div>
      )}

      <div className="form-grid-2">
        <Input
          label="Código de cupón (opcional)"
          value={couponCode}
          placeholder="Ej: BIENVENIDA15"
          onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
        />
        <Input
          label={
            hasBookingsOrEvents
              ? 'Fecha y hora a simular (compra o cita)'
              : 'Fecha y hora de compra a simular'
          }
          type="datetime-local"
          value={scheduleAtLocal}
          onChange={(e) => setScheduleAtLocal(e.target.value)}
        />
      </div>

      {crmAvailable && (
        <Select
          label="Cliente (opcional — para probar tope por cliente)"
          value={selectedClientId}
          onChange={(e) => setSelectedClientId(e.target.value)}
        >
          <option value="">Sin cliente específico</option>
          {clients.map((cl) => (
            <option key={cl.id} value={cl.id}>
              {cl.full_name}
              {cl.email ? ` (${cl.email})` : ''}
            </option>
          ))}
        </Select>
      )}

      <div className="row-end">
        <Button type="submit" variant="primary" icon={<Calculator size={15} />} isLoading={evaluating}>
          Simular descuento
        </Button>
      </div>

      {result && (
        <div className="offer-sim-result stack-sm">
          <div className="row-between row-wrap">
            <span className="font-semibold text-sm">Resultado de la simulación</span>
            {couponFeedback && (
              <StatusBadge label={couponFeedback.label} tone={couponFeedback.tone} />
            )}
          </div>

          <div className="offer-sim-totals">
            <div className="row-between text-sm">
              <span className="text-muted">Subtotal</span>
              <span>{formatMinorMoney(result.subtotal, result.currency)}</span>
            </div>
            <div className="row-between text-sm">
              <span className="text-muted">Descuento total</span>
              <span className="offer-discount-amount">
                −{formatMinorMoney(result.discount_total, result.currency)}
              </span>
            </div>
            <div className="row-between font-semibold">
              <span>Total final</span>
              <span>{formatMinorMoney(result.final_total, result.currency)}</span>
            </div>
          </div>

          {result.applied_offers.length > 0 ? (
            <div className="stack-xs">
              <span className="text-xs font-semibold text-muted">Ofertas aplicadas</span>
              {result.applied_offers.map((ao) => (
                <div key={ao.offer_id} className="offer-target-pill">
                  <div className="row-xs row-wrap">
                    <StatusBadge
                      label={ao.offer_type === 'COUPON' ? 'Cupón' : 'Promoción'}
                      tone={ao.offer_type === 'COUPON' ? 'blue' : 'emerald'}
                    />
                    <span className="text-sm font-semibold">{ao.name}</span>
                    {ao.code && <span className="offer-code-chip">{ao.code}</span>}
                  </div>
                  <span className="text-sm font-semibold offer-discount-amount">
                    −{formatMinorMoney(ao.discount_amount, result.currency)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted">
              No aplicó ninguna promoción automática ni cupón para esta simulación.
            </p>
          )}

          {result.lines.length > 0 && (
            <div className="stack-xs">
              <span className="text-xs font-semibold text-muted">Desglose por línea</span>
              {result.lines.map((line) => {
                const itemName =
                  catalogItems.find((it) => it.id === line.item_id)?.name ??
                  `Línea #${line.line_index + 1}`;
                return (
                  <div key={line.line_index} className="offer-redemption-card stack-xs">
                    <div className="row-between text-sm">
                      <span className="font-semibold">
                        {itemName} × {line.quantity}
                      </span>
                      <span>
                        {formatMinorMoney(line.final_line_total, result.currency)}
                      </span>
                    </div>
                    <div className="row-between text-xs text-muted">
                      <span>Subtotal: {formatMinorMoney(line.line_subtotal, result.currency)}</span>
                      <span>
                        Descuento: −{formatMinorMoney(line.discount_amount, result.currency)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </form>
  );
}
