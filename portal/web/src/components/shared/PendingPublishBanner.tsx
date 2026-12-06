import { Rocket } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { PublishWebhook, WebhookFlushSummary } from '../../types/api';
import { Button, formatDateTime, useToast } from '../../ui';

export interface PendingPublishBannerProps {
  webhooks: PublishWebhook[];
  canPublish: boolean;
  onFlushAll: () => Promise<WebhookFlushSummary>;
  onFlushed?: () => void;
  scopeLabel?: string;
}

export function PendingPublishBanner({
  webhooks,
  canPublish,
  onFlushAll,
  onFlushed,
  scopeLabel = 'en el sitio web',
}: PendingPublishBannerProps) {
  const { toast } = useToast();
  const [flushing, setFlushing] = useState(false);

  const summary = useMemo(() => {
    const pendingHooks = webhooks.filter((h) => h.is_active && h.pending_changes_count > 0);
    const totalChanges = pendingHooks.reduce((acc, h) => acc + h.pending_changes_count, 0);
    const earliestPending = pendingHooks
      .map((h) => h.pending_since)
      .filter((v): v is string => Boolean(v))
      .sort()[0];
    return {
      pendingHooksCount: pendingHooks.length,
      totalChanges,
      earliestPending: earliestPending ?? null,
    };
  }, [webhooks]);

  if (!canPublish || summary.totalChanges === 0) {
    return null;
  }

  const handleFlush = async () => {
    if (flushing) return;
    setFlushing(true);
    try {
      const res = await onFlushAll();
      const failed = res.results.filter((r) => !r.ok).length;
      if (res.flushed_count === 0) {
        toast.info('Los cambios pendientes ya habían sido publicados.');
      } else if (failed === 0) {
        toast.success('Publicación enviada correctamente a tus Deploy Hooks.');
      } else {
        toast.warning(
          `Se enviaron ${res.flushed_count} disparo(s), pero ${failed} devolvió error.`,
        );
      }
      onFlushed?.();
    } catch {
      // handled globally
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div className="alert-banner alert-banner-warning" role="status">
      <div className="alert-banner-body row-between row-wrap gap-sm">
        <div className="stack-xs min-w-0">
          <strong>
            {summary.totalChanges}{' '}
            {summary.totalChanges === 1 ? 'cambio pendiente' : 'cambios pendientes'} de publicar{' '}
            {scopeLabel}
          </strong>
          <span className="text-xs text-muted">
            {summary.earliestPending
              ? `Primer cambio registrado el ${formatDateTime(summary.earliestPending)}.`
              : 'Puedes disparar la reconstrucción ahora mismo sin esperar la ventana automática.'}
          </span>
        </div>
        <Button
          size="sm"
          variant="primary"
          icon={<Rocket size={14} />}
          isLoading={flushing}
          disabled={flushing}
          onClick={() => void handleFlush()}
        >
          Publicar ahora
        </Button>
      </div>
    </div>
  );
}
