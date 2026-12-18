import { describe, expect, it, vi } from 'vitest';
import {
  IkedaValidationError,
  createIkedaClient,
  criteria,
  type CatalogItem,
  type Tenant,
} from '../src/index.js';

const ITEM_ID_1 = '550e8400-e29b-41d4-a716-446655440100';
const ITEM_ID_2 = '550e8400-e29b-41d4-a716-446655440200';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440001';

const sampleServiceItem: CatalogItem = {
  id: ITEM_ID_1,
  tenant_id: TENANT_ID,
  category_id: null,
  sku: 'SRV-01',
  name: 'Sesión de Masaje',
  description: 'Masaje de relajación 60 min',
  image_url: 'https://cdn.example.com/masaje.webp',
  gallery_urls: [],
  base_price: 35000,
  currency: 'CLP',
  tax_rate_bps: 1900,
  tax_included: true,
  item_type: 'SERVICE',
  duration_minutes: 60,
  buffer_minutes: 15,
  is_active: true,
  metadata: { featured: true },
  option_schema: [],
  variants: [],
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-04T10:00:00Z',
  deleted_at: null,
};

describe('CatalogModule & IdentityModule', () => {
  it('fetches catalog categories, searches items, gets by ID, and performs batch lookup', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: '550e8400-e29b-41d4-a716-446655440300',
                tenant_id: TENANT_ID,
                parent_id: null,
                name: 'Servicios',
                slug: 'servicios',
                description: null,
                display_order: 0,
                is_active: true,
                created_at: '2026-12-01T10:00:00Z',
                updated_at: '2026-12-01T10:00:00Z',
                deleted_at: null,
              },
            ],
            timestamp: '2026-12-04T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [sampleServiceItem],
            pagination: {
              page: 1,
              limit: 20,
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
            data: sampleServiceItem,
            timestamp: '2026-12-04T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [sampleServiceItem],
            timestamp: '2026-12-04T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_catalog_read' },
      fetch: mockFetch,
    });

    const categories = await client.catalog.listCategories();
    expect(categories[0]?.slug).toBe('servicios');

    const search = await client.catalog.searchItems(
      criteria().eq('is_active', true).eq('item_type', 'SERVICE'),
    );
    expect(search.data[0]?.item_type).toBe('SERVICE');
    if (search.data[0]?.item_type === 'SERVICE') {
      expect(search.data[0].duration_minutes).toBe(60);
    }

    const item = await client.catalog.getItemById(ITEM_ID_1);
    expect(item.id).toBe(ITEM_ID_1);

    const batch = await client.catalog.getItemsBatch([ITEM_ID_1, ITEM_ID_2]);
    expect(batch).toHaveLength(1);
    expect(JSON.parse(mockFetch.mock.calls[3]?.[1]?.body as string)).toEqual({
      ids: [ITEM_ID_1, ITEM_ID_2],
    });
  });

  it('short-circuits empty batch and rejects >100 IDs before network call', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_catalog_read' },
      fetch: mockFetch,
    });

    const empty = await client.catalog.getItemsBatch([]);
    expect(empty).toEqual([]);

    const tooMany = Array.from({ length: 101 }, () => ITEM_ID_1);
    await expect(client.catalog.getItemsBatch(tooMany)).rejects.toThrow(IkedaValidationError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fetches tenant and projects white-label branding from GET /v1/tenants/{id}', async () => {
    const tenantPayload: Tenant = {
      id: TENANT_ID,
      slug: 'anami-studio',
      name: 'Anami Studio',
      status: 'ACTIVE',
      config: {
        branding: {
          displayName: 'Anami',
          primaryColor: '#059669',
          themeMode: 'light',
        },
        locale: {
          currency: 'CLP',
          timezone: 'America/Santiago',
          language: 'es',
        },
      },
      created_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-04T10:00:00Z',
      deleted_at: null,
    };

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: tenantPayload,
          timestamp: '2026-12-04T12:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'bearer', token: 'jwt-tenant-token' },
      fetch: mockFetch,
    });

    const branding = await client.identity.getTenantBranding(TENANT_ID);
    expect(branding).toEqual({
      tenantId: TENANT_ID,
      slug: 'anami-studio',
      name: 'Anami Studio',
      branding: {
        displayName: 'Anami',
        primaryColor: '#059669',
        themeMode: 'light',
      },
      locale: {
        currency: 'CLP',
        timezone: 'America/Santiago',
        language: 'es',
      },
    });
    expect(mockFetch).toHaveBeenCalledWith(
      `https://api.ikeda.dev/identity/v1/tenants/${TENANT_ID}`,
      expect.any(Object),
    );
  });

  it('deserializes structured multi-axis variants, supports variant_attributes.* criteria, and tolerates legacy payloads', async () => {
    const structuredProduct: CatalogItem = {
      id: ITEM_ID_2,
      tenant_id: TENANT_ID,
      category_id: null,
      sku: 'POL-BASE',
      name: 'Polera Algodón Premium',
      description: 'Polera 100% algodón peinado',
      image_url: 'https://cdn.example.com/polera-negra.webp',
      gallery_urls: [],
      base_price: 16990,
      currency: 'CLP',
      tax_rate_bps: 1900,
      tax_included: true,
      item_type: 'PRODUCT',
      unit_of_measure: 'UNIT',
      track_inventory: false,
      is_active: true,
      metadata: {},
      option_schema: [
        { key: 'color', label: 'Color', values: ['Negro', 'Blanco'] },
        { key: 'talla', label: 'Talla', values: ['S', 'M', 'L'] },
      ],
      variants: [
        {
          id: '550e8400-e29b-41d4-a716-446655440901',
          tenant_id: TENANT_ID,
          item_id: ITEM_ID_2,
          name: 'Negro / M',
          sku: 'POL-NEG-M',
          price_override: null,
          duration_override: null,
          attributes: { color: 'Negro', talla: 'M' },
          image_url: 'https://cdn.example.com/polera-negra.webp',
          display_order: 0,
          is_active: true,
          created_at: '2026-12-17T10:00:00Z',
          updated_at: '2026-12-17T10:00:00Z',
          deleted_at: null,
        },
        {
          id: '550e8400-e29b-41d4-a716-446655440902',
          tenant_id: TENANT_ID,
          item_id: ITEM_ID_2,
          name: 'Blanco / L',
          sku: 'POL-BLA-L',
          price_override: 18990,
          duration_override: null,
          attributes: { color: 'Blanco', talla: 'L' },
          image_url: 'https://cdn.example.com/polera-blanca.webp',
          display_order: 1,
          is_active: true,
          created_at: '2026-12-17T10:00:00Z',
          updated_at: '2026-12-17T10:00:00Z',
          deleted_at: null,
        },
      ],
      created_at: '2026-12-17T10:00:00Z',
      updated_at: '2026-12-17T10:00:00Z',
      deleted_at: null,
    };

    const legacyItemWithoutStructuredFields = {
      id: ITEM_ID_1,
      tenant_id: TENANT_ID,
      category_id: null,
      sku: 'LEGACY-01',
      name: 'Producto Legacy',
      description: null,
      image_url: null,
      gallery_urls: [],
      base_price: 9990,
      currency: 'CLP',
      tax_rate_bps: 1900,
      tax_included: true,
      item_type: 'PRODUCT',
      unit_of_measure: 'UNIT',
      track_inventory: false,
      is_active: true,
      metadata: {},
      variants: [
        {
          id: '550e8400-e29b-41d4-a716-446655440999',
          tenant_id: TENANT_ID,
          item_id: ITEM_ID_1,
          name: 'Única',
          sku: null,
          price_override: null,
          duration_override: null,
          is_active: true,
          created_at: '2026-12-01T10:00:00Z',
          updated_at: '2026-12-01T10:00:00Z',
          deleted_at: null,
        },
      ],
      created_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
      deleted_at: null,
    };

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [structuredProduct],
            pagination: {
              page: 1,
              limit: 20,
              total_items: 1,
              total_pages: 1,
              has_next_page: false,
              has_prev_page: false,
            },
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: legacyItemWithoutStructuredFields,
            timestamp: '2026-12-17T12:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_catalog_read' },
      fetch: mockFetch,
    });

    const filtered = await client.catalog.searchItems(
      criteria()
        .eq('item_type', 'PRODUCT')
        .eq('variant_attributes.color', 'Negro')
        .in('variant_attributes.talla', ['S', 'M']),
    );
    expect(filtered.data[0]?.option_schema).toHaveLength(2);
    expect(filtered.data[0]?.variants[0]?.attributes).toEqual({ color: 'Negro', talla: 'M' });
    expect(filtered.data[0]?.variants[1]?.price_override).toBe(18990);
    expect(filtered.data[0]?.variants[1]?.image_url).toBe('https://cdn.example.com/polera-blanca.webp');

    const sentCriteria = JSON.parse(mockFetch.mock.calls[0]?.[1]?.body as string);
    expect(sentCriteria.filter.and).toContainEqual({
      field: 'variant_attributes.color',
      operator: 'eq',
      value: 'Negro',
    });

    const legacy = await client.catalog.getItemById(ITEM_ID_1);
    expect(legacy.name).toBe('Producto Legacy');
    expect(legacy.variants[0]?.name).toBe('Única');
  });
});
