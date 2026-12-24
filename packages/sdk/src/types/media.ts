/**
 * Media asset context (`services/media-api`).
 */
export type MediaContext = 'general' | 'branding' | 'catalog' | 'content' | 'avatars';

/**
 * Media asset upload status (`services/media-api`).
 */
export type MediaStatus = 'PENDING' | 'READY';

/**
 * Media asset kind (`services/media-api`).
 */
export type AssetKind = 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'VIDEO';

/**
 * Media asset visibility (`services/media-api`).
 */
export type MediaVisibility = 'PUBLIC' | 'PRIVATE';

/**
 * Multi-tenant media asset (`services/media-api`).
 */
export interface MediaAsset {
  id: string;
  tenant_id: string;
  storage_provider: string;
  context: MediaContext;
  asset_kind: AssetKind;
  visibility: MediaVisibility;
  status: MediaStatus;
  file_name: string;
  storage_key: string;
  public_url: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string | null;
  metadata: Record<string, unknown>;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ListMediaParams {
  context?: MediaContext;
  page?: number;
  pageSize?: number;
}
