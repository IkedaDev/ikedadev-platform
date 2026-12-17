import { bffClient } from '../api/bffClient';
import type { MediaAsset, MediaContext } from '../types/api';
import { prepareFileForUpload, type PreparedMediaFile } from './mediaProcessor';

export {
  filterDroppedFiles,
  hasTransferFiles,
  type FilterDroppedFilesOptions,
  type FilteredDroppedFilesResult,
  type RejectedDroppedFile,
} from './mediaDropFilter';

export type MediaUploadStage = 'optimizing' | 'uploading';

export interface UploadPreparedMediaOptions {
  maxFileSizeBytes?: number;
  onStageChange?: (stage: MediaUploadStage) => void;
}

export interface UploadedMediaResult {
  asset: MediaAsset;
  prepared: PreparedMediaFile;
  savedBytes: number;
}

/**
 * Single DRY pipeline for all media uploads in `portal/web`:
 * `prepareFileForUpload` -> `presign` -> `PUT` -> `confirm` (with width/height).
 */
export async function uploadPreparedMediaFile(
  file: File,
  context: MediaContext,
  options?: UploadPreparedMediaOptions,
): Promise<UploadedMediaResult> {
  options?.onStageChange?.('optimizing');
  const prepared = await prepareFileForUpload(file, context, {
    maxFileSizeBytes: options?.maxFileSizeBytes,
  });

  options?.onStageChange?.('uploading');
  const presigned = await bffClient.presignMediaUpload({
    file_name: prepared.file.name,
    mime_type: prepared.file.type,
    size_bytes: prepared.file.size,
    context,
  });

  const uploadRes = await fetch(presigned.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': prepared.file.type },
    body: prepared.file,
  });
  if (!uploadRes.ok) {
    throw new Error(`${file.name}: error al subir archivo al almacenamiento (${uploadRes.status}).`);
  }

  const asset = await bffClient.confirmMediaUpload({
    asset_id: presigned.asset_id,
    alt_text: file.name.replace(/\.[^.]+$/, ''),
    width: prepared.width,
    height: prepared.height,
  });

  const savedBytes = prepared.wasProcessed
    ? Math.max(0, prepared.originalSizeBytes - prepared.processedSizeBytes)
    : 0;

  return { asset, prepared, savedBytes };
}
