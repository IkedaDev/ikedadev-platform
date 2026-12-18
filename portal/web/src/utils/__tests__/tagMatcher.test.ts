import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ContentTag } from '../../types/api';
import {
  filterMatchingTags,
  findExactNormalizedTag,
  normalizeTagLookup,
  slugifyTagLookup,
  upsertSortedTag,
} from '../tagMatcher';

const SAMPLE_TAGS: ContentTag[] = [
  { id: '1', tenant_id: 't1', name: 'Guías Rápidas', slug: 'guias-rapidas', created_at: '' },
  { id: '2', tenant_id: 't1', name: 'Novedades', slug: 'novedades', created_at: '' },
  { id: '3', tenant_id: 't1', name: 'Diseño UX', slug: 'diseno-ux', created_at: '' },
];

describe('tagMatcher pure helpers', () => {
  it('normalizes case, diacritics, and extra whitespace', () => {
    assert.equal(normalizeTagLookup('  Guías   Rápidas  '), 'guias rapidas');
    assert.equal(normalizeTagLookup('DISEÑO ux'), 'diseno ux');
    assert.equal(slugifyTagLookup('Guía rápida!'), 'guia-rapida');
  });

  it('detects exact duplicate by normalized name or slug before offering inline create', () => {
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, 'guias rapidas')?.id, '1');
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, '  GUÍAS   RÁPIDAS ')?.id, '1');
    // Match by slug (hyphens/punctuation collision)
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, 'guias-rapidas')?.id, '1');
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, 'diseno-ux')?.id, '3');
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, 'Tutoriales'), undefined);
    assert.equal(findExactNormalizedTag(SAMPLE_TAGS, '   '), undefined);
  });

  it('filters unselected tags ignoring case and accents', () => {
    const res = filterMatchingTags(SAMPLE_TAGS, 'rapida', []);
    assert.deepEqual(
      res.map((t) => t.id),
      ['1'],
    );

    const excludingSelected = filterMatchingTags(SAMPLE_TAGS, 'guias', ['1']);
    assert.equal(excludingSelected.length, 0);

    const allUnselected = filterMatchingTags(SAMPLE_TAGS, '', ['2']);
    assert.deepEqual(
      allUnselected.map((t) => t.id),
      ['1', '3'],
    );
  });

  it('upserts and keeps tags sorted alphabetically in Spanish without duplicates', () => {
    const added = upsertSortedTag(SAMPLE_TAGS, {
      id: '4',
      tenant_id: 't1',
      name: 'Actualizaciones',
      slug: 'actualizaciones',
      created_at: '',
    });
    assert.deepEqual(
      added.map((t) => t.name),
      ['Actualizaciones', 'Diseño UX', 'Guías Rápidas', 'Novedades'],
    );

    const dedup = upsertSortedTag(added, added[0]);
    assert.equal(dedup.length, 4);
  });
});
