import { Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import type { InventoryCatalogItemSnapshot, InventoryMovementType, InventoryReservationStatus } from '../../types/api';
import { sanitizeImageUrl } from '../../utils/url';

export function formatShortUuid(id: string): string {
  if (!id) return '—';
  return id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export function InventoryItemCell({
  catalogItemId,
  variantId,
  snapshot,
}: {
  catalogItemId: string;
  variantId: string | null;
  snapshot?: InventoryCatalogItemSnapshot | null;
}) {
  const safeSrc = sanitizeImageUrl(snapshot?.variant_image_url ?? snapshot?.image_url);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!snapshot) {
    return (
      <div className="catalog-item-cell">
        <div className="catalog-item-thumb">
          <ImageIcon size={16} aria-hidden="true" />
        </div>
        <div className="stack-xs min-w-0">
          <code className="platform-slug-code">{formatShortUuid(catalogItemId)}</code>
          {variantId && (
            <span className="text-xs text-muted">Variante: {formatShortUuid(variantId)}</span>
          )}
        </div>
      </div>
    );
  }

  const sku = snapshot.variant_sku ?? snapshot.sku;

  return (
    <div className="catalog-item-cell">
      <div className="catalog-item-thumb">
        {!safeSrc || failedSrc === safeSrc ? (
          <ImageIcon size={16} aria-hidden="true" />
        ) : (
          <img
            src={safeSrc}
            alt={snapshot.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailedSrc(safeSrc)}
          />
        )}
      </div>
      <div className="stack-xs min-w-0">
        <span className="font-semibold truncate">{snapshot.name}</span>
        {(snapshot.variant_name || sku) && (
          <span className="text-xs text-muted truncate">
            {snapshot.variant_name ? snapshot.variant_name : ''}
            {snapshot.variant_name && sku ? ' · ' : ''}
            {sku ? `SKU: ${sku}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

export const MOVEMENT_TYPE_LABELS: Record<InventoryMovementType, string> = {
  IN: 'Entrada',
  OUT: 'Salida',
  ADJUSTMENT: 'Ajuste',
  TRANSFER_IN: 'Transf. Entrada',
  TRANSFER_OUT: 'Transf. Salida',
  RESERVE: 'Reserva',
  RELEASE: 'Liberación',
  COMMIT: 'Confirmación',
};

export const RESERVATION_STATUS_LABELS: Record<InventoryReservationStatus, string> = {
  ACTIVE: 'Activa',
  COMMITTED: 'Confirmada',
  RELEASED: 'Liberada',
  EXPIRED: 'Expirada',
};

export function getMovementChipClass(type: InventoryMovementType, delta: number): string {
  if (type === 'TRANSFER_IN' || type === 'TRANSFER_OUT') {
    return 'inventory-delta-chip is-transfer';
  }
  if (type === 'RESERVE') {
    return 'inventory-delta-chip is-reserve';
  }
  if (delta > 0) {
    return 'inventory-delta-chip is-positive';
  }
  return 'inventory-delta-chip is-negative';
}

export function formatMovementDelta(type: InventoryMovementType, delta: number): string {
  const prefix =
    type === 'TRANSFER_IN' || type === 'TRANSFER_OUT' ? '⇄ ' : '';
  const sign = delta > 0 ? `+${delta}` : `${delta}`;
  return `${prefix}${sign}`;
}

export function formatTimeRemaining(expiresAtIso: string): { label: string; expired: boolean } {
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { label: 'Vencida', expired: true };
  }
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) {
    return { label: '< 1 min', expired: false };
  }
  if (mins < 60) {
    return { label: `${mins} min`, expired: false };
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return { label: remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`, expired: false };
}
