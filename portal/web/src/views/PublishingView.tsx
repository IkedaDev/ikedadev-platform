import {
  AlertTriangle,
  FileText,
  Package,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Tag,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { bffClient } from '../api/bffClient';
import { usePublishStatus } from '../context/PublishStatusProvider';
import type {
  ModulePublishSummary,
  PublishHookModule,
  PublishWebhook,
  WebhookTriggerMode,
} from '../types/api';
import {
  Button,
  Checkbox,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
} from '../ui';

const MODULE_META: Record<
  PublishHookModule,
  { label: string; description: string; icon: typeof FileText }
> = {
  content: {
    label: 'Contenido y Sitio Web',
    description: 'Artículos del blog, secciones dinámicas y galerías publicadas.',
    icon: FileText,
  },
  catalog: {
    label: 'Catálogo',
    description: 'Productos, servicios, categorías y variantes visibles en tu web.',
    icon: Package,
  },
  offers: {
    label: 'Ofertas',
    description: 'Promociones públicas activas (los cupones privados no disparan builds).',
    icon: Tag,
  },
};

const MODULE_ORDER: readonly PublishHookModule[] = ['content', 'catalog', 'offers'];

function formatModeLabel(mode: WebhookTriggerMode, cooldownSeconds: number): string {
  switch (mode) {
    case 'DEBOUNCED':
      if (cooldownSeconds >= 60 && cooldownSeconds % 60 === 0) {
        return `Automático (${cooldownSeconds / 60} min)`;
      }
      return `Automático (${cooldownSeconds} s)`;
    case 'MANUAL':
      return 'Solo manual';
    case 'IMMEDIATE':
      return 'Inmediato';
  }
}

interface ConnectSiteFormProps {
  writableModules: ModulePublishSummary[];
  initialModule?: PublishHookModule;
  onDirtyChange: (dirty: boolean) => void;
  onSynced: () => Promise<void>;
  onClose: () => void;
}

function ConnectSiteDrawerForm({
  writableModules,
  initialModule,
  onDirtyChange,
  onSynced,
  onClose,
}: ConnectSiteFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [triggerMode, setTriggerMode] = useState<'DEBOUNCED' | 'MANUAL'>('DEBOUNCED');
  const [cooldownMinutes, setCooldownMinutes] = useState('5');
  const [isActive, setIsActive] = useState(true);
  const [selectedEventsByModule, setSelectedEventsByModule] = useState<
    Record<PublishHookModule, string[]>
  >(() => {
    const initial: Record<PublishHookModule, string[]> = {
      content: [],
      catalog: [],
      offers: [],
    };
    for (const mod of writableModules) {
      if (!initialModule || initialModule === mod.module) {
        initial[mod.module] = [...mod.available_events];
      }
    }
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const toggleModuleAll = (mod: ModulePublishSummary) => {
    setSelectedEventsByModule((prev) => {
      const current = prev[mod.module];
      const next = current.length > 0 ? [] : [...mod.available_events];
      return { ...prev, [mod.module]: next };
    });
    onDirtyChange(true);
  };

  const toggleEvent = (module: PublishHookModule, event: string) => {
    setSelectedEventsByModule((prev) => {
      const current = prev[module];
      const next = current.includes(event)
        ? current.filter((e) => e !== event)
        : [...current, event];
      return { ...prev, [module]: next };
    });
    onDirtyChange(true);
  };

  const selectedModulesPayload = useMemo(
    () =>
      writableModules
        .map((m) => ({ module: m.module, events: selectedEventsByModule[m.module] }))
        .filter((entry) => entry.events.length > 0),
    [writableModules, selectedEventsByModule],
  );

  const submittingRef = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setFormError(null);
    if (!name.trim() || !targetUrl.trim()) {
      setFormError('Completa el nombre y la URL HTTPS del Deploy Hook.');
      return;
    }
    if (selectedModulesPayload.length === 0) {
      setFormError('Selecciona al menos un módulo y evento para sincronizar.');
      return;
    }

    const parsedMins = Number(cooldownMinutes);
    const clampedMins = Number.isFinite(parsedMins)
      ? Math.min(60, Math.max(1, Math.round(parsedMins)))
      : 5;

    submittingRef.current = true;
    setSaving(true);
    try {
      const res = await bffClient.syncPublishHooks({
        name: name.trim(),
        target_url: targetUrl.trim(),
        trigger_mode: triggerMode,
        cooldown_seconds: clampedMins * 60,
        is_active: isActive,
        modules: selectedModulesPayload,
      });

      const okResults = res.results.filter((r) => r.ok);
      const failedResults = res.results.filter((r) => !r.ok);

      if (failedResults.length === 0) {
        const createdCount = okResults.filter((r) => r.action === 'created').length;
        const updatedCount = okResults.filter((r) => r.action === 'updated').length;
        const parts: string[] = [];
        if (createdCount > 0) parts.push(`${createdCount} creado(s)`);
        if (updatedCount > 0) parts.push(`${updatedCount} actualizado(s)`);
        toast.success(`Sitio sincronizado: ${parts.join(', ') || 'sin cambios'}.`);
        onDirtyChange(false);
        await onSynced();
        onClose();
      } else if (okResults.length > 0) {
        toast.warning(
          `Sincronización parcial: ${okResults.length} OK, ${failedResults.length} con error.`,
        );
        setFormError(failedResults.map((f) => `${MODULE_META[f.module].label}: ${f.error}`).join(' · '));
        await onSynced();
      } else {
        setFormError(
          failedResults.map((f) => `${MODULE_META[f.module].label}: ${f.error}`).join(' · '),
        );
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo sincronizar el Deploy Hook.');
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      <div className="alert-banner alert-banner-info" role="note">
        <div className="alert-banner-body text-xs">
          Si esta URL ya existe en alguno de los módulos seleccionados, se actualizará
          automáticamente sin crear duplicados.
        </div>
      </div>

      <Input
        label="Nombre del sitio / destino"
        required
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Cloudflare Pages Producción"
      />

      <Input
        label="URL del Deploy Hook (solo https:// público)"
        required
        value={targetUrl}
        onChange={(e) => {
          setTargetUrl(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/..."
      />

      <div className="form-grid-2">
        <Select
          label="Modo de disparo"
          value={triggerMode}
          onChange={(e) => {
            setTriggerMode(e.target.value as 'DEBOUNCED' | 'MANUAL');
            onDirtyChange(true);
          }}
        >
          <option value="DEBOUNCED">Automático con espera (recomendado)</option>
          <option value="MANUAL">Solo manual</option>
        </Select>

        {triggerMode === 'DEBOUNCED' && (
          <Input
            label="Ventana de espera (min)"
            type="number"
            min={1}
            max={60}
            step={1}
            value={cooldownMinutes}
            onChange={(e) => {
              setCooldownMinutes(e.target.value);
              onDirtyChange(true);
            }}
            hint="Agrupa cambios en un solo build."
          />
        )}
      </div>

      <div className="stack-sm">
        <span className="field-label">Módulos y eventos a conectar</span>
        {writableModules.map((mod) => {
          const meta = MODULE_META[mod.module];
          const selected = selectedEventsByModule[mod.module];
          const isChecked = selected.length > 0;
          return (
            <div key={mod.module} className="publish-sync-module-box">
              <Checkbox checked={isChecked} onChange={() => toggleModuleAll(mod)}>
                <strong className="text-sm">{meta.label}</strong>
              </Checkbox>
              {isChecked && (
                <div className="publish-sync-events-grid">
                  {mod.available_events.map((ev) => (
                    <Checkbox
                      key={ev}
                      checked={selected.includes(ev)}
                      onChange={() => toggleEvent(mod.module, ev)}
                    >
                      <code className="text-xs">{ev}</code>
                    </Checkbox>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Checkbox
        checked={isActive}
        onChange={(e) => {
          setIsActive(e.target.checked);
          onDirtyChange(true);
        }}
      >
        Deploy Hook activo
      </Checkbox>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={selectedModulesPayload.length === 0 || saving}
        >
          Guardar y sincronizar
        </Button>
      </div>
    </form>
  );
}

interface EditSingleHookFormProps {
  module: PublishHookModule;
  hook: PublishWebhook;
  availableEvents: string[];
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onClose: () => void;
}

function EditSingleHookDrawerForm({
  module,
  hook,
  availableEvents,
  onDirtyChange,
  onSaved,
  onClose,
}: EditSingleHookFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState(hook.name);
  const [targetUrl, setTargetUrl] = useState(hook.target_url);
  const [triggerMode, setTriggerMode] = useState<WebhookTriggerMode>(hook.trigger_mode);
  const [cooldownMinutes, setCooldownMinutes] = useState(
    String(Math.max(1, Math.round(hook.cooldown_seconds / 60))),
  );
  const [events, setEvents] = useState<string[]>(hook.events);
  const [isActive, setIsActive] = useState(hook.is_active);
  const [saving, setSaving] = useState(false);

  const toggleEvent = (ev: string) => {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((e) => e !== ev) : [...prev, ev]));
    onDirtyChange(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetUrl.trim() || events.length === 0 || saving) return;

    const parsedMins = Number(cooldownMinutes);
    const clampedMins = Number.isFinite(parsedMins)
      ? Math.min(60, Math.max(1, Math.round(parsedMins)))
      : 5;

    const payload = {
      name: name.trim(),
      target_url: targetUrl.trim(),
      events,
      is_active: isActive,
      trigger_mode: triggerMode,
      cooldown_seconds: clampedMins * 60,
    };

    setSaving(true);
    try {
      if (module === 'content') {
        await bffClient.updateContentWebhook(hook.id, payload);
      } else if (module === 'catalog') {
        await bffClient.updateCatalogWebhook(hook.id, payload);
      } else {
        await bffClient.updateOfferWebhook(hook.id, payload);
      }
      toast.success('Deploy Hook actualizado.');
      onDirtyChange(false);
      await onSaved();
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
        onChange={(e) => {
          setName(e.target.value);
          onDirtyChange(true);
        }}
      />
      <Input
        label="URL del Deploy Hook (https://)"
        required
        value={targetUrl}
        onChange={(e) => {
          setTargetUrl(e.target.value);
          onDirtyChange(true);
        }}
      />
      <Select
        label="Modo de disparo"
        value={triggerMode}
        onChange={(e) => {
          setTriggerMode(e.target.value as WebhookTriggerMode);
          onDirtyChange(true);
        }}
      >
        <option value="DEBOUNCED">Automático con espera (recomendado)</option>
        <option value="MANUAL">Solo manual</option>
        <option value="IMMEDIATE">Inmediato</option>
      </Select>

      {triggerMode === 'DEBOUNCED' && (
        <Input
          label="Ventana de espera (minutos)"
          type="number"
          min={1}
          max={60}
          value={cooldownMinutes}
          onChange={(e) => {
            setCooldownMinutes(e.target.value);
            onDirtyChange(true);
          }}
        />
      )}

      <div className="field">
        <span className="field-label">Eventos suscritos</span>
        <div className="stack-xs">
          {availableEvents.map((ev) => (
            <Checkbox key={ev} checked={events.includes(ev)} onChange={() => toggleEvent(ev)}>
              <code className="text-xs">{ev}</code>
            </Checkbox>
          ))}
        </div>
      </div>

      <Checkbox
        checked={isActive}
        onChange={(e) => {
          setIsActive(e.target.checked);
          onDirtyChange(true);
        }}
      >
        Deploy Hook activo
      </Checkbox>

      <div className="row-end gap-sm">
        <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant="primary"
          isLoading={saving}
          disabled={events.length === 0 || saving}
        >
          Guardar cambios
        </Button>
      </div>
    </form>
  );
}

export function PublishingView() {
  const { summary, totalPending, canFlushAny, loading, flushing, refreshSummary, flushAll } =
    usePublishStatus();
  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const dirtyRef = useRef(false);

  const visibleModules = useMemo(() => {
    if (!summary) return [];
    return MODULE_ORDER.map((m) => summary.modules[m]).filter((m) => m.enabled && m.canRead);
  }, [summary]);

  const writableModules = useMemo(
    () => visibleModules.filter((m) => m.canWrite && m.available_events.length > 0),
    [visibleModules],
  );

  const openConnectDrawer = (initialModule?: PublishHookModule) => {
    if (writableModules.length === 0) return;
    dirtyRef.current = false;
    openDrawer({
      title: 'Conectar sitio web',
      subtitle: 'Registra o actualiza tu Deploy Hook una sola vez para todos tus módulos.',
      size: 'md',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ConnectSiteDrawerForm
          writableModules={writableModules}
          initialModule={initialModule}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onSynced={() => refreshSummary({ silent: true })}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  };

  const openEditDrawer = (mod: ModulePublishSummary, hook: PublishWebhook) => {
    dirtyRef.current = false;
    openDrawer({
      title: `Editar Deploy Hook · ${MODULE_META[mod.module].label}`,
      subtitle: hook.name,
      size: 'sm',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <EditSingleHookDrawerForm
          module={mod.module}
          hook={hook}
          availableEvents={mod.available_events}
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onSaved={() => refreshSummary({ silent: true })}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  };

  const handleTestHook = async (module: PublishHookModule, hook: PublishWebhook) => {
    const key = `test:${module}:${hook.id}`;
    setBusyKey(key);
    try {
      const res =
        module === 'content'
          ? await bffClient.testContentWebhook(hook.id)
          : module === 'catalog'
            ? await bffClient.testCatalogWebhook(hook.id)
            : await bffClient.testOfferWebhook(hook.id);
      if (res.ok) {
        toast.success(`HTTP ${res.status_code}`, {
          title: 'Deploy Hook respondió correctamente',
        });
      } else {
        toast.error(`HTTP ${res.status_code || 'sin respuesta'}`, {
          title: 'El Deploy Hook devolvió error',
        });
      }
      await refreshSummary({ silent: true });
    } catch {
      // handled globally
    } finally {
      setBusyKey(null);
    }
  };

  const handleFlushOne = async (module: PublishHookModule, hook: PublishWebhook) => {
    const key = `flush:${module}:${hook.id}`;
    setBusyKey(key);
    try {
      const res =
        module === 'content'
          ? await bffClient.flushContentWebhook(hook.id)
          : module === 'catalog'
            ? await bffClient.flushCatalogWebhook(hook.id)
            : await bffClient.flushOfferWebhook(hook.id);
      const item = res.results[0];
      if (!item) {
        toast.info('Este Deploy Hook ya no tenía cambios pendientes.');
      } else if (item.ok) {
        toast.success(`Publicación enviada (${item.flushed_changes} cambio(s)).`);
      } else {
        toast.error(`El Deploy Hook devolvió HTTP ${item.status_code || 'sin respuesta'}.`);
      }
      await refreshSummary({ silent: true });
    } catch {
      // handled globally
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteHook = async (module: PublishHookModule, hook: PublishWebhook) => {
    const ok = await confirm({
      title: 'Eliminar Deploy Hook',
      message: `¿Eliminar "${hook.name}" del módulo ${MODULE_META[module].label}?`,
      variant: 'danger',
      confirmLabel: 'Eliminar',
    });
    if (!ok) return;

    const key = `del:${module}:${hook.id}`;
    setBusyKey(key);
    try {
      if (module === 'content') {
        await bffClient.deleteContentWebhook(hook.id);
      } else if (module === 'catalog') {
        await bffClient.deleteCatalogWebhook(hook.id);
      } else {
        await bffClient.deleteOfferWebhook(hook.id);
      }
      toast.success('Deploy Hook eliminado.');
      await refreshSummary({ silent: true });
    } catch {
      // handled globally
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Publicación Web</h1>
          <p className="page-subtitle">
            Conecta tu sitio estático (Cloudflare Pages, Vercel o Netlify) y sincroniza cambios de
            todos tus módulos desde un solo lugar.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={15} className={loading ? 'btn-spinner' : ''} />}
            onClick={() => void refreshSummary()}
            disabled={loading || flushing}
            aria-label="Actualizar estado de publicación"
            title="Actualizar estado"
          />
          {totalPending > 0 && canFlushAny && (
            <Button
              variant="secondary"
              icon={<Rocket size={15} />}
              isLoading={flushing}
              disabled={flushing}
              onClick={() => void flushAll()}
            >
              Publicar cambios pendientes ({totalPending})
            </Button>
          )}
          {writableModules.length > 0 && (
            <Button
              variant="primary"
              icon={<Plus size={15} />}
              onClick={() => openConnectDrawer()}
            >
              Conectar sitio web
            </Button>
          )}
        </div>
      </div>

      {totalPending > 0 && canFlushAny && (
        <div className="alert-banner alert-banner-warning" role="status">
          <div className="alert-banner-body row-between row-wrap gap-sm">
            <div className="stack-2xs min-w-0">
              <strong>
                {totalPending} {totalPending === 1 ? 'cambio pendiente' : 'cambios pendientes'} por
                publicar en tu sitio web
              </strong>
              <span className="text-xs text-muted">
                {summary?.earliest_pending_since
                  ? `Primer cambio registrado el ${formatDateTime(summary.earliest_pending_since)}.`
                  : 'Puedes disparar la reconstrucción ahora mismo sin esperar la ventana automática.'}
              </span>
            </div>
            <Button
              size="sm"
              variant="primary"
              icon={<Rocket size={14} />}
              isLoading={flushing}
              disabled={flushing}
              onClick={() => void flushAll()}
            >
              Publicar ahora
            </Button>
          </div>
        </div>
      )}

      {loading && !summary ? (
        <div className="card stack-md">
          <Skeleton variant="line-lg" />
          <Skeleton variant="line" />
          <Skeleton variant="line-sm" />
        </div>
      ) : visibleModules.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Webhook size={26} />}
            title="Sin módulos de publicación disponibles"
            description="No tienes módulos web activos o permisos asignados para administrar Deploy Hooks."
          />
        </div>
      ) : (
        <div className="stack-md">
          {visibleModules.map((mod) => {
            const meta = MODULE_META[mod.module];
            const Icon = meta.icon;
            return (
              <section key={mod.module} className="card stack-md">
                <div className="row-between row-wrap gap-sm">
                  <div className="row-sm min-w-0">
                    <Icon size={18} className="text-muted" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="row-xs row-wrap">
                        <h2 className="card-title">{meta.label}</h2>
                        <StatusBadge label={`${mod.hooks.length} hook(s)`} tone="gray" />
                        {mod.pending_changes_count > 0 && (
                          <StatusBadge
                            label={`${mod.pending_changes_count} pendiente${mod.pending_changes_count === 1 ? '' : 's'}`}
                            tone="amber"
                          />
                        )}
                      </div>
                      <p className="card-subtitle">{meta.description}</p>
                    </div>
                  </div>

                  <div className="row-xs row-wrap">
                    {mod.pending_changes_count > 0 && mod.canFlush && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Rocket size={13} />}
                        isLoading={flushing}
                        disabled={flushing || busyKey !== null}
                        onClick={() => void flushAll(mod.module)}
                      >
                        Publicar módulo
                      </Button>
                    )}
                    {mod.canWrite && mod.hooks.length === 0 && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Plus size={13} />}
                        onClick={() => openConnectDrawer(mod.module)}
                      >
                        Conectar
                      </Button>
                    )}
                  </div>
                </div>

                {mod.error && (
                  <div className="alert-banner alert-banner-warning" role="alert">
                    <AlertTriangle size={16} />
                    <div className="alert-banner-body text-xs">{mod.error}</div>
                  </div>
                )}

                {mod.hooks.length === 0 ? (
                  <div className="platform-empty-box text-sm text-muted">
                    <div className="row-xs">
                      <Webhook size={15} />
                      <span>Sin Deploy Hooks configurados para {meta.label}.</span>
                    </div>
                  </div>
                ) : (
                  <div className="stack-xs">
                    {mod.hooks.map((hook) => {
                      const rowBusy =
                        busyKey === `test:${mod.module}:${hook.id}` ||
                        busyKey === `flush:${mod.module}:${hook.id}` ||
                        busyKey === `del:${mod.module}:${hook.id}`;
                      return (
                        <div key={hook.id} className="platform-list-row">
                          <div className="stack-xs min-w-0">
                            <div className="row-xs row-wrap">
                              <strong className="text-sm">{hook.name}</strong>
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

                          {mod.canWrite && (
                            <div className="row-xs row-wrap">
                              {hook.pending_changes_count > 0 && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  icon={<Rocket size={13} />}
                                  isLoading={busyKey === `flush:${mod.module}:${hook.id}`}
                                  disabled={busyKey !== null || flushing}
                                  onClick={() => void handleFlushOne(mod.module, hook)}
                                >
                                  Publicar
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Pencil size={13} />}
                                disabled={busyKey !== null || flushing}
                                onClick={() => openEditDrawer(mod, hook)}
                                aria-label={`Editar ${hook.name}`}
                                title="Editar"
                              />
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Play size={13} />}
                                isLoading={busyKey === `test:${mod.module}:${hook.id}`}
                                disabled={busyKey !== null || flushing}
                                onClick={() => void handleTestHook(mod.module, hook)}
                              >
                                Probar
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Trash2 size={13} />}
                                disabled={rowBusy || busyKey !== null || flushing}
                                onClick={() => void handleDeleteHook(mod.module, hook)}
                                aria-label={`Eliminar ${hook.name}`}
                                title="Eliminar"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
