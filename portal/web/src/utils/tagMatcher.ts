import type { ContentTag } from '../types/api';

/**
 * Normalizes a tag query or name for accent- and case-insensitive matching:
 * trims, decomposes NFD diacritics, lowercases, and collapses whitespace.
 */
export function normalizeTagLookup(raw: string): string {
  return raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Computes a URL-friendly slug candidate matching backend `normalize_slug` behavior
 * (used for anti-duplicate lookup and 409 Conflict recovery against `tag.slug`).
 */
export function slugifyTagLookup(raw: string): string {
  return normalizeTagLookup(raw)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

/**
 * Finds an existing tag matching `query` either by normalized name or normalized slug.
 */
export function findExactNormalizedTag(
  tags: readonly ContentTag[],
  query: string,
): ContentTag | undefined {
  const norm = normalizeTagLookup(query);
  if (!norm) return undefined;
  const slugCandidate = slugifyTagLookup(query);

  return tags.find((tag) => {
    if (normalizeTagLookup(tag.name) === norm) return true;
    if (slugCandidate && tag.slug.trim().toLowerCase() === slugCandidate) return true;
    return false;
  });
}

/**
 * Filters unselected tags matching `query` (accent- and case-insensitive across name and slug).
 */
export function filterMatchingTags(
  tags: readonly ContentTag[],
  query: string,
  selectedIds: readonly string[],
): ContentTag[] {
  const selectedSet = new Set(selectedIds);
  const norm = normalizeTagLookup(query);
  const slugCandidate = slugifyTagLookup(query);

  return tags.filter((tag) => {
    if (selectedSet.has(tag.id)) return false;
    if (!norm) return true;
    const normName = normalizeTagLookup(tag.name);
    if (normName.includes(norm)) return true;
    if (slugCandidate && tag.slug.toLowerCase().includes(slugCandidate)) return true;
    return false;
  });
}

/**
 * Inserts or updates a tag into a sorted list without duplicates.
 */
export function upsertSortedTag(tags: readonly ContentTag[], incoming: ContentTag): ContentTag[] {
  const next = tags.some((t) => t.id === incoming.id)
    ? tags.map((t) => (t.id === incoming.id ? incoming : t))
    : [...tags, incoming];
  return [...next].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
}
