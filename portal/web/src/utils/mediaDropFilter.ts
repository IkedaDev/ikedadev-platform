import { ALLOWED_IMAGE_MIMES, isBlockedSvgFile } from './mediaProcessor';

/**
 * Checks whether a DragEvent `dataTransfer.types` list contains real OS files
 * (ignoring text, links, or internal DOM drags).
 */
export function hasTransferFiles(types?: Iterable<string> | ArrayLike<string> | null): boolean {
  if (!types) return false;
  const list = Array.from(types);
  return list.includes('Files');
}

export interface FilterDroppedFilesOptions {
  multiple: boolean;
  maxFiles?: number;
  disabled?: boolean;
  isUploading?: boolean;
  allowedMimes?: readonly string[];
}

export interface RejectedDroppedFile {
  fileName: string;
  reason: string;
}

export interface FilteredDroppedFilesResult {
  accepted: File[];
  rejected: RejectedDroppedFile[];
  ignoredExtraCount: number;
  blockedReason: 'disabled' | 'uploading' | 'limit_reached' | null;
}

/**
 * Pure filtering & quota-bounding helper for dropped/selected image files.
 */
export function filterDroppedFiles(
  rawFiles: readonly File[],
  options: FilterDroppedFilesOptions,
): FilteredDroppedFilesResult {
  if (options.disabled) {
    return {
      accepted: [],
      rejected: [],
      ignoredExtraCount: 0,
      blockedReason: 'disabled',
    };
  }
  if (options.isUploading) {
    return {
      accepted: [],
      rejected: [],
      ignoredExtraCount: 0,
      blockedReason: 'uploading',
    };
  }

  const maxSlots = options.multiple
    ? options.maxFiles !== undefined
      ? Math.max(0, options.maxFiles)
      : Number.POSITIVE_INFINITY
    : 1;

  if (maxSlots === 0) {
    return {
      accepted: [],
      rejected: [],
      ignoredExtraCount: rawFiles.length,
      blockedReason: 'limit_reached',
    };
  }

  const allowed = options.allowedMimes ?? ALLOWED_IMAGE_MIMES;
  const accepted: File[] = [];
  const rejected: RejectedDroppedFile[] = [];
  let ignoredExtraCount = 0;

  for (const file of rawFiles) {
    if (isBlockedSvgFile(file)) {
      rejected.push({
        fileName: file.name,
        reason: `${file.name}: los archivos SVG no están permitidos por seguridad.`,
      });
      continue;
    }

    const mime = file.type.trim().toLowerCase();
    if (!allowed.includes(mime)) {
      rejected.push({
        fileName: file.name,
        reason: `${file.name}: formato no permitido (solo WebP, JPEG, PNG o AVIF).`,
      });
      continue;
    }

    if (accepted.length >= maxSlots) {
      ignoredExtraCount += 1;
      continue;
    }

    accepted.push(file);
  }

  return {
    accepted,
    rejected,
    ignoredExtraCount,
    blockedReason: null,
  };
}
