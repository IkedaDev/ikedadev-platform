import { describe, expect, it, vi } from 'vitest';
import { createIkedaClient } from '../src/index.js';
import { PREVIEW_NO_STORE_HEADERS, resolvePreview } from '../src/astro/index.js';
import type { Article, SiteSection } from '../src/index.js';

const sampleSection: SiteSection = {
  id: '550e8400-e29b-41d4-a716-446655440010',
  tenant_id: '550e8400-e29b-41d4-a716-446655440001',
  section_key: 'hero-home',
  title: 'Hero Principal',
  description: null,
  display_order: 0,
  fields_schema: [{ key: 'headline', label: 'Titular', type: 'text', required: true }],
  content: { headline: 'Bienvenidos' },
  status: 'PUBLISHED',
  is_structure_locked: true,
  published_at: '2026-12-04T10:00:00Z',
  updated_by: null,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-04T10:00:00Z',
  deleted_at: null,
};

const sampleArticle: Article = {
  id: '550e8400-e29b-41d4-a716-446655440020',
  tenant_id: '550e8400-e29b-41d4-a716-446655440001',
  category_id: null,
  tags: [],
  slug: 'guia-astro-ssr',
  title: 'Guía Astro SSR',
  excerpt: 'Resumen',
  content_json: { type: 'doc', content: [] },
  content_html: '<p>Hola</p>',
  cover_image_url: null,
  status: 'PUBLISHED',
  published_at: '2026-12-04T10:00:00Z',
  scheduled_for: null,
  author_id: null,
  author_name_snapshot: 'Equipo Ikeda',
  word_count: 120,
  reading_time_minutes: 1,
  seo: { noindex: false },
  metadata: {},
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-04T10:00:00Z',
  deleted_at: null,
};

describe('ContentModule & Astro preview', () => {
  it('fetches published sections and handles ETag / 304 Not Modified', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [sampleSection],
            timestamp: '2026-12-04T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"abc123456789012345678901"',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: {
            etag: '"abc123456789012345678901"',
            'cache-control': 'public, max-age=60, stale-while-revalidate=300',
          },
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_content_read' },
      fetch: mockFetch,
    });

    const first = await client.content.listSections();
    expect(first.notModified).toBe(false);
    if (!first.notModified) {
      expect(first.data).toHaveLength(1);
      expect(first.etag).toBe('"abc123456789012345678901"');
    }

    const second = await client.content.listSections(
      { status: 'PUBLISHED' },
      { ifNoneMatch: '"abc123456789012345678901"' },
    );
    expect(second.notModified).toBe(true);
    expect(second.etag).toBe('"abc123456789012345678901"');

    const sentHeaders = mockFetch.mock.calls[1]?.[1]?.headers as Headers;
    expect(sentHeaders.get('If-None-Match')).toBe('"abc123456789012345678901"');
  });

  it('lists published articles via POST /v1/articles/search and fetches article by slug', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [sampleArticle],
            pagination: {
              page: 1,
              limit: 10,
              total_items: 1,
              total_pages: 1,
              has_next_page: false,
              has_prev_page: false,
            },
            timestamp: '2026-12-04T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: sampleArticle,
            timestamp: '2026-12-04T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"art-etag-1"',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
            },
          },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_content_read' },
      fetch: mockFetch,
    });

    const page = await client.content.listArticles({ page: 1, limit: 10 });
    expect(page.data[0]?.slug).toBe('guia-astro-ssr');
    expect(JSON.parse(mockFetch.mock.calls[0]?.[1]?.body as string)).toEqual({
      filter: { and: [{ field: 'status', operator: 'eq', value: 'PUBLISHED' }] },
      orderBy: [{ field: 'published_at', direction: 'desc' }],
      pagination: { page: 1, limit: 10 },
    });

    const bySlug = await client.content.getArticleBySlug('guia-astro-ssr');
    expect(bySlug.notModified).toBe(false);
    if (!bySlug.notModified) {
      expect(bySlug.data.title).toBe('Guía Astro SSR');
    }
  });

  it('resolves draft preview without sending auth headers and returns Cache-Control: no-store', async () => {
    const draftArticle: Article = { ...sampleArticle, status: 'DRAFT' };
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: draftArticle,
          timestamp: '2026-12-04T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_should_not_be_sent_on_preview' },
      fetch: mockFetch,
    });

    const preview = await resolvePreview(
      client,
      new URL('https://site.example.com/preview?token=signed-hs256-jwt'),
    );

    expect(preview.article.status).toBe('DRAFT');
    expect(preview.headers).toEqual(PREVIEW_NO_STORE_HEADERS);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.ikeda.dev/content/v1/articles/preview?token=signed-hs256-jwt',
      expect.any(Object),
    );

    const sentHeaders = mockFetch.mock.calls[0]?.[1]?.headers as Headers;
    expect(sentHeaders.has('X-Api-Key')).toBe(false);
    expect(sentHeaders.has('Authorization')).toBe(false);
  });
});
