/**
 * Publication lifecycle status for a dynamic website section (`services/content-api/src/domain/models/section.rs`).
 */
export type SectionStatus = 'DRAFT' | 'PUBLISHED';

/**
 * Supported schema-driven field types for `site_sections.fields_schema`.
 */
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

/**
 * Definition of a single configurable field inside `fields_schema`.
 */
export interface SectionFieldDefinition {
  key: string;
  label: string;
  type: SectionFieldType;
  required: boolean;
  placeholder?: string;
  help_text?: string;
  fields?: SectionFieldDefinition[];
}

/**
 * Multi-tenant dynamic website section (`site_sections`).
 */
export interface SiteSection<TContent extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  tenant_id: string;
  section_key: string;
  title: string;
  description: string | null;
  display_order: number;
  fields_schema: SectionFieldDefinition[];
  content: TContent;
  status: SectionStatus;
  is_structure_locked: boolean;
  published_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Current supported schema version for portable Site Section JSON blueprints.
 */
export const SITE_SECTION_BLUEPRINT_SCHEMA_VERSION = 1 as const;

/**
 * Merge strategy for `POST /v1/sections/import`.
 */
export type SectionImportMode = 'CREATE_ONLY' | 'SYNC_SCHEMA';

/**
 * Portable, tenant-agnostic definition of a single dynamic section inside a JSON blueprint.
 */
export interface SiteSectionBlueprintItem<
  TContent extends Record<string, unknown> = Record<string, unknown>,
> {
  section_key: string;
  title: string;
  description?: string | null;
  display_order?: number;
  fields_schema: SectionFieldDefinition[];
  content?: TContent | null;
  status?: SectionStatus;
  is_structure_locked?: boolean;
}

/**
 * Supported schema-driven template design field types for `site_settings.settings_schema`.
 */
export type SiteSettingFieldType =
  | 'color'
  | 'select'
  | 'boolean'
  | 'text'
  | 'textarea'
  | 'number'
  | 'image'
  | 'url';

/**
 * Allowed media library contexts for `image` fields in `site_settings.settings_schema`.
 */
export type SiteSettingMediaContext = 'branding' | 'content' | 'general';

/**
 * Option entry for `select` fields in `site_settings.settings_schema`.
 */
export interface SiteSettingOption {
  value: string;
  label: string;
}

/**
 * Definition of a single configurable template design parameter inside `site_settings.settings_schema`.
 */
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

/**
 * Per-tenant schema-driven template design configuration (`site_settings`).
 */
export interface SiteSettings<TValues extends Record<string, unknown> = Record<string, unknown>> {
  tenant_id: string;
  template_id: string | null;
  schema_version: number;
  settings_schema: SiteSettingFieldDefinition[];
  values: TValues;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/**
 * Optional template design settings block embedded in portable JSON Blueprints (`schema_version: 1`).
 */
export interface SiteSettingsBlueprint<
  TValues extends Record<string, unknown> = Record<string, unknown>,
> {
  template_id: string;
  schema_version?: number;
  schema: SiteSettingFieldDefinition[];
  values?: TValues | null;
}

/**
 * Portable JSON Blueprint (`schema_version: 1`) for `site_sections` export/import.
 */
export interface SiteSectionBlueprint {
  schema_version: typeof SITE_SECTION_BLUEPRINT_SCHEMA_VERSION;
  template?: string;
  exported_at?: string;
  sections: SiteSectionBlueprintItem[];
  settings?: SiteSettingsBlueprint;
}

/**
 * Summary returned by `POST /v1/sections/import`.
 */
export interface ImportSectionsResult {
  created: number;
  updated: number;
  skipped: number;
  section_keys: string[];
}

/**
 * Editorial lifecycle status of an article (`services/content-api/src/domain/models/article.rs`).
 */
export type ArticleStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';

/**
 * SEO metadata stored as JSONB on an article.
 */
export interface ArticleSeo {
  meta_title?: string;
  meta_description?: string;
  canonical_url?: string;
  og_image_url?: string;
  noindex: boolean;
}

/**
 * Editorial category for grouping articles (`services/content-api/src/domain/models/taxonomy.rs`).
 */
export interface ContentCategory {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Editorial tag attached to articles (`services/content-api/src/domain/models/taxonomy.rs`).
 */
export interface ContentTag {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  created_at: string;
  deleted_at: string | null;
}

/**
 * Primary editorial article entity (`services/content-api/src/domain/models/article.rs`).
 */
export interface Article {
  id: string;
  tenant_id: string;
  category_id: string | null;
  category?: ContentCategory;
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
  deleted_at: string | null;
}

/**
 * Draft article returned by `GET /v1/articles/preview?token=...`.
 * Shares the exact `Article` schema emitted by `content-api`.
 */
export type PreviewArticle = Article;

/**
 * Publication lifecycle status of a photo gallery (`services/content-api/src/domain/models/gallery.rs`).
 */
export type GalleryStatus = 'DRAFT' | 'PUBLISHED';

/**
 * Individual image item belonging to a multi-tenant gallery (`gallery_items`).
 */
export type GallerySeo = ArticleSeo;

/**
 * Known optional per-photo metadata keys stored in `gallery_items.metadata` JSONB.
 * Additional arbitrary keys are preserved for extensibility.
 */
export interface GalleryItemMetadata {
  credit?: string;
  location?: string;
  [key: string]: unknown;
}

/**
 * Single photo item inside a gallery (`gallery_items`).
 */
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

/**
 * Multi-tenant photo gallery (`galleries`) with optional embedded ordered items.
 */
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
