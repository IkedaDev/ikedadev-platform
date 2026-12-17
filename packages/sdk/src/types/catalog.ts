/**
 * Hierarchical catalog category (`services/catalog-api/src/domain/models/category.rs`).
 */
export interface CatalogCategory {
  id: string;
  tenant_id: string;
  parent_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Ordered variation axis definition for a `CatalogItem` (`services/catalog-api/src/domain/models/catalog_item.rs`).
 */
export interface CatalogOptionAxis {
  key: string;
  label: string;
  values: string[];
}

/**
 * Configurable variant of a `CatalogItem` (`services/catalog-api/src/domain/models/variant.rs`).
 */
export interface CatalogVariant {
  id: string;
  tenant_id: string;
  item_id: string;
  name: string;
  sku: string | null;
  price_override: number | null;
  duration_override: number | null;
  attributes: Record<string, string>;
  image_url: string | null;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/** Alias matching the Rust struct name `CatalogItemVariant`. */
export type CatalogItemVariant = CatalogVariant;

/**
 * Reference to a catalog item included inside a `BUNDLE`.
 */
export interface BundleComponent {
  item_id: string;
  quantity: number;
}

/**
 * Discriminator for polymorphic `CatalogItem` details.
 */
export type CatalogItemType = 'SERVICE' | 'PRODUCT' | 'BUNDLE';

export interface ServiceItemDetails {
  item_type: 'SERVICE';
  duration_minutes: number;
  buffer_minutes: number;
}

export interface ProductItemDetails {
  item_type: 'PRODUCT';
  unit_of_measure: string | null;
  track_inventory: boolean;
}

export interface BundleItemDetails {
  item_type: 'BUNDLE';
  items: BundleComponent[];
}

export type ItemDetails = ServiceItemDetails | ProductItemDetails | BundleItemDetails;

/**
 * Common fields shared across all `CatalogItem` variants (`services/catalog-api/src/domain/models/catalog_item.rs`).
 */
export interface CatalogItemBase {
  id: string;
  tenant_id: string;
  category_id: string | null;
  sku: string | null;
  name: string;
  description: string | null;
  image_url: string | null;
  gallery_urls: string[];
  /** Base price in minimal currency units (integer, >= 0). */
  base_price: number;
  /** ISO 4217 3-letter uppercase currency code (e.g. `CLP`, `USD`). */
  currency: string;
  /** Tax rate in basis points (`0..=10000`, e.g. `1900` = 19%). */
  tax_rate_bps: number;
  tax_included: boolean;
  is_active: boolean;
  metadata: Record<string, unknown>;
  option_schema: CatalogOptionAxis[];
  variants: CatalogVariant[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type ServiceCatalogItem = CatalogItemBase & ServiceItemDetails;
export type ProductCatalogItem = CatalogItemBase & ProductItemDetails;
export type BundleCatalogItem = CatalogItemBase & BundleItemDetails;

/**
 * Unified commercial catalog item (`SERVICE`, `PRODUCT`, or `BUNDLE`) with flattened `ItemDetails`.
 */
export type CatalogItem = ServiceCatalogItem | ProductCatalogItem | BundleCatalogItem;
