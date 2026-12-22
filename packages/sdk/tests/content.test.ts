import { describe, expect, it, vi } from 'vitest';
import {
  createIkedaClient,
  IkedaApiError,
  isModuleDisabledError,
  type Article,
  type Gallery,
  type SiteSection,
  type SiteSettings,
} from '../src/index.js';
import {
  galleriesLoader,
  LruEtagCache,
  PREVIEW_NO_STORE_HEADERS,
  resolvePreview,
} from '../src/astro/index.js';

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

  it('fetches published galleries, supports includeItems, bySlug and ETag / 304 Not Modified', async () => {
    const sampleGallery: Gallery = {
      id: '550e8400-e29b-41d4-a716-446655440030',
      tenant_id: '550e8400-e29b-41d4-a716-446655440001',
      slug: 'eventos-2026',
      title: 'Eventos 2026',
      description: 'Cobertura fotográfica',
      cover_image_url: 'https://cdn.example.com/cover.webp',
      status: 'PUBLISHED',
      display_order: 0,
      event_date: null,
      category: null,
      tags: [],
      location: null,
      credit: null,
      is_featured: false,
      seo: { noindex: false },
      metadata: {},
      published_at: '2026-12-17T10:00:00Z',
      updated_by: null,
      created_at: '2026-12-17T09:00:00Z',
      updated_at: '2026-12-17T10:00:00Z',
      deleted_at: null,
      items_count: 1,
      items: [
        {
          id: '550e8400-e29b-41d4-a716-446655440031',
          tenant_id: '550e8400-e29b-41d4-a716-446655440001',
          gallery_id: '550e8400-e29b-41d4-a716-446655440030',
          title: 'Apertura',
          caption: 'Escenario principal',
          image_url: 'https://cdn.example.com/photo-1.webp',
          alt_text: 'Escenario principal iluminado',
          display_order: 0,
          metadata: {},
          created_at: '2026-12-17T09:10:00Z',
          updated_at: '2026-12-17T09:10:00Z',
          deleted_at: null,
        },
      ],
    };

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [sampleGallery],
            timestamp: '2026-12-17T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"gal-etag-list-1"',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: {
            etag: '"gal-etag-list-1"',
            'cache-control': 'public, max-age=60, stale-while-revalidate=300',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: sampleGallery,
            timestamp: '2026-12-17T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"gal-etag-slug-1"',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
            },
          },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_gallery_read' },
      fetch: mockFetch,
    });

    const list = await client.content.getGalleries({ status: 'PUBLISHED', includeItems: true });
    expect(list.notModified).toBe(false);
    expect(list.moduleDisabled).toBeUndefined();
    if (!list.notModified) {
      expect(list.data).toHaveLength(1);
      expect(list.data[0]?.slug).toBe('eventos-2026');
      expect(list.data[0]?.items).toHaveLength(1);
      expect(list.etag).toBe('"gal-etag-list-1"');
    }
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      'https://api.ikeda.dev/content/v1/galleries?status=PUBLISHED&include_items=true',
    );

    const list304 = await client.content.getGalleries(
      { status: 'PUBLISHED', includeItems: true },
      { ifNoneMatch: '"gal-etag-list-1"' },
    );
    expect(list304.notModified).toBe(true);
    expect(list304.etag).toBe('"gal-etag-list-1"');

    const bySlug = await client.content.getGalleryBySlug('eventos-2026');
    expect(bySlug.notModified).toBe(false);
    if (!bySlug.notModified) {
      expect(bySlug.data?.title).toBe('Eventos 2026');
      expect(bySlug.etag).toBe('"gal-etag-slug-1"');
    }
  });

  it('gracefully degrades on 403 MODULE_DISABLED, supports onModuleDisabled="throw", and always rethrows 401 Unauthorized', async () => {
    const moduleDisabledResponse = () =>
      new Response(
        JSON.stringify({
          success: false,
          message: 'Module gallery is disabled',
          data: { code: 'MODULE_DISABLED' },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      );

    const unauthorizedResponse = () =>
      new Response(
        JSON.stringify({
          success: false,
          message: 'Invalid or expired API key',
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(moduleDisabledResponse())
      .mockResolvedValueOnce(moduleDisabledResponse())
      .mockResolvedValueOnce(moduleDisabledResponse())
      .mockResolvedValueOnce(unauthorizedResponse())
      .mockResolvedValueOnce(unauthorizedResponse());

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_gallery_read' },
      fetch: mockFetch,
    });

    // 1. Default graceful degradation for getGalleries -> empty array + moduleDisabled: true
    const listRes = await client.content.getGalleries();
    expect(listRes.notModified).toBe(false);
    expect(listRes.moduleDisabled).toBe(true);
    if (!listRes.notModified) {
      expect(listRes.data).toEqual([]);
    }

    // 2. Default graceful degradation for getGalleryBySlug -> null + moduleDisabled: true
    const slugRes = await client.content.getGalleryBySlug('eventos-2026');
    expect(slugRes.notModified).toBe(false);
    expect(slugRes.moduleDisabled).toBe(true);
    if (!slugRes.notModified) {
      expect(slugRes.data).toBeNull();
    }

    // 3. Explicit onModuleDisabled: 'throw' throws IkedaApiError matched by isModuleDisabledError
    let caught: unknown;
    try {
      await client.content.getGalleries(undefined, { onModuleDisabled: 'throw' });
    } catch (err) {
      caught = err;
    }
    expect(isModuleDisabledError(caught)).toBe(true);
    expect(caught).toBeInstanceOf(IkedaApiError);

    // 4. 401 Unauthorized (suspended tenant) is ALWAYS rethrown
    await expect(client.content.getGalleries()).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    await expect(client.content.getGalleryBySlug('eventos-2026')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('galleriesLoader clears store on 403 MODULE_DISABLED and rethrows 401, while LruEtagCache never caches 403/401', async () => {
    const storeMap = new Map<string, Record<string, unknown>>();
    storeMap.set('stale-gallery', { slug: 'stale-gallery' });

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            message: 'Module gallery is disabled',
            data: { code: 'MODULE_DISABLED' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            message: 'Module gallery is disabled',
            data: { code: 'MODULE_DISABLED' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            message: 'Unauthorized',
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_gallery_read' },
      fetch: mockFetch,
    });

    const loader = galleriesLoader({ client });
    await loader.load({
      store: {
        clear: () => storeMap.clear(),
        set: (entry) => {
          storeMap.set(entry.id, entry.data);
          return true;
        },
      },
    });
    // Store was cleared cleanly without throwing
    expect(storeMap.size).toBe(0);

    // LruEtagCache must NEVER cache 403 MODULE_DISABLED or 401 Unauthorized
    const cache = new LruEtagCache({ maxEntries: 50, defaultTtlMs: 60_000 });
    const cachedDisabled = await cache.getGalleries(client);
    expect(cachedDisabled.moduleDisabled).toBe(true);
    expect(cachedDisabled.data).toEqual([]);
    expect(cache.size).toBe(0);

    await expect(cache.getGalleries(client)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(cache.size).toBe(0);
  });

  it('forwards gallery filter params (category, tag, featured, year) and exposes enhanced metadata fields', async () => {
    const enhancedGallery = {
      id: '33333333-3333-4333-8333-333333333333',
      tenant_id: '11111111-1111-4111-8111-111111111111',
      slug: 'acto-fiestas-patrias-2026',
      title: 'Acto Fiestas Patrias 2026',
      description: 'Celebración escolar',
      cover_image_url: 'https://cdn.ikeda.dev/portada.jpg',
      status: 'PUBLISHED',
      display_order: 0,
      event_date: '2026-09-18',
      category: 'Actos Escolares',
      tags: ['2026', 'fiestas-patrias'],
      location: 'Gimnasio Central',
      credit: 'Estudio Luz',
      is_featured: true,
      seo: {
        meta_title: 'Acto Fiestas Patrias 2026',
        meta_description: 'Galería fotográfica del acto escolar.',
        og_image_url: 'https://cdn.ikeda.dev/og.jpg',
        noindex: false,
      },
      metadata: {},
      published_at: '2026-09-19T10:00:00Z',
      updated_by: null,
      created_at: '2026-09-18T10:00:00Z',
      updated_at: '2026-09-19T10:00:00Z',
      deleted_at: null,
      items_count: 1,
      items: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          tenant_id: '11111111-1111-4111-8111-111111111111',
          gallery_id: '33333333-3333-4333-8333-333333333333',
          title: 'Baile Nacional',
          caption: 'Presentación de 4° Medio',
          image_url: 'https://cdn.ikeda.dev/foto-1.jpg',
          alt_text: 'Estudiantes bailando cueca',
          display_order: 0,
          metadata: { credit: 'Estudio Luz', location: 'Escenario Principal' },
          created_at: '2026-09-18T10:00:00Z',
          updated_at: '2026-09-18T10:00:00Z',
          deleted_at: null,
        },
      ],
    };

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [enhancedGallery],
          timestamp: '2026-12-17T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json', etag: '"gal-enh-1"' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_gallery_read' },
      fetch: mockFetch,
    });

    const res = await client.content.getGalleries({
      status: 'PUBLISHED',
      category: 'Actos Escolares',
      tag: 'fiestas-patrias',
      featured: true,
      year: 2026,
      includeItems: true,
    });

    expect(res.notModified).toBe(false);
    if (!res.notModified) {
      expect(res.data).toHaveLength(1);
      expect(res.data[0]?.credit).toBe('Estudio Luz');
      expect(res.data[0]?.is_featured).toBe(true);
      expect(res.data[0]?.event_date).toBe('2026-09-18');
      expect(res.data[0]?.items?.[0]?.metadata.credit).toBe('Estudio Luz');
    }

    const calledUrl = String(mockFetch.mock.calls[0]?.[0] ?? '');
    expect(calledUrl).toContain('status=PUBLISHED');
    expect(calledUrl).toContain('category=Actos+Escolares');
    expect(calledUrl).toContain('tag=fiestas-patrias');
    expect(calledUrl).toContain('featured=true');
    expect(calledUrl).toContain('year=2026');
    expect(calledUrl).toContain('include_items=true');
  });

  it('fetches template site_settings with ETag / 304 Not Modified and propagates 403 MODULE_DISABLED', async () => {
    const sampleSettings: SiteSettings<{ primary_color: string; theme_mode: string }> = {
      tenant_id: '550e8400-e29b-41d4-a716-446655440001',
      template_id: 'barber-modern',
      schema_version: 1,
      settings_schema: [
        {
          key: 'primary_color',
          label: 'Color primario',
          type: 'color',
          group: 'Colores',
          default: '#1a73e8',
        },
        {
          key: 'theme_mode',
          label: 'Tema',
          type: 'select',
          group: 'Apariencia',
          default: 'light',
          options: [
            { value: 'light', label: 'Claro' },
            { value: 'dark', label: 'Oscuro' },
          ],
        },
      ],
      values: { primary_color: '#0f172a', theme_mode: 'dark' },
      updated_by: null,
      created_at: '2026-12-18T10:00:00Z',
      updated_at: '2026-12-18T11:00:00Z',
    };

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: sampleSettings,
            timestamp: '2026-12-18T12:00:00Z',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              etag: '"site-settings-etag-1"',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: {
            etag: '"site-settings-etag-1"',
            'cache-control': 'public, max-age=60, stale-while-revalidate=300',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            message: 'Module site_sections is disabled for this tenant',
            data: { code: 'MODULE_DISABLED' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_content_read' },
      fetch: mockFetch,
    });

    const first = await client.content.getSiteSettings<{
      primary_color: string;
      theme_mode: string;
    }>();
    expect(first.notModified).toBe(false);
    if (!first.notModified) {
      expect(first.data.template_id).toBe('barber-modern');
      expect(first.data.values.primary_color).toBe('#0f172a');
      expect(first.etag).toBe('"site-settings-etag-1"');
    }
    expect(mockFetch.mock.calls[0]?.[0]).toBe('https://api.ikeda.dev/content/v1/site-settings');

    const second = await client.content.getSiteSettings({ ifNoneMatch: '"site-settings-etag-1"' });
    expect(second.notModified).toBe(true);
    expect(second.etag).toBe('"site-settings-etag-1"');

    await expect(client.content.getSiteSettings()).rejects.toSatisfy(
      (err: unknown) => err instanceof IkedaApiError && isModuleDisabledError(err),
    );
  });

  it('preserves textarea field type and optional UX/SEO metadata (placeholder, help_text, max_length, media_context)', async () => {
    const seoSettings: SiteSettings<{
      seo_default_title: string;
      seo_default_description: string;
      seo_og_image: string | null;
      seo_robots_noindex: boolean;
    }> = {
      tenant_id: '550e8400-e29b-41d4-a716-446655440001',
      template_id: 'corporate-seo',
      schema_version: 2,
      settings_schema: [
        {
          key: 'seo_default_title',
          label: 'Título SEO predeterminado',
          type: 'text',
          group: 'SEO',
          placeholder: 'Mi Empresa — Servicios Profesionales',
          help_text: 'Recomendado: 50–60 caracteres',
          max_length: 60,
        },
        {
          key: 'seo_default_description',
          label: 'Descripción SEO',
          type: 'textarea',
          group: 'SEO',
          placeholder: 'Describe brevemente tu negocio',
          help_text: 'Recomendado: 120–155 caracteres para Google',
          max_length: 160,
        },
        {
          key: 'seo_og_image',
          label: 'Imagen OpenGraph',
          type: 'image',
          group: 'SEO',
          help_text: 'Imagen 1200x630px para redes sociales',
          media_context: 'content',
        },
        {
          key: 'seo_robots_noindex',
          label: 'Ocultar en buscadores',
          type: 'boolean',
          group: 'SEO',
          default: false,
        },
      ],
      values: {
        seo_default_title: 'Mi Empresa',
        seo_default_description: 'Soluciones profesionales a medida.',
        seo_og_image: null,
        seo_robots_noindex: false,
      },
      updated_by: null,
      created_at: '2026-12-22T10:00:00Z',
      updated_at: '2026-12-22T10:05:00Z',
    };

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: seoSettings,
          timestamp: '2026-12-22T10:10:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_content_read' },
      fetch: mockFetch,
    });

    const res = await client.content.getSiteSettings<{
      seo_default_title: string;
      seo_default_description: string;
      seo_og_image: string | null;
      seo_robots_noindex: boolean;
    }>();

    expect(res.notModified).toBe(false);
    if (!res.notModified) {
      const descField = res.data.settings_schema.find((f) => f.key === 'seo_default_description');
      const ogField = res.data.settings_schema.find((f) => f.key === 'seo_og_image');
      expect(descField?.type).toBe('textarea');
      expect(descField?.placeholder).toBe('Describe brevemente tu negocio');
      expect(descField?.help_text).toBe('Recomendado: 120–155 caracteres para Google');
      expect(descField?.max_length).toBe(160);
      expect(ogField?.media_context).toBe('content');
      expect(res.data.values.seo_og_image).toBeNull();
    }
  });
});
