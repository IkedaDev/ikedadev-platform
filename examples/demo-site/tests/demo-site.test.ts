import { createIkedaClient } from '@ikedadev/sdk';
import { getAstroSiteStatus } from '@ikedadev/sdk/astro';
import { describe, expect, it, vi } from 'vitest';
import { buildFallbackSchedule, FALLBACK_CATALOG_ITEMS, FALLBACK_GALLERIES } from '../src/lib/fallback';
import {
  buildWeeklySlotGrid,
  normalizeScheduleResponse,
  validateScheduleRange,
} from '../src/lib/schedule';
import { formatClp, sanitizeImageUrl } from '../src/lib/url';

describe('Kōan Studio Demo Site — URL, Formatting, Schedule & Suspension Logic', () => {
  it('validates image URLs safely and formats CLP prices', () => {
    expect(sanitizeImageUrl('https://cdn.example.com/a.webp')).toBe('https://cdn.example.com/a.webp');
    expect(sanitizeImageUrl('http://localhost:8087/media.png', false)).toBeNull();
    expect(sanitizeImageUrl('http://localhost:8087/media.png', true)).toBe(
      'http://localhost:8087/media.png',
    );
    expect(sanitizeImageUrl('javascript:alert(1)', true)).toBeNull();
    expect(sanitizeImageUrl('data:image/svg+xml,<svg/>', true)).toBeNull();
    expect(sanitizeImageUrl('//evil.example.com/a.png', true)).toBeNull();
    expect(sanitizeImageUrl(`https://cdn.example.com/${'a'.repeat(2050)}`, true)).toBeNull();

    expect(formatClp(45000, 'CLP')).toContain('45.000');
    expect(formatClp(45000, 'CLP')).toContain('CLP');
  });

  it('enforces max 14-day schedule range and builds zero-PII weekly slots respecting lunch breaks and busy blocks', () => {
    expect(validateScheduleRange('2026-12-20', '2026-12-19').ok).toBe(false);
    expect(validateScheduleRange('2026-12-01', '2026-12-20').ok).toBe(false);

    const range = validateScheduleRange('2026-12-14', '2026-12-16'); // Mon-Wed
    expect(range.ok).toBe(true);
    if (!range.ok) return;

    const raw = buildFallbackSchedule('2026-12-14');
    const normalized = normalizeScheduleResponse(raw, 60);

    // Zero PII: only expected top-level keys and busy block { date, start, end }
    expect(Object.keys(normalized).sort()).toEqual([
      'busyBlocks',
      'slotIntervalMinutes',
      'timezone',
      'workingHours',
    ]);
    expect(Object.keys(normalized.busyBlocks[0] ?? {}).sort()).toEqual(['date', 'end', 'start']);

    const grid = buildWeeklySlotGrid(range.days, normalized);
    expect(grid).toHaveLength(3);
    // Monday has morning (09:30-13:30 = 4 slots) + afternoon (15:00-19:30 = 4 slots) = 8 slots
    const monday = grid[0];
    expect(monday?.slots).toHaveLength(8);
    // No slot starts during lunch break (13:30-15:00)
    expect(monday?.slots.some((s) => s.start === '13:30' || s.start === '14:00')).toBe(false);
    // Busy block (14:00Z = 11:00 America/Santiago in December UTC-3) marks 10:30-11:30 & 11:30-12:30 as busy
    expect(monday?.slots.some((s) => s.status === 'busy')).toBe(true);
    expect(monday?.slots.some((s) => s.status === 'available')).toBe(true);
  });

  it('provides consistent fallback catalog and gallery data for local dev without credentials', () => {
    expect(FALLBACK_CATALOG_ITEMS.some((i) => i.item_type === 'SERVICE')).toBe(true);
    expect(FALLBACK_CATALOG_ITEMS.some((i) => i.item_type === 'PRODUCT')).toBe(true);
    expect(FALLBACK_CATALOG_ITEMS.some((i) => i.item_type === 'BUNDLE')).toBe(true);
    expect(FALLBACK_GALLERIES[0]?.items?.length).toBeGreaterThan(0);
  });

  it('detects SUSPENDED tenant state cleanly via getAstroSiteStatus on 401 Unauthorized', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ success: false, message: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const client = createIkedaClient({
      routing: { mode: 'monolith', baseUrl: 'https://api.ikeda.dev' },
      auth: { type: 'apiKey', apiKey: 'ik_demo_suspended' },
      fetch: mockFetch,
    });

    const status = await getAstroSiteStatus(client);
    expect(status.suspended).toBe(true);
    expect(status.status).toBe('SUSPENDED');
  });
});
