import { Play, Plus, ShieldAlert, Trash2, Webhook } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { PlatformBillingWebhook, PlatformTenant } from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
} from '../../ui';

const PLATFORM_WEBHOOK_EVENT_OPTIONS = [
  { id: 'platform.subscription.expiring_soon', label: 'Vencimiento próximo (expiring_soon)' },
  { id: 'platform.subscription.past_due', label: 'En mora (past_due)' },
  { id: 'platform.subscription.suspended', label: 'Suspendido / desactivar web (suspended)' },
  { id: 'platform.subscription.canceled', label: 'Cancelado (canceled)' },
  { id: 'platform.subscription.reactivated', label: 'Reactivado / habilitar web (reactivated)' },
] as const;

interface BillingWebhookFormProps {
  tenantId: string;
  onDirtyChange: (dirty: boolean) => void;
  onCreated: (created: PlatformBillingWebhook) => void;
  onCancel: () => void;
}

function CreateBillingWebhookDrawerForm({
  tenantId,
  onDirtyChange,
  onCreated,
  onCancel,
}: BillingWebhookFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [events, setEvents] = useState<string[]>([
    'platform.subscription.suspended',
    'platform.subscription.reactivated',
    'platform.subscription.past_due',
  ]);
  const [saving, setSaving] = useState(false);

  const toggleEvent = (eventId: string) => {
    setEvents((prev) =>
      prev.includes(eventId) ? prev.filter((e) => e !== eventId) : [...prev, eventId],
    );
    onDirtyChange(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetUrl.trim() || events.length === 0 || saving) {
      toast.error('Completa nombre, URL HTTPS y al menos un evento.');
      return;
    }
    setSaving(true);
    try {
      const created = await bffClient.createPlatformTenantBillingWebhook(tenantId, {
        name: name.trim(),
        target_url: targetUrl.trim(),
        signing_secret: signingSecret.trim() || undefined,
        events,
        is_active: true,
      });
      toast.success('Webhook de suspensión creado.');
      onDirtyChange(false);
      onCreated(created);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo crear el webhook.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Input
        label="Nombre descriptivo"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Cloudflare Worker Suspensión Web"
      />
      <Input
        label="URL de destino (https:// público)"
        required
        value={targetUrl}
        onChange={(e) => {
          setTargetUrl(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="https://site-controller.ejemplo.cl/webhooks/ikeda-billing"
      />
      <Input
        label="Secreto HMAC-SHA256 (opcional, recomendado)"
        type="password"
        value={signingSecret}
        onChange={(e) => {
          setSigningSecret(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="whsec_..."
        hint="Nunca se vuelve a mostrar tras guardarse."
      />
      <div className="field">
        <span className="field-label">Eventos que disparan este webhook</span>
        <div className="stack-xs">
          {PLATFORM_WEBHOOK_EVENT_OPTIONS.map((ev) => (
            <Checkbox
              key={ev.id}
              checked={events.includes(ev.id)}
              onChange={() => toggleEvent(ev.id)}
            >
              <span className="text-xs">{ev.label}</span>
            </Checkbox>
          ))}
        </div>
      </div>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={events.length === 0 || saving}
        >
          Guardar webhook
        </Button>
      </div>
    </form>
  );
}

export interface PlatformBillingWebhooksPanelProps {
  tenant: PlatformTenant;
  onCountChange?: (count: number) => void;
}

export function PlatformBillingWebhooksPanel({
  tenant,
  onCountChange,
}: PlatformBillingWebhooksPanelProps) {
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const dirtyRef = useRef(false);

  const [webhooks, setWebhooks] = useState<PlatformBillingWebhook[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyHookId, setBusyHookId] = useState<string | null>(null);

  const loadWebhooks = useCallback(async () => {
    setLoading(true);
    try {
      const list = await bffClient.listPlatformTenantBillingWebhooks(tenant.id);
      setWebhooks(list);
      onCountChange?.(list.length);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudieron cargar los webhooks de suspensión.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [tenant.id, onCountChange, toast]);

  useEffect(() => {
    void loadWebhooks();
  }, [loadWebhooks]);

  const openCreateDrawer = () => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Nuevo Webhook de Suspensión (HMAC)',
      subtitle: `${tenant.name} · Control automático de mora y suspensión web`,
      size: 'sm',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <CreateBillingWebhookDrawerForm
          tenantId={tenant.id}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCancel={() => closeDrawer(false)}
          onCreated={(created) => {
            closeDrawer(true);
            setWebhooks((prev) => {
              const next = [created, ...prev];
              onCountChange?.(next.length);
              return next;
            });
          }}
        />
      ),
    });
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
      await loadWebhooks();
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
      setWebhooks((prev) => {
        const next = prev.filter((w) => w.id !== hook.id);
        onCountChange?.(next.length);
        return next;
      });
      toast.success('Webhook de suspensión eliminado.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el webhook.');
      }
    } finally {
      setBusyHookId(null);
    }
  };

  return (
    <div className="stack-md">
      <div className="row-between row-wrap gap-sm">
        <div className="row-xs">
          <ShieldAlert size={16} />
          <div>
            <h3 className="card-title">Control de Suspensión por Mora (HMAC)</h3>
            <p className="card-subtitle">
              Canal exclusivo de plataforma (`billing-api`) firmado con `X-Ikeda-Signature`.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          icon={<Plus size={14} />}
          onClick={openCreateDrawer}
        >
          Agregar webhook
        </Button>
      </div>

      <div className="alert-banner alert-banner-info" role="note">
        <div className="alert-banner-body text-xs">
          Al pasar la suscripción a mora, suspensión o reactivación, se envía un POST firmado con{' '}
          <code>X-Ikeda-Signature</code> (HMAC-SHA256) y{' '}
          <code>site_action: &quot;suspend&quot; | &quot;warn&quot; | &quot;activate&quot;</code>{' '}
          para pausar o reactivar el sitio web sin eliminar datos.
        </div>
      </div>

      {loading ? (
        <div className="stack-sm">
          <Skeleton variant="line" />
          <Skeleton variant="line-sm" />
        </div>
      ) : webhooks.length === 0 ? (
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
  );
}
