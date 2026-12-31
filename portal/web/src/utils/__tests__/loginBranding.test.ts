import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractTenantSlugFromSearch,
  isTenantAmbiguityError,
  isValidHexColor,
  isValidPublicTenantSlug,
  KROPY_FALLBACK_BRANDING,
  loadPublicBrandingOnce,
  normalizeHexTo6,
  sanitizePublicBranding,
  sanitizeStrictHttpsLogoUrl,
} from '../branding.ts';
import type { PublicBrandingResponse, TenantBranding } from '../../types/api.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Login white-label branding utilities & mount loader', () => {
  it('extracts and normalizes ?tenant= query parameter safely', () => {
    assert.equal(extractTenantSlugFromSearch('?tenant=Anami-Studio'), 'anami-studio');
    assert.equal(extractTenantSlugFromSearch('?foo=1&tenant=%20mi-negocio%20'), 'mi-negocio');
    assert.equal(extractTenantSlugFromSearch('?foo=1'), '');
    assert.equal(extractTenantSlugFromSearch(''), '');
  });

  it('validates slugs, hex colors (#RGB and #RRGGBB), strictly https:// logos, and ambiguity errors', () => {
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

    assert.equal(isTenantAmbiguityError(409, 'TENANT_SELECTION_REQUIRED'), true);
    assert.equal(isTenantAmbiguityError(401, 'UNAUTHORIZED'), false);
    assert.equal(isTenantAmbiguityError(409, 'CONFLICT'), false);
  });

  it('loads branding once on mount for valid ?tenant=, silently resets on invalid/404, and aborts on unmount', async () => {
    const applied: TenantBranding[] = [];
    let resets = 0;
    const requestedSlugs: string[] = [];
    let abortedCount = 0;

    const fetchBranding = (slug: string, signal: AbortSignal) => {
      requestedSlugs.push(slug);
      return new Promise<PublicBrandingResponse>((resolve, reject) => {
        let settled = false;
        signal.addEventListener('abort', () => {
          if (settled) return;
          settled = true;
          abortedCount += 1;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });

        setTimeout(() => {
          if (settled || signal.aborted) return;
          settled = true;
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
        }, 20);
      });
    };

    // 1. Valid ?tenant= loads once and applies sanitized branding
    const cancel1 = loadPublicBrandingOnce({
      rawSlug: 'anami-studio',
      fetchBranding,
      onBranding: (b) => applied.push(b),
      onReset: () => {
        resets += 1;
      },
    });
    await delay(40);
    cancel1();
    assert.deepEqual(requestedSlugs, ['anami-studio']);
    assert.equal(applied.length, 1);
    assert.equal(applied[0].displayName, 'Negocio anami-studio');
    assert.equal(resets, 0);

    // 2. Invalid slug resets silently without calling fetchBranding
    const cancel2 = loadPublicBrandingOnce({
      rawSlug: '../bad_slug!',
      fetchBranding,
      onBranding: (b) => applied.push(b),
      onReset: () => {
        resets += 1;
      },
    });
    cancel2();
    assert.deepEqual(requestedSlugs, ['anami-studio']);
    assert.equal(resets, 1);

    // 3. 404 or network error resets silently to Kropy
    const cancel3 = loadPublicBrandingOnce({
      rawSlug: 'not-found',
      fetchBranding,
      onBranding: (b) => applied.push(b),
      onReset: () => {
        resets += 1;
      },
    });
    await delay(40);
    cancel3();
    assert.equal(resets, 2);

    // 4. Unmounting mid-flight aborts the AbortController without resetting or applying stale data
    const resetsBeforeAbort = resets;
    const appliedBeforeAbort = applied.length;
    const cancel4 = loadPublicBrandingOnce({
      rawSlug: 'slow-tenant',
      fetchBranding,
      onBranding: (b) => applied.push(b),
      onReset: () => {
        resets += 1;
      },
    });
    await delay(5);
    cancel4();
    await delay(30);
    assert.equal(abortedCount, 1);
    assert.equal(resets, resetsBeforeAbort);
    assert.equal(applied.length, appliedBeforeAbort);
  });
});
