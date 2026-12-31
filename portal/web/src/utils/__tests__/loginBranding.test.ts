import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createDebouncedBrandingLookup,
  extractTenantSlugFromSearch,
  isValidHexColor,
  isValidPublicTenantSlug,
  KROPY_FALLBACK_BRANDING,
  normalizeHexTo6,
  sanitizePublicBranding,
  sanitizeStrictHttpsLogoUrl,
} from '../branding.ts';
import type { PublicBrandingResponse, TenantBranding } from '../../types/api.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Login dynamic branding utilities & debounce controller', () => {
  it('extracts and normalizes ?tenant= query parameter safely', () => {
    assert.equal(extractTenantSlugFromSearch('?tenant=Anami-Studio'), 'anami-studio');
    assert.equal(extractTenantSlugFromSearch('?foo=1&tenant=%20mi-negocio%20'), 'mi-negocio');
    assert.equal(extractTenantSlugFromSearch('?foo=1'), '');
    assert.equal(extractTenantSlugFromSearch(''), '');
  });

  it('validates slugs, hex colors (#RGB and #RRGGBB), and strictly https:// logo URLs', () => {
    assert.equal(isValidPublicTenantSlug('a'), true);
    assert.equal(isValidPublicTenantSlug('anami-studio-2026'), true);
    assert.equal(isValidPublicTenantSlug('-leading'), false);
    assert.equal(isValidPublicTenantSlug('trailing-'), false);
    assert.equal(isValidPublicTenantSlug('bad_slug'), false);
    assert.equal(isValidPublicTenantSlug('a'.repeat(64)), false);

    assert.equal(isValidHexColor('#059669'), true);
    assert.equal(isValidHexColor('#abc'), true);
    assert.equal(normalizeHexTo6('#abc'), '#aabbcc');
    assert.equal(isValidHexColor('059669'), false);
    assert.equal(isValidHexColor('#12345'), false);
    assert.equal(isValidHexColor('red; background:url(javascript:alert(1))'), false);

    assert.equal(
      sanitizeStrictHttpsLogoUrl('https://cdn.kropy.cl/logo.webp'),
      'https://cdn.kropy.cl/logo.webp',
    );
    assert.equal(sanitizeStrictHttpsLogoUrl('http://cdn.kropy.cl/logo.webp'), '');
    assert.equal(sanitizeStrictHttpsLogoUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeStrictHttpsLogoUrl('data:image/png;base64,AAA'), '');
    assert.equal(sanitizeStrictHttpsLogoUrl('/relative/logo.png'), '');

    const sanitized = sanitizePublicBranding({
      displayName: 'Barbería Norte',
      logoUrl: 'javascript:alert(1)',
      primaryColor: 'expression(1)',
      accentColor: '#369',
      themeMode: 'dark',
    });
    assert.deepEqual(sanitized, {
      displayName: 'Barbería Norte',
      logoUrl: '',
      primaryColor: KROPY_FALLBACK_BRANDING.primaryColor,
      accentColor: '#369',
      themeMode: 'dark',
    });
  });

  it('supports immediate ?tenant= load, debounces typing, aborts in-flight requests, and silently resets on 404/empty', async () => {
    const applied: TenantBranding[] = [];
    let resets = 0;
    const requestedSlugs: string[] = [];
    let abortedCount = 0;

    const lookup = createDebouncedBrandingLookup({
      delayMs: 30,
      fetchBranding: (slug, signal) => {
        requestedSlugs.push(slug);
        return new Promise<PublicBrandingResponse>((resolve, reject) => {
          signal.addEventListener('abort', () => {
            abortedCount += 1;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });

          setTimeout(() => {
            if (signal.aborted) return;
            if (slug === 'not-found') {
              reject(new Error('404'));
              return;
            }
            resolve({
              slug,
              branding: {
                displayName: `Negocio ${slug}`,
                logoUrl: 'https://cdn.kropy.cl/logo.webp',
                primaryColor: '#7c3aed',
                accentColor: '#1e1b4b',
                themeMode: 'dark',
              },
            });
          }, 25);
        });
      },
      onBranding: (b) => applied.push(b),
      onReset: () => {
        resets += 1;
      },
    });

    // 1. Immediate load (simulating ?tenant=anami on mount)
    lookup.trigger('anami', { immediate: true });
    await delay(40);
    assert.equal(requestedSlugs.length, 1);
    assert.equal(applied.length, 1);
    assert.equal(applied[0].displayName, 'Negocio anami');

    // 2. Rapid typing debounces and only fires the final slug
    lookup.trigger('bar');
    lookup.trigger('barber');
    lookup.trigger('barberia');
    await delay(75);
    assert.deepEqual(requestedSlugs, ['anami', 'barberia']);
    assert.equal(applied[1].displayName, 'Negocio barberia');

    // 3. Starting a new request while one is in-flight aborts the previous AbortController
    lookup.trigger('slow-one', { immediate: true });
    await delay(5);
    lookup.trigger('fast-two', { immediate: true });
    await delay(50);
    assert.equal(abortedCount, 1);
    assert.equal(applied[applied.length - 1].displayName, 'Negocio fast-two');

    // 4. 404 silently restores Kropy defaults without throwing
    lookup.trigger('not-found', { immediate: true });
    await delay(50);
    assert.equal(resets, 1);

    // 5. Empty input immediately restores Kropy without calling fetchBranding
    const countBeforeEmpty = requestedSlugs.length;
    lookup.trigger('   ');
    assert.equal(requestedSlugs.length, countBeforeEmpty);
    assert.equal(resets, 2);

    lookup.cancel();
  });
});
