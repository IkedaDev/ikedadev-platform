import { Pencil, Play, Plus, Rocket, Trash2, Webhook } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  PublishWebhook,
  WebhookFlushSummary,
  WebhookTestResult,
  WebhookTriggerMode,
} from '../../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
} from '../../ui';
import { PendingPublishBanner } from './PendingPublishBanner';

export interface DeployHookMutationPayload {
  name: string;
  target_url: string;
  events: string[];
  is_active: boolean;
  trigger_mode: WebhookTriggerMode;
  cooldown_seconds: number;
}

export interface DeployHooksPanelProps {
  title?: string;
  subtitle?: string;
  scopeLabel?: string;
  infoBanner?: string;
  availableEvents: readonly string[];
  allowedTriggerModes?: readonly WebhookTriggerMode[];
  minCooldownSeconds?: number;
  defaultCooldownSeconds?: number;
  webhooks: PublishWebhook[];
  loading: boolean;
  canWrite: boolean;
  onRefresh: () => void;
  onCreate: (payload: DeployHookMutationPayload) => Promise<PublishWebhook>;
  onUpdate: (
    id: string,
    payload: Partial<DeployHookMutationPayload>,
  ) => Promise<PublishWebhook>;
  onDelete: (id: string) => Promise<unknown>;
  onTest: (id: string) => Promise<WebhookTestResult>;
  onFlushAll: () => Promise<WebhookFlushSummary>;
  onFlushOne: (id: string) => Promise<WebhookFlushSummary>;
}

const TRIGGER_MODE_OPTIONS: { value: WebhookTriggerMode; label: string }[] = [
  { value: 'DEBOUNCED', label: 'Automático con espera (recomendado)' },
  { value: 'MANUAL', label: 'Solo manual' },
  { value: 'IMMEDIATE', label: 'Inmediato' },
];

function formatModeLabel(mode: WebhookTriggerMode, cooldownSeconds: number): string {
  switch (mode) {
    case 'DEBOUNCED': {
      if (cooldownSeconds >= 60 && cooldownSeconds % 60 === 0) {
        return `Automático (${cooldownSeconds / 60} min)`;
      }
      return `Automático (${cooldownSeconds} s)`;
    }
    case 'MANUAL':
      return 'Solo manual';
    case 'IMMEDIATE':
      return 'Inmediato';
  }
}

interface DeployHookFormProps {
  initialHook: PublishWebhook | null;
  availableEvents: readonly string[];
  allowedTriggerModes: readonly WebhookTriggerMode[];
  minCooldownSeconds: number;
  defaultCooldownSeconds: number;
  onSubmit: (payload: DeployHookMutationPayload) => Promise<void>;
  onClose: () => void;
}

function DeployHookForm({
  initialHook,
  availableEvents,
  allowedTriggerModes,
  minCooldownSeconds,
  defaultCooldownSeconds,
  onSubmit,
  onClose,
}: DeployHookFormProps) {
  const modeOptions = TRIGGER_MODE_OPTIONS.filter((opt) =>
    allowedTriggerModes.includes(opt.value),
  );
  const useSecondsInput = minCooldownSeconds > 60;
  const fallbackMode: WebhookTriggerMode = allowedTriggerModes[0] ?? 'DEBOUNCED';
  const initialMode: WebhookTriggerMode =
    initialHook && allowedTriggerModes.includes(initialHook.trigger_mode)
      ? initialHook.trigger_mode
      : fallbackMode;

  const [name, setName] = useState(initialHook?.name ?? '');
  const [targetUrl, setTargetUrl] = useState(initialHook?.target_url ?? '');
  const [events, setEvents] = useState<string[]>(
    initialHook?.events ?? [...availableEvents],
  );
  const [isActive, setIsActive] = useState(initialHook?.is_active ?? true);
  const [triggerMode, setTriggerMode] = useState<WebhookTriggerMode>(initialMode);
  const [cooldownValue, setCooldownValue] = useState(() => {
    const rawSecs = Math.max(
      minCooldownSeconds,
      initialHook?.cooldown_seconds ?? defaultCooldownSeconds,
    );
    return useSecondsInput ? String(rawSecs) : String(Math.max(1, Math.round(rawSecs / 60)));
  });
  const [saving, setSaving] = useState(false);

  const toggleEvent = (ev: string) => {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((e) => e !== ev) : [...prev, ev]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetUrl.trim() || events.length === 0 || saving) return;

    const parsed = Number(cooldownValue);
    let cooldownSeconds: number;
    if (useSecondsInput) {
      cooldownSeconds = Number.isFinite(parsed)
        ? Math.min(3600, Math.max(minCooldownSeconds, Math.round(parsed)))
        : defaultCooldownSeconds;
    } else {
      const clampedMinutes = Number.isFinite(parsed)
        ? Math.min(60, Math.max(1, Math.round(parsed)))
        : Math.max(1, Math.round(defaultCooldownSeconds / 60));
      cooldownSeconds = Math.max(minCooldownSeconds, clampedMinutes * 60);
    }

    setSaving(true);
    try {
      await onSubmit({
        name: name.trim(),
        target_url: targetUrl.trim(),
        events,
        is_active: isActive,
        trigger_mode: triggerMode,
        cooldown_seconds: cooldownSeconds,
      });
      onClose();
    } catch {
      // handled globally
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      <Input
        label="Nombre"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Ej: Cloudflare Pages Producción"
      />
      <Input
        label="URL del Deploy Hook (solo https:// público)"
        required
        value={targetUrl}
        onChange={(e) => setTargetUrl(e.target.value)}
        placeholder="https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/..."
      />

      <Select
        label="Modo de disparo"
        value={triggerMode}
        onChange={(e) => setTriggerMode(e.target.value as WebhookTriggerMode)}
      >
        {modeOptions.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </Select>

      {triggerMode === 'DEBOUNCED' &&
        (useSecondsInput ? (
          <Input
            label="Ventana de espera (segundos)"
            type="number"
            min={minCooldownSeconds}
            max={3600}
            step={10}
            value={cooldownValue}
            onChange={(e) => setCooldownValue(e.target.value)}
            hint={`Mínimo ${minCooldownSeconds} segundos (hasta 3600 s) para agrupar cambios y superar la caché de API Keys.`}
          />
        ) : (
          <Input
            label="Ventana de espera (minutos)"
            type="number"
            min={1}
            max={60}
            step={1}
            value={cooldownValue}
            onChange={(e) => setCooldownValue(e.target.value)}
            hint="Agrupa múltiples ediciones dentro de esta ventana en un solo despliegue (1 a 60 minutos)."
          />
        ))}

      <div className="field">
        <span className="field-label">Eventos suscritos</span>
        <div className="stack-xs">
          {availableEvents.map((ev) => (
            <Checkbox
              key={ev}
              checked={events.includes(ev)}
              onChange={() => toggleEvent(ev)}
            >
              <code>{ev}</code>
            </Checkbox>
          ))}
        </div>
      </div>

      {initialHook && (
        <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)}>
          Webhook activo
        </Checkbox>
      )}

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={events.length === 0 || saving}
        >
          {initialHook ? 'Guardar cambios' : 'Crear Deploy Hook'}
        </Button>
      </div>
    </form>
  );
}

export function DeployHooksPanel({
  title = 'Deploy Hooks (SSG)',
  subtitle = 'Notifica a Cloudflare Pages, Vercel o Netlify agrupando cambios o disparando bajo demanda.',
  scopeLabel = 'en el sitio web',
  infoBanner,
  availableEvents,
  allowedTriggerModes = ['DEBOUNCED', 'MANUAL', 'IMMEDIATE'],
  minCooldownSeconds = 30,
  defaultCooldownSeconds = 300,
  webhooks,
  loading,
  canWrite,
  onRefresh,
  onCreate,
  onUpdate,
  onDelete,
  onTest,
  onFlushAll,
  onFlushOne,
}: DeployHooksPanelProps) {
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  const openFormDrawer = (hook: PublishWebhook | null) => {
    openDrawer({
      title: hook ? 'Editar Deploy Hook (SSG)' : 'Nuevo Deploy Hook (SSG)',
      subtitle:
        'Configura el modo de publicación para reconstruir tu sitio estático.',
      size: 'sm',
      content: (
        <DeployHookForm
          initialHook={hook}
          availableEvents={availableEvents}
          allowedTriggerModes={allowedTriggerModes}
          minCooldownSeconds={minCooldownSeconds}
          defaultCooldownSeconds={defaultCooldownSeconds}
          onSubmit={async (payload) => {
            if (hook) {
              await onUpdate(hook.id, payload);
              toast.success('Deploy Hook actualizado');
            } else {
              await onCreate(payload);
              toast.success('Deploy Hook creado');
            }
            onRefresh();
          }}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  };

  const handleTest = async (hook: PublishWebhook) => {
    setBusyRowId(hook.id);
    try {
      const res = await onTest(hook.id);
      if (res.ok) {
        toast.success(`HTTP ${res.status_code}`, {
          title: 'Deploy Hook respondió correctamente',
        });
      } else {
        toast.error(`HTTP ${res.status_code || 'sin respuesta'}`, {
          title: 'El Deploy Hook devolvió error',
        });
      }
      onRefresh();
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const handleFlushOne = async (hook: PublishWebhook) => {
    setBusyRowId(hook.id);
    try {
      const res = await onFlushOne(hook.id);
      const item = res.results[0];
      if (!item) {
        toast.info('Este Deploy Hook ya no tenía cambios pendientes.');
      } else if (item.ok) {
        toast.success(`Publicación enviada (${item.flushed_changes} cambio(s))`);
      } else {
        toast.error(`El Deploy Hook devolvió HTTP ${item.status_code || 'sin respuesta'}`);
      }
      onRefresh();
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (hook: PublishWebhook) => {
    const ok = await confirm({
      title: 'Eliminar Deploy Hook',
      message: `¿Eliminar "${hook.name}"?`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
    });
    if (!ok) return;
    setBusyRowId(hook.id);
    try {
      await onDelete(hook.id);
      toast.success('Deploy Hook eliminado');
      onRefresh();
    } catch {
      // handled globally
    } finally {
      setBusyRowId(null);
    }
  };

  return (
    <div className="stack-md">
      {infoBanner && (
        <div className="alert-banner alert-banner-info" role="note">
          <div className="alert-banner-body text-sm">{infoBanner}</div>
        </div>
      )}

      <PendingPublishBanner
        webhooks={webhooks}
        canPublish={canWrite}
        onFlushAll={onFlushAll}
        onFlushed={onRefresh}
        scopeLabel={scopeLabel}
      />

      <div className="row-between row-wrap gap-sm">
        <div>
          <h3 className="card-title">{title}</h3>
          <p className="card-subtitle">{subtitle}</p>
        </div>
        {canWrite && (
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => openFormDrawer(null)}>
            Nuevo Deploy Hook
          </Button>
        )}
      </div>

      {!loading && webhooks.length === 0 ? (
        <EmptyState
          icon={<Webhook size={28} />}
          title="Sin Deploy Hooks configurados"
          description="Agrega una URL HTTPS de Cloudflare Pages, Vercel o Netlify para automatizar tus despliegues SSG."
        />
      ) : (
        <div className="stack-sm">
          {webhooks.map((hook) => (
            <div key={hook.id} className="card">
              <div className="row-between row-wrap gap-sm">
                <div className="stack-xs min-w-0">
                  <div className="row-xs row-wrap">
                    <strong>{hook.name}</strong>
                    <StatusBadge
                      label={hook.is_active ? 'Activo' : 'Inactivo'}
                      tone={hook.is_active ? 'emerald' : 'gray'}
                    />
                    <StatusBadge
                      label={formatModeLabel(hook.trigger_mode, hook.cooldown_seconds)}
                      tone={
                        hook.trigger_mode === 'DEBOUNCED'
                          ? 'blue'
                          : hook.trigger_mode === 'MANUAL'
                            ? 'amber'
                            : 'gray'
                      }
                    />
                    {hook.pending_changes_count > 0 && (
                      <StatusBadge
                        label={`${hook.pending_changes_count} pendiente${hook.pending_changes_count === 1 ? '' : 's'}`}
                        tone="amber"
                      />
                    )}
                    {hook.last_status_code !== null && (
                      <StatusBadge
                        label={`HTTP ${hook.last_status_code}`}
                        tone={
                          hook.last_status_code >= 200 && hook.last_status_code < 300
                            ? 'green'
                            : 'red'
                        }
                      />
                    )}
                  </div>
                  <code className="text-xs text-muted truncate">{hook.target_url}</code>
                  <div className="chip-list">
                    {hook.events.map((ev) => (
                      <StatusBadge key={ev} label={ev} tone="blue" />
                    ))}
                    {hook.last_triggered_at && (
                      <span className="text-xs text-muted">
                        Último disparo: {formatDateTime(hook.last_triggered_at)}
                      </span>
                    )}
                  </div>
                </div>

                {canWrite && (
                  <div className="row-xs row-wrap">
                    {hook.pending_changes_count > 0 && (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Rocket size={13} />}
                        isLoading={busyRowId === hook.id}
                        disabled={busyRowId !== null}
                        onClick={() => void handleFlushOne(hook)}
                      >
                        Publicar ahora
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Pencil size={13} />}
                      disabled={busyRowId !== null}
                      onClick={() => openFormDrawer(hook)}
                      aria-label={`Editar ${hook.name}`}
                      title="Editar"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Play size={13} />}
                      isLoading={busyRowId === hook.id}
                      disabled={busyRowId !== null}
                      onClick={() => void handleTest(hook)}
                    >
                      Probar
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 size={13} />}
                      disabled={busyRowId !== null}
                      onClick={() => void handleDelete(hook)}
                      aria-label={`Eliminar ${hook.name}`}
                      title="Eliminar"
                    />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
