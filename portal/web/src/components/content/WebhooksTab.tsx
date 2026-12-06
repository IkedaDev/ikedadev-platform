import { useMemo } from 'react';
import { bffClient } from '../../api/bffClient';
import { useTheme } from '../../context/ThemeProvider';
import type { PublishWebhook } from '../../types/api';
import { DeployHooksPanel } from '../shared/DeployHooksPanel';

export interface WebhooksTabProps {
  webhooks: PublishWebhook[];
  loading: boolean;
  canWrite?: boolean;
  onRefresh: () => void;
}

const BLOG_WEBHOOK_EVENTS = [
  'article.published',
  'article.updated',
  'article.unpublished',
] as const;

const SECTION_WEBHOOK_EVENTS = [
  'section.published',
  'section.updated',
  'section.unpublished',
] as const;

export function WebhooksTab({
  webhooks,
  loading,
  canWrite = true,
  onRefresh,
}: WebhooksTabProps) {
  const { settings } = useTheme();
  const blogEnabled = settings.features.blog !== false;
  const siteSectionsEnabled = settings.features.site_sections !== false;

  const availableEvents = useMemo(() => {
    const events: string[] = [];
    if (blogEnabled) {
      events.push(...BLOG_WEBHOOK_EVENTS);
    }
    if (siteSectionsEnabled) {
      events.push(...SECTION_WEBHOOK_EVENTS);
    }
    return events;
  }, [blogEnabled, siteSectionsEnabled]);

  const subtitle =
    blogEnabled && siteSectionsEnabled
      ? 'Notifica a Cloudflare Pages, Vercel o Netlify cuando cambian artículos o secciones del sitio.'
      : blogEnabled
        ? 'Notifica a Cloudflare Pages, Vercel o Netlify cuando se publican o actualizan artículos del Blog.'
        : 'Notifica a Cloudflare Pages, Vercel o Netlify cuando se publican o actualizan secciones de Mi Sitio Web.';

  return (
    <DeployHooksPanel
      title="Deploy Hooks (SSG)"
      subtitle={subtitle}
      scopeLabel="de contenido"
      availableEvents={availableEvents}
      webhooks={webhooks}
      loading={loading}
      canWrite={canWrite}
      onRefresh={onRefresh}
      onCreate={(payload) => bffClient.createContentWebhook(payload)}
      onUpdate={(id, payload) => bffClient.updateContentWebhook(id, payload)}
      onDelete={(id) => bffClient.deleteContentWebhook(id)}
      onTest={(id) => bffClient.testContentWebhook(id)}
      onFlushAll={() => bffClient.flushContentWebhooks()}
      onFlushOne={(id) => bffClient.flushContentWebhook(id)}
    />
  );
}
