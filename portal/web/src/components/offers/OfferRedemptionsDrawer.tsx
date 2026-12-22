import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Offer, OfferRedemption, RedemptionReferenceType } from '../../types/api';
import {
  Button,
  EmptyState,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useModal,
  useToast,
} from '../../ui';
import { formatMinorMoney, referenceTypeLabel } from './offerFormatters';

export interface OfferRedemptionsDrawerProps {
  offer: Offer;
  canRedeem: boolean;
  billingActive: boolean;
  bookingsActive: boolean;
}

export function OfferRedemptionsDrawer({
  offer,
  canRedeem,
  billingActive,
  bookingsActive,
}: OfferRedemptionsDrawerProps) {
  const { confirm } = useModal();
  const { toast } = useToast();
  const [items, setItems] = useState<OfferRedemption[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [refFilter, setRefFilter] = useState<'ALL' | RedemptionReferenceType>('ALL');

  const load = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      try {
        const res = await bffClient.listOfferRedemptions(offer.id, {
          page: targetPage,
          limit: 20,
        });
        setItems(res.data);
        setPage(res.pagination.page);
        setTotalPages(Math.max(1, res.pagination.total_pages));
        setTotal(res.pagination.total_items);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error('No se pudo cargar el historial de canjes.');
        }
      } finally {
        setLoading(false);
      }
    },
    [offer.id, toast],
  );

  useEffect(() => {
    void load(1);
  }, [load]);

  const availableRefOptions = useMemo(() => {
    const opts: Array<{ value: 'ALL' | RedemptionReferenceType; label: string }> = [
      { value: 'ALL', label: 'Todos los orígenes' },
      { value: 'ORDER', label: 'Pedido' },
    ];
    if (bookingsActive) {
      opts.push({ value: 'BOOKING', label: 'Reserva' });
    }
    if (billingActive) {
      opts.push({ value: 'INVOICE', label: 'Factura' });
      opts.push({ value: 'SUBSCRIPTION', label: 'Suscripción' });
    }
    return opts;
  }, [billingActive, bookingsActive]);

  const filteredItems = useMemo(() => {
    if (refFilter === 'ALL') return items;
    return items.filter((r) => r.reference_type === refFilter);
  }, [items, refFilter]);

  const handleReverse = async (redemption: OfferRedemption) => {
    if (!canRedeem || reversingId) return;
    const ok = await confirm({
      title: 'Revertir canje',
      message:
        'Esta acción marcará el canje como REVERTIDO y liberará su cupo sin borrar el registro histórico. ¿Deseas continuar?',
      variant: 'danger',
      confirmLabel: 'Revertir canje',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setReversingId(redemption.id);
    try {
      const updated = await bffClient.reverseOfferRedemption(redemption.id);
      setItems((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      toast.success('Canje revertido correctamente. Cupo liberado.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo revertir el canje.');
      }
    } finally {
      setReversingId(null);
    }
  };

  return (
    <div className="stack-md">
      <div className="row-between row-wrap">
        <div className="stack-xs">
          <span className="font-semibold text-sm">{offer.name}</span>
          <span className="text-xs text-muted">
            {total} canje(s) registrados
            {offer.max_redemptions ? ` · Tope global: ${offer.max_redemptions}` : ''}
          </span>
        </div>

        {availableRefOptions.length > 2 && (
          <Select
            aria-label="Filtrar por origen"
            value={refFilter}
            onChange={(e) => setRefFilter(e.target.value as 'ALL' | RedemptionReferenceType)}
          >
            {availableRefOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        )}
      </div>

      {loading ? (
        <div className="stack-sm">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : filteredItems.length === 0 ? (
        <EmptyState
          title="Sin canjes registrados"
          description="Aún no existen canjes para esta oferta con los filtros seleccionados."
        />
      ) : (
        <div className="stack-sm">
          {filteredItems.map((r) => (
            <div key={r.id} className="offer-redemption-card stack-xs">
              <div className="row-between row-wrap">
                <div className="row-xs row-wrap">
                  <StatusBadge
                    label={r.status === 'APPLIED' ? 'Aplicado' : 'Revertido'}
                    tone={r.status === 'APPLIED' ? 'emerald' : 'gray'}
                  />
                  <StatusBadge label={referenceTypeLabel(r.reference_type)} tone="blue" />
                  {r.coupon_code_snapshot && (
                    <span className="offer-code-chip">{r.coupon_code_snapshot}</span>
                  )}
                </div>
                <span className="font-semibold text-sm">
                  −{formatMinorMoney(r.discount_amount_snapshot, r.currency)}
                </span>
              </div>

              <div className="row-between row-wrap text-xs text-muted">
                <span>
                  Subtotal: {formatMinorMoney(r.subtotal_snapshot, r.currency)} ·{' '}
                  {formatDateTime(r.created_at)}
                </span>
                {r.reversed_at && <span>Revertido: {formatDateTime(r.reversed_at)}</span>}
              </div>

              {canRedeem && r.status === 'APPLIED' && (
                <div className="row-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<RotateCcw size={13} />}
                    isLoading={reversingId === r.id}
                    disabled={Boolean(reversingId)}
                    onClick={() => handleReverse(r)}
                  >
                    Revertir canje
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="row-between">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page <= 1 || loading}
            onClick={() => void load(page - 1)}
          >
            Anterior
          </Button>
          <span className="text-xs text-muted">
            Página {page} de {totalPages}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page >= totalPages || loading}
            onClick={() => void load(page + 1)}
          >
            Siguiente
          </Button>
        </div>
      )}
    </div>
  );
}
