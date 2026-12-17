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

const GALLERY_WEBHOOK_EVENTS = [
  'gallery.published',
  'gallery.updated',
  'gallery.unpublished',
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
  const galleryEnabled = settings.features.gallery === true;

  const availableEvents = useMemo(() => {
    const events: string[] = [];
    if (blogEnabled) {
      events.push(...BLOG_WEBHOOK_EVENTS);
    }
    if (siteSectionsEnabled) {
      events.push(...SECTION_WEBHOOK_EVENTS);
    }
    if (galleryEnabled) {
      events.push(...GALLERY_WEBHOOK_EVENTS);
    }
    return events;
  }, [blogEnabled, siteSectionsEnabled, galleryEnabled]);

  const activeNames: string[] = [];
  if (blogEnabled) activeNames.push('artículos del Blog');
  if (siteSectionsEnabled) activeNames.push('secciones de Mi Sitio Web');
  if (galleryEnabled) activeNames.push('galerías fotográficas');

  const subtitle =
    activeNames.length > 0
      ? `Notifica a Cloudflare Pages, Vercel o Netlify cuando cambian ${activeNames.join(', ')}.`
      : 'Notifica a Cloudflare Pages, Vercel o Netlify cuando cambia el contenido publicado.';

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
