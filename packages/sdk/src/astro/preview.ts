import type { IkedaClient } from '../client.js';
import { IkedaValidationError } from '../errors.js';
import type { PreviewArticle } from '../types/content.js';
import type { RequestOptions } from '../types/core.js';

/**
 * Standard non-cacheable headers for draft preview SSR responses.
 */
export const PREVIEW_NO_STORE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store, max-age=0',
});

export interface ResolvedPreviewResult {
  article: PreviewArticle;
  headers: Record<string, string>;
}

/**
 * Extracts a preview token from a `Request`, `URL`, full URL string, query string, or raw token.
 */
export function extractPreviewToken(urlOrToken: string | URL | Request): string {
  if (urlOrToken instanceof Request) {
    const parsed = new URL(urlOrToken.url);
    const token = parsed.searchParams.get('token')?.trim();
    if (!token) {
      throw new IkedaValidationError('Missing "token" query parameter in preview request URL', {
        field: 'token',
        code: 'MISSING_PREVIEW_TOKEN',
      });
    }
    return token;
  }

  if (urlOrToken instanceof URL) {
    const token = urlOrToken.searchParams.get('token')?.trim();
    if (!token) {
      throw new IkedaValidationError('Missing "token" query parameter in preview URL', {
        field: 'token',
        code: 'MISSING_PREVIEW_TOKEN',
      });
    }
    return token;
  }

  const trimmed = urlOrToken.trim();
  if (trimmed.length === 0) {
    throw new IkedaValidationError('Preview token or URL cannot be empty', {
      field: 'token',
      code: 'MISSING_PREVIEW_TOKEN',
    });
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const parsed = new URL(trimmed);
    const token = parsed.searchParams.get('token')?.trim();
    if (!token) {
      throw new IkedaValidationError('Missing "token" query parameter in preview URL', {
        field: 'token',
        code: 'MISSING_PREVIEW_TOKEN',
      });
    }
    return token;
  }

  if (trimmed.includes('?')) {
    const queryPart = trimmed.slice(trimmed.indexOf('?') + 1);
    const params = new URLSearchParams(queryPart);
    const token = params.get('token')?.trim();
    if (!token) {
      throw new IkedaValidationError('Missing "token" query parameter in preview path', {
        field: 'token',
        code: 'MISSING_PREVIEW_TOKEN',
      });
    }
    return token;
  }

  return trimmed;
}

/**
 * Resolves a draft article preview for Astro SSR routes.
 *
 * Always bypasses any cache and returns `{ article, headers }` with
 * `Cache-Control: no-store, max-age=0` ready to attach to the Astro response.
 */
export async function resolvePreview(
  client: IkedaClient,
  urlOrToken: string | URL | Request,
  options?: Omit<RequestOptions, 'ifNoneMatch'>,
): Promise<ResolvedPreviewResult> {
  const token = extractPreviewToken(urlOrToken);
  const article = await client.content.getArticlePreview(token, options);
  return {
    article,
    headers: { ...PREVIEW_NO_STORE_HEADERS },
  };
}
