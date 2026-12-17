import type { MediaContext } from '../types/api';

export const DEFAULT_MAX_MEDIA_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB

export const ALLOWED_IMAGE_MIMES = [
  'image/webp',
  'image/jpeg',
  'image/png',
  'image/avif',
] as const;

export interface ImageContextPolicy {
  maxDimension: number;
  quality: number;
}

export interface PreparedMediaFile {
  file: File;
  width: number | null;
  height: number | null;
  originalSizeBytes: number;
  processedSizeBytes: number;
  wasProcessed: boolean;
}

export interface PrepareMediaOptions {
  maxFileSizeBytes?: number;
}

type MediaFileProcessor = (
  file: File,
  context: MediaContext,
  maxFileSizeBytes: number,
) => Promise<PreparedMediaFile>;

/** Returns max dimension and WebP quality policy for a given `MediaContext`. */
export function getImagePolicyForContext(context: MediaContext): ImageContextPolicy {
  switch (context) {
    case 'avatars':
      return { maxDimension: 512, quality: 0.82 };
    case 'branding':
      return { maxDimension: 1024, quality: 0.85 };
    case 'catalog':
    case 'content':
    case 'general':
    default:
      return { maxDimension: 1920, quality: 0.82 };
  }
}

/**
 * Computes target dimensions preserving aspect ratio without ever upscaling smaller images.
 */
export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const safeMax = Math.max(1, Math.round(maxDimension));

  if (safeW <= safeMax && safeH <= safeMax) {
    return { width: safeW, height: safeH };
  }

  if (safeW >= safeH) {
    const scale = safeMax / safeW;
    return {
      width: safeMax,
      height: Math.max(1, Math.round(safeH * scale)),
    };
  }

  const scale = safeMax / safeH;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: safeMax,
  };
}

/** Maps a supported raster image MIME type to its canonical file extension. */
export function extensionForMime(mimeType: string): string | null {
  switch (mimeType.trim().toLowerCase()) {
    case 'image/webp':
      return 'webp';
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/avif':
      return 'avif';
    default:
      return null;
  }
}

/** Detects SVG files early by MIME type or file extension (strictly blocked for XSS safety). */
export function isBlockedSvgFile(file: Pick<File, 'type' | 'name'>): boolean {
  const mime = file.type.trim().toLowerCase();
  if (mime === 'image/svg+xml' || mime === 'image/svg') {
    return true;
  }
  return /\.svgz?$/i.test(file.name.trim());
}

/**
 * Produces a sanitized filename preserving the base name and applying the target extension.
 */
export function buildSanitizedFileName(originalName: string, targetExtension: string): string {
  const leaf = originalName.split(/[/\\]/).pop()?.trim() ?? '';
  const withoutExt = leaf.replace(/\.[^.]+$/, '');
  const cleaned = withoutExt
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 200);

  const base = cleaned || 'imagen';
  const ext = targetExtension.replace(/^\.+/, '').toLowerCase() || 'webp';
  return `${base}.${ext}`;
}

/** Formats byte counts into a concise human-readable Spanish string. */
export function formatMediaBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function decodeImageBitmap(file: File): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('createImageBitmap unavailable');
  }
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(file);
  }
}

async function renderBitmapToBlob(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const offscreen = new OffscreenCanvas(width, height);
      const ctx = offscreen.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        return await offscreen.convertToBlob({ type: 'image/webp', quality });
      }
    } catch {
      // Fallback to HTMLCanvasElement below
    }
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    return new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/webp', quality);
    });
  }

  return null;
}

const processImageFile: MediaFileProcessor = async (file, context, maxFileSizeBytes) => {
  const normalizedMime = file.type.trim().toLowerCase();
  if (!(ALLOWED_IMAGE_MIMES as readonly string[]).includes(normalizedMime)) {
    throw new Error(
      `${file.name}: formato no permitido (solo WebP, JPEG, PNG o AVIF).`,
    );
  }

  const policy = getImagePolicyForContext(context);
  let bitmap: ImageBitmap | null = null;

  try {
    bitmap = await decodeImageBitmap(file);
    const { width, height } = computeTargetDimensions(
      bitmap.width,
      bitmap.height,
      policy.maxDimension,
    );

    const blob = await renderBitmapToBlob(bitmap, width, height, policy.quality);
    if (!blob || blob.size === 0) {
      return fallbackToOriginal(file, maxFileSizeBytes, bitmap.width, bitmap.height);
    }

    // Inspect the actual MIME type emitted by the browser (e.g., if it fell back to image/png)
    const actualMime = blob.type.trim().toLowerCase();
    const actualExt = extensionForMime(actualMime);
    if (!actualExt) {
      return fallbackToOriginal(file, maxFileSizeBytes, bitmap.width, bitmap.height);
    }

    if (blob.size > maxFileSizeBytes) {
      throw new Error(
        `${file.name}: supera el límite de ${formatMediaBytes(maxFileSizeBytes)} incluso tras optimizar.`,
      );
    }

    const processedName = buildSanitizedFileName(file.name, actualExt);
    const processedFile = new File([blob], processedName, {
      type: actualMime,
      lastModified: file.lastModified,
    });

    return {
      file: processedFile,
      width,
      height,
      originalSizeBytes: file.size,
      processedSizeBytes: processedFile.size,
      wasProcessed: true,
    };
  } catch (err) {
    // Re-throw explicit size/validation errors; otherwise safely fall back to original file
    if (err instanceof Error && err.message.startsWith(`${file.name}:`)) {
      throw err;
    }
    return fallbackToOriginal(file, maxFileSizeBytes, null, null);
  } finally {
    bitmap?.close();
  }
};

function fallbackToOriginal(
  file: File,
  maxFileSizeBytes: number,
  width: number | null,
  height: number | null,
): PreparedMediaFile {
  if (file.size > maxFileSizeBytes) {
    throw new Error(
      `${file.name}: supera el límite máximo permitido de ${formatMediaBytes(maxFileSizeBytes)}.`,
    );
  }
  return {
    file,
    width,
    height,
    originalSizeBytes: file.size,
    processedSizeBytes: file.size,
    wasProcessed: false,
  };
}

/**
 * Default passthrough processor for future non-image asset families (`DOCUMENT`, `AUDIO`, `VIDEO`).
 */
const passthroughProcessor: MediaFileProcessor = async (file, _context, maxFileSizeBytes) => {
  return fallbackToOriginal(file, maxFileSizeBytes, null, null);
};

/**
 * Extensible processor registry keyed by MIME family prefix (e.g. `image`).
 */
const PROCESSOR_REGISTRY: Record<string, MediaFileProcessor> = {
  image: processImageFile,
};

/**
 * Resolves which processor family handles a given MIME type.
 */
export function resolveProcessorFamily(mimeType: string): 'image' | 'passthrough' {
  const family = mimeType.trim().toLowerCase().split('/')[0] ?? '';
  return family in PROCESSOR_REGISTRY ? (family as 'image') : 'passthrough';
}

/**
 * Prepares a `File` before calling `POST /api/media/presign`:
 * - Blocks `image/svg+xml` immediately.
 * - Optimizes raster images (EXIF orientation preserved, metadata stripped, resized without upscale, WebP encoded).
 * - Preserves non-image files via `passthrough` for future asset kinds.
 */
export async function prepareFileForUpload(
  file: File,
  context: MediaContext,
  options?: PrepareMediaOptions,
): Promise<PreparedMediaFile> {
  if (isBlockedSvgFile(file)) {
    throw new Error(
      `${file.name}: los archivos SVG no están permitidos por seguridad. Usa WebP, PNG, JPEG o AVIF.`,
    );
  }

  const maxFileSizeBytes = options?.maxFileSizeBytes ?? DEFAULT_MAX_MEDIA_FILE_BYTES;
  const family = resolveProcessorFamily(file.type);
  const processor = PROCESSOR_REGISTRY[family] ?? passthroughProcessor;
  return processor(file, context, maxFileSizeBytes);
}
