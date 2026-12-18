-- ==============================================================================
-- IkedaDev Platform: Structured Multi-Axis Variants for Catalog Items
-- File: 20261217000001_add_structured_variants.sql
-- Description:
--   100% additive migration adding option_schema (JSONB) to catalog_items and
--   attributes (JSONB), image_url (TEXT), and display_order (INTEGER) to
--   catalog_item_variants. Existing RLS policies apply automatically.
-- ==============================================================================

ALTER TABLE catalog_items
    ADD COLUMN IF NOT EXISTS option_schema JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE catalog_item_variants
    ADD COLUMN IF NOT EXISTS attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;

ALTER TABLE catalog_item_variants
    DROP CONSTRAINT IF EXISTS chk_catalog_item_variants_image_url_len,
    ADD CONSTRAINT chk_catalog_item_variants_image_url_len
        CHECK (image_url IS NULL OR char_length(image_url) <= 2048);

CREATE INDEX IF NOT EXISTS idx_catalog_item_variants_attributes_gin
    ON catalog_item_variants USING GIN (attributes)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_item_variants_item_order
    ON catalog_item_variants (tenant_id, item_id, display_order ASC, created_at ASC)
    WHERE deleted_at IS NULL;
