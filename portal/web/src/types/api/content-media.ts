export type ArticleStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';

export interface ArticleSeo {
  meta_title?: string | null;
  meta_description?: string | null;
  canonical_url?: string | null;
  og_image_url?: string | null;
  noindex?: boolean;
}

export interface ContentCategory {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface ContentTag {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  created_at: string;
}

export interface Article {
  id: string;
  tenant_id: string;
  category_id: string | null;
  category?: ContentCategory | null;
  tags: ContentTag[];
  slug: string;
  title: string;
  excerpt: string | null;
  content_json: Record<string, unknown>;
  content_html: string;
  cover_image_url: string | null;
  status: ArticleStatus;
  published_at: string | null;
  scheduled_for: string | null;
  author_id: string | null;
  author_name_snapshot: string | null;
  word_count: number;
  reading_time_minutes: number;
  seo: ArticleSeo;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ArticleRevision {
  id: string;
  article_id: string;
  version_number: number;
  title: string;
  content_json: Record<string, unknown>;
  content_html: string;
  edited_by: string | null;
  created_at: string;
}

export interface PreviewTokenResponse {
  token: string;
  expires_at: string;
  preview_path: string;
}

export type MediaContext = 'general' | 'branding' | 'catalog' | 'content' | 'avatars';
export type MediaStatus = 'PENDING' | 'READY';
export type MediaAssetKind = 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'VIDEO';
export type MediaVisibility = 'PUBLIC' | 'PRIVATE';

export interface MediaAsset {
  id: string;
  tenant_id: string;
  storage_provider: string;
  context: MediaContext;
  asset_kind: MediaAssetKind;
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
}

export interface PresignedUpload {
  asset_id: string;
  storage_provider: string;
  context: MediaContext;
  asset_kind: MediaAssetKind;
  visibility: MediaVisibility;
  storage_key: string;
  upload_url: string;
  public_url: string;
  expires_in_secs: number;
}

export interface MediaQuotaUsage {
  used_bytes: number;
  max_bytes: number;
  available_bytes: number;
  max_file_size_bytes: number;
  asset_count: number;
  usage_percent: number;
}

export type SectionStatus = 'DRAFT' | 'PUBLISHED';

export type GalleryStatus = 'DRAFT' | 'PUBLISHED';

export type GallerySeo = ArticleSeo;

export interface GalleryItemMetadata {
  credit?: string;
  location?: string;
  [key: string]: unknown;
}

export interface GalleryItem {
  id: string;
  tenant_id: string;
  gallery_id: string;
  title: string | null;
  caption: string | null;
  image_url: string;
  alt_text: string | null;
  display_order: number;
  metadata: GalleryItemMetadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Gallery {
  id: string;
  tenant_id: string;
  slug: string;
  title: string;
  description: string | null;
  cover_image_url: string | null;
  status: GalleryStatus;
  display_order: number;
  event_date: string | null;
  category: string | null;
  tags: string[];
  location: string | null;
  credit: string | null;
  is_featured: boolean;
  seo: GallerySeo;
  metadata: Record<string, unknown>;
  published_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  items_count: number;
  items?: GalleryItem[];
}

export type SectionFieldType =
  | 'text'
  | 'textarea'
  | 'richtext'
  | 'image'
  | 'url'
  | 'email'
  | 'phone'
  | 'boolean'
  | 'number'
  | 'repeater';

export interface SectionFieldDefinition {
  key: string;
  label: string;
  type: SectionFieldType;
  required?: boolean;
  placeholder?: string | null;
  help_text?: string | null;
  fields?: SectionFieldDefinition[] | null;
}

export interface SiteSection {
  id: string;
  tenant_id: string;
  section_key: string;
  title: string;
  description: string | null;
  display_order: number;
  fields_schema: SectionFieldDefinition[];
  content: Record<string, unknown>;
  status: SectionStatus;
  is_structure_locked: boolean;
  published_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type SectionImportMode = 'CREATE_ONLY' | 'SYNC_SCHEMA';

export interface SiteSectionBlueprintItem {
  section_key: string;
  title: string;
  description?: string | null;
  display_order?: number;
  fields_schema: SectionFieldDefinition[];
  content?: Record<string, unknown> | null;
  status?: SectionStatus;
  is_structure_locked?: boolean;
}

export type SiteSettingFieldType =
  | 'color'
  | 'select'
  | 'boolean'
  | 'text'
  | 'textarea'
  | 'number'
  | 'image'
  | 'url';

export type SiteSettingMediaContext = 'branding' | 'content' | 'general';

export interface SiteSettingOption {
  value: string;
  label: string;
}

export interface SiteSettingFieldDefinition {
  key: string;
  label: string;
  type: SiteSettingFieldType;
  group?: string;
  default?: unknown;
  placeholder?: string;
  help_text?: string;
  options?: SiteSettingOption[];
  min?: number;
  max?: number;
  max_length?: number;
  media_context?: SiteSettingMediaContext;
}

export interface SiteSettings {
  tenant_id: string;
  template_id: string | null;
  schema_version: number;
  settings_schema: SiteSettingFieldDefinition[];
  values: Record<string, unknown>;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface SiteSettingsBlueprint {
  template_id: string;
  schema_version?: number;
  schema: SiteSettingFieldDefinition[];
  values?: Record<string, unknown> | null;
}

export interface SiteSectionBlueprint {
  schema_version: 1;
  template?: string;
  exported_at: string;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint | null;
}

export interface ImportSectionsPayload {
  schema_version: number;
  template?: string;
  mode: SectionImportMode;
  include_content: boolean;
  overwrite_existing_content: boolean;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint | null;
}

export interface ImportSectionsResult {
  created: number;
  updated: number;
  skipped: number;
  section_keys: string[];
}
