import { describe, expect, it, vi } from 'vitest';
import {
  formatOfferDiscountLabel,
  isOfferScheduleActiveAt,
  LruEtagCache,
} from '../src/astro/index.js';
import {
  createIkedaClient,
  IkedaApiError,
  IkedaValidationError,
  isModuleDisabledError,
  type OfferSchedule,
  type PublicActiveOffer,
} from '../src/index.js';

const OFFER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';
const REDEMPTION_ID = '33333333-3333-4333-8333-333333333333';

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
}

const samplePublicOffer: PublicActiveOffer = {
  id: OFFER_ID,
  name: 'Happy Hour Martes-Jueves',
  description: '15% de descuento en horario valle',
  discount_type: 'PERCENTAGE_BPS',
  discount_value: 1500,
  max_discount_amount: 10000,
  currency: 'CLP',
  starts_at: '2026-01-01T00:00:00Z',
  ends_at: null,
  min_subtotal_amount: 0,
  conditions_version: 1,
  conditions: {
    schedule: {
      timezone: 'America/Santiago',
      windows: [{ days: [2, 3, 4], start: '10:00', end: '14:00' }],
    },
  },
  priority: 10,
  is_stackable: false,
  targets: [{ id: '44444444-4444-4444-8444-444444444444', scope_type: 'ALL', target_id: null }],
  updated_at: '2026-12-01T00:00:00Z',
};

describe('OffersModule', () => {
  it('supports monolith routing, ETag/304 conditional caching, and onModuleDisabled fallback', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { success: true, data: [samplePublicOffer], timestamp: '2026-12-22T00:00:00Z' },
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              ETag: '"etag-offers-v1"',
              'Cache-Control': 'private, max-age=60',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { ETag: '"etag-offers-v1"', 'Cache-Control': 'private, max-age=60' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            code: 'MODULE_DISABLED',
            message: "Module 'offers' is disabled for this tenant",
            data: null,
            timestamp: '2026-12-22T00:00:00Z',
          },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            code: 'MODULE_DISABLED',
            message: "Module 'offers' is disabled for this tenant",
            data: null,
            timestamp: '2026-12-22T00:00:00Z',
          },
          { status: 403 },
        ),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.kropy.cl' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test_offers_key' },
      retry: false,
      fetch: fetchMock,
    });

    const first = await client.offers.getActiveOffers();
    expect(first.notModified).toBe(false);
    if (!first.notModified) {
      expect(first.data).toHaveLength(1);
      expect(first.data[0]?.name).toBe('Happy Hour Martes-Jueves');
    }
    expect(first.etag).toBe('"etag-offers-v1"');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.kropy.cl/offers/v1/offers/active');

    const second = await client.offers.getActiveOffers({ etag: first.etag });
    expect(second.notModified).toBe(true);
    const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(secondHeaders.get('If-None-Match')).toBe('"etag-offers-v1"');

    // Default behavior throws IkedaApiError recognized by isModuleDisabledError
    await expect(client.offers.getActiveOffers()).rejects.toSatisfy(
      (err: unknown) => err instanceof IkedaApiError && isModuleDisabledError(err),
    );

    // Graceful degradation for Astro SSG
    const degraded = await client.offers.getActiveOffers({ onModuleDisabled: 'return-empty' });
    expect(degraded.notModified).toBe(false);
    expect(degraded.moduleDisabled).toBe(true);
    expect(degraded.data).toEqual([]);
  });

  it('supports microservices routing, evaluate, mandatory Idempotency-Key on redeem, and reverseRedemption', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            currency: 'CLP',
            subtotal: 20000,
            discount_total: 3000,
            final_total: 17000,
            evaluated_at: '2026-12-22T15:00:00Z',
            schedule_at: '2026-12-22T15:00:00Z',
            coupon_status: 'APPLIED',
            applied_offers: [
              {
                offer_id: OFFER_ID,
                offer_type: 'COUPON',
                name: 'Bienvenida',
                code: 'WELCOME15',
                discount_type: 'PERCENTAGE_BPS',
                discount_value: 1500,
                discount_amount: 3000,
                priority: 10,
                is_stackable: false,
              },
            ],
            lines: [
              {
                line_index: 0,
                item_id: ITEM_ID,
                variant_id: null,
                category_id: null,
                unit_price: 20000,
                quantity: 1,
                line_subtotal: 20000,
                discount_amount: 3000,
                applied_offer_id: OFFER_ID,
                final_line_total: 17000,
                applied_offers: [],
              },
            ],
          },
          timestamp: '2026-12-22T15:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            replayed: false,
            redemptions: [
              {
                id: REDEMPTION_ID,
                tenant_id: '55555555-5555-4555-8555-555555555555',
                offer_id: OFFER_ID,
                idempotency_key: 'checkout-123',
                client_id: null,
                reference_type: 'ORDER',
                reference_id: null,
                currency: 'CLP',
                discount_amount_snapshot: 3000,
                subtotal_snapshot: 20000,
                coupon_code_snapshot: 'WELCOME15',
                evaluated_at: '2026-12-22T15:00:00Z',
                schedule_at: null,
                conditions_snapshot: {},
                status: 'APPLIED',
                reversed_at: null,
                metadata: {},
                created_at: '2026-12-22T15:00:00Z',
              },
            ],
          },
          timestamp: '2026-12-22T15:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            id: REDEMPTION_ID,
            tenant_id: '55555555-5555-4555-8555-555555555555',
            offer_id: OFFER_ID,
            idempotency_key: 'checkout-123',
            client_id: null,
            reference_type: 'ORDER',
            reference_id: null,
            currency: 'CLP',
            discount_amount_snapshot: 3000,
            subtotal_snapshot: 20000,
            coupon_code_snapshot: 'WELCOME15',
            evaluated_at: '2026-12-22T15:00:00Z',
            schedule_at: null,
            conditions_snapshot: {},
            status: 'REVERSED',
            reversed_at: '2026-12-22T15:05:00Z',
            metadata: {},
            created_at: '2026-12-22T15:00:00Z',
          },
          timestamp: '2026-12-22T15:05:00Z',
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'microservices', urls: { offers: 'https://offers.internal:8090' } },
      auth: { type: 'bearer', token: 'jwt-token' },
      retry: false,
      fetch: fetchMock,
    });

    // Reject empty lines before network call
    await expect(client.offers.evaluate({ lines: [] })).rejects.toBeInstanceOf(
      IkedaValidationError,
    );

    const evalRes = await client.offers.evaluate({
      lines: [{ item_id: ITEM_ID, unit_price: 20000, quantity: 1, currency: 'CLP' }],
      coupon_code: 'WELCOME15',
    });
    expect(evalRes.discount_total).toBe(3000);
    expect(evalRes.coupon_status).toBe('APPLIED');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://offers.internal:8090/v1/offers/evaluate');

    // Reject blank idempotencyKey and empty lines on redeem
    await expect(
      client.offers.redeem(
        {
          lines: [{ item_id: ITEM_ID, unit_price: 20000, quantity: 1, currency: 'CLP' }],
          reference_type: 'ORDER',
        },
        { idempotencyKey: '   ' },
      ),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    await expect(
      client.offers.redeem({ lines: [], reference_type: 'ORDER' }, { idempotencyKey: 'k-1' }),
    ).rejects.toBeInstanceOf(IkedaValidationError);

    const redeemRes = await client.offers.redeem(
      {
        lines: [{ item_id: ITEM_ID, unit_price: 20000, quantity: 1, currency: 'CLP' }],
        coupon_code: 'WELCOME15',
        reference_type: 'ORDER',
      },
      { idempotencyKey: '  checkout-123  ' },
    );
    expect(redeemRes.replayed).toBe(false);
    expect(redeemRes.redemptions[0]?.id).toBe(REDEMPTION_ID);
    const redeemHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(redeemHeaders.get('Idempotency-Key')).toBe('checkout-123');

    // Reject invalid UUID on reverseRedemption
    await expect(client.offers.reverseRedemption('not-a-uuid')).rejects.toBeInstanceOf(
      IkedaValidationError,
    );

    const revRes = await client.offers.reverseRedemption(REDEMPTION_ID);
    expect(revRes.status).toBe('REVERSED');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      `https://offers.internal:8090/v1/offers/redemptions/${REDEMPTION_ID}/reverse`,
    );
  });

  it('caches active offers in LruEtagCache with 304 revalidation', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { success: true, data: [samplePublicOffer], timestamp: '2026-12-22T00:00:00Z' },
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              ETag: '"etag-cache-1"',
              'Cache-Control': 'private, max-age=60',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { ETag: '"etag-cache-1"', 'Cache-Control': 'private, max-age=60' },
        }),
      );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.kropy.cl' },
      auth: { type: 'apiKey', apiKey: 'ik_live_cache_test' },
      retry: false,
      fetch: fetchMock,
    });
    const cache = new LruEtagCache();

    const first = await cache.getActiveOffers(client);
    expect(first.fromCache).toBe(false);
    expect(first.data).toHaveLength(1);

    const second = await cache.getActiveOffers(client, { forceRevalidate: true });
    expect(second.fromCache).toBe(true);
    expect(second.revalidated).toBe(true);
    expect(second.data).toHaveLength(1);
  });

  it('forwards expected_discount_total / expected_final_total on redeem and surfaces 409 OFFER_PRICE_CHANGED', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          code: 'OFFER_PRICE_CHANGED',
          message:
            'Offer pricing changed since quote evaluation; please re-evaluate the cart before payment',
          data: {
            expected_discount_total: 3000,
            actual_discount_total: 0,
            expected_final_total: 17000,
            actual_final_total: 20000,
            subtotal: 20000,
            currency: 'CLP',
          },
          timestamp: '2026-12-22T15:00:00Z',
        },
        { status: 409 },
      ),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.kropy.cl' },
      auth: { type: 'apiKey', apiKey: 'ik_live_test_offers_drift' },
      retry: false,
      fetch: fetchMock,
    });

    await expect(
      client.offers.redeem(
        {
          lines: [{ item_id: ITEM_ID, unit_price: 20000, quantity: 1, currency: 'CLP' }],
          reference_type: 'ORDER',
          expected_discount_total: 3000,
          expected_final_total: 17000,
        },
        { idempotencyKey: 'checkout-drift-1' },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof IkedaApiError &&
        err.status === 409 &&
        err.code === 'OFFER_PRICE_CHANGED',
    );

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    expect(sentBody.expected_discount_total).toBe(3000);
    expect(sentBody.expected_final_total).toBe(17000);
  });
});

describe('Astro Offers Helpers', () => {
  it('evaluates isOfferScheduleActiveAt deterministically across America/Santiago, 24:00, and invalid TZ', () => {
    expect(isOfferScheduleActiveAt(undefined)).toBe(true);
    expect(isOfferScheduleActiveAt(null)).toBe(true);

    const happyHour: OfferSchedule = {
      timezone: 'America/Santiago',
      windows: [
        { days: [2, 3, 4], start: '10:00', end: '14:00' },
        { days: [5], start: '22:00', end: '24:00' },
      ],
    };

    // Tue 2026-12-22 10:00 Chile summer (UTC-3) == 13:00 UTC -> active
    expect(isOfferScheduleActiveAt(happyHour, new Date('2026-12-22T13:00:00Z'))).toBe(true);
    // Tue 2026-12-22 14:00 Chile summer (UTC-3) == 17:00 UTC -> exclusive end -> inactive
    expect(isOfferScheduleActiveAt(happyHour, new Date('2026-12-22T17:00:00Z'))).toBe(false);
    // Fri 2026-12-25 23:59 Chile summer (UTC-3) == 2026-12-26T02:59:00Z -> covered by 24:00
    expect(isOfferScheduleActiveAt(happyHour, new Date('2026-12-26T02:59:00Z'))).toBe(true);

    // Invalid IANA timezone fails closed without throwing
    expect(
      isOfferScheduleActiveAt({
        timezone: 'Mars/Olympus',
        windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '24:00' }],
      }),
    ).toBe(false);
  });

  it('formats PERCENTAGE_BPS and FIXED_AMOUNT minor units accurately (CLP vs USD)', () => {
    expect(
      formatOfferDiscountLabel(
        {
          discount_type: 'PERCENTAGE_BPS',
          discount_value: 1500,
          currency: 'CLP',
          max_discount_amount: null,
        },
        'es-CL',
      ),
    ).toBe('15%');

    expect(
      formatOfferDiscountLabel(
        {
          discount_type: 'PERCENTAGE_BPS',
          discount_value: 1250,
          currency: 'USD',
          max_discount_amount: null,
        },
        'en-US',
      ),
    ).toBe('12.5%');

    const clpLabel = formatOfferDiscountLabel(
      {
        discount_type: 'FIXED_AMOUNT',
        discount_value: 5000,
        currency: 'CLP',
        max_discount_amount: null,
      },
      'es-CL',
    );
    expect(clpLabel).toContain('5.000');

    const usdLabel = formatOfferDiscountLabel(
      {
        discount_type: 'FIXED_AMOUNT',
        discount_value: 500,
        currency: 'USD',
        max_discount_amount: null,
      },
      'en-US',
    );
    expect(usdLabel).toBe('$5.00');
  });
});
