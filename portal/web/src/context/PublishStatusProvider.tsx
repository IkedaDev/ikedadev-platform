import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { bffClient } from '../api/bffClient';
import { canAccessSection, isSuspendedBillingOnly } from '../auth/permissions';
import type {
  AuthUser,
  BffHealth,
  FlushPublishHooksResult,
  PublishHookModule,
  PublishHooksSummaryResponse,
  TenantFeatures,
  ViewAsSessionState,
} from '../types/api';
import { useToast } from '../ui';

export interface PublishStatusContextValue {
  summary: PublishHooksSummaryResponse | null;
  totalPending: number;
  canFlushAny: boolean;
  loading: boolean;
  flushing: boolean;
  refreshSummary: (opts?: { silent?: boolean }) => Promise<void>;
  notifyContentMutated: () => void;
  flushAll: (module?: PublishHookModule) => Promise<FlushPublishHooksResult | null>;
}

const PublishStatusContext = createContext<PublishStatusContextValue>({
  summary: null,
  totalPending: 0,
  canFlushAny: false,
  loading: false,
  flushing: false,
  refreshSummary: async () => {},
  notifyContentMutated: () => {},
  flushAll: async () => null,
});

export interface PublishStatusProviderProps {
  user: AuthUser | null;
  viewAs: ViewAsSessionState | null;
  features: TenantFeatures;
  health: BffHealth | null;
  settingsLoading: boolean;
  children: ReactNode;
}

/**
 * Zero-polling publish status store.
 * - Loads `GET /api/publish-hooks/summary` ONCE per authenticated session/tenant/viewAs context.
 * - Never runs `setInterval` or periodic polling (preserves Neon scale-to-zero & cluster resources).
 * - Refreshes strictly on-demand (debounced 400ms) when operational views call `notifyContentMutated()`.
 * - Resets immediately when `user.id`, `user.tenant_id`, `viewAs`, or suspended state changes.
 */
export function PublishStatusProvider({
  user,
  viewAs,
  features,
  health,
  settingsLoading,
  children,
}: PublishStatusProviderProps) {
  const { toast } = useToast();
  const [summary, setSummary] = useState<PublishHooksSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [flushing, setFlushing] = useState(false);

  const debounceTimerRef = useRef<number | null>(null);
  const sessionKeyRef = useRef<string>('');

  const suspended = isSuspendedBillingOnly(user);
  const eligible =
    Boolean(user) &&
    !suspended &&
    !settingsLoading &&
    canAccessSection(user, 'publishing', features, health);

  const sessionKey = user
    ? `${user.id}:${user.tenant_id ?? ''}:${viewAs?.targetUser.id ?? 'self'}:${suspended ? 'susp' : 'ok'}`
    : '';

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const refreshSummary = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!eligible) {
        setSummary(null);
        return;
      }
      const keyAtStart = sessionKey;
      if (!opts?.silent) setLoading(true);
      try {
        const data = await bffClient.getPublishHooksSummary();
        if (sessionKeyRef.current === keyAtStart) {
          setSummary(data);
        }
      } catch {
        // Silent failure: never disrupt main workspace
      } finally {
        if (!opts?.silent && sessionKeyRef.current === keyAtStart) {
          setLoading(false);
        }
      }
    },
    [eligible, sessionKey],
  );

  // Reset state immediately on session / tenant / viewAs change, then fetch ONCE if eligible
  useEffect(() => {
    sessionKeyRef.current = sessionKey;
    clearDebounce();
    setSummary(null);
    if (eligible) {
      void refreshSummary();
    }
    return () => {
      clearDebounce();
    };
  }, [sessionKey, eligible, refreshSummary, clearDebounce]);

  const notifyContentMutated = useCallback(() => {
    if (!eligible) return;
    clearDebounce();
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void refreshSummary({ silent: true });
    }, 400);
  }, [eligible, clearDebounce, refreshSummary]);

  const flushAll = useCallback(
    async (module?: PublishHookModule): Promise<FlushPublishHooksResult | null> => {
      if (!eligible || flushing || viewAs?.active) return null;
      setFlushing(true);
      try {
        const res = await bffClient.flushPublishHooks(module);
        const failed = res.results.filter((r) => !r.ok).length;
        if (failed > 0) {
          toast.warning(
            `Se enviaron ${res.total_flushed} publicación(es), pero ${failed} módulo(s) devolvieron error.`,
          );
        } else if (res.total_flushed === 0) {
          toast.info('Los cambios pendientes ya habían sido publicados.');
        } else {
          toast.success('Publicación enviada correctamente a tu sitio web.');
        }
        await refreshSummary({ silent: true });
        return res;
      } catch {
        return null;
      } finally {
        setFlushing(false);
      }
    },
    [eligible, flushing, viewAs?.active, toast, refreshSummary],
  );

  const totalPending = summary?.total_pending_changes ?? 0;
  const canFlushAny = useMemo(() => {
    if (!summary || viewAs?.active) return false;
    return Object.values(summary.modules).some((m) => m.enabled && m.canFlush);
  }, [summary, viewAs?.active]);

  const value = useMemo<PublishStatusContextValue>(
    () => ({
      summary,
      totalPending,
      canFlushAny,
      loading,
      flushing,
      refreshSummary,
      notifyContentMutated,
      flushAll,
    }),
    [
      summary,
      totalPending,
      canFlushAny,
      loading,
      flushing,
      refreshSummary,
      notifyContentMutated,
      flushAll,
    ],
  );

  return <PublishStatusContext.Provider value={value}>{children}</PublishStatusContext.Provider>;
}

export function usePublishStatus(): PublishStatusContextValue {
  return useContext(PublishStatusContext);
}
