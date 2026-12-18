-- ==============================================================================
-- IkedaDev Platform: Gallery Module Enhancements (Agnostic Metadata, SEO, Filters)
-- File: 20261217000002_enhance_galleries.sql
-- Description:
--   Additive migration enriching `galleries` with event_date, category, tags,
--   location, credit, is_featured and seo JSONB, plus partial/GIN indexes.
--   `gallery_items` remains 100% domain-agnostic (optional credit/location live
--   in `gallery_items.metadata` JSONB).
-- ==============================================================================

ALTER TABLE galleries
    ADD COLUMN IF NOT EXISTS event_date DATE DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS category VARCHAR(100) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS location VARCHAR(255) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS credit VARCHAR(150) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS seo JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_galleries_tags_max'
          AND conrelid = 'galleries'::regclass
    ) THEN
        ALTER TABLE galleries
            ADD CONSTRAINT chk_galleries_tags_max CHECK (cardinality(tags) <= 20);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_galleries_tenant_status_featured_date
    ON galleries (tenant_id, status, is_featured DESC, event_date DESC NULLS LAST, display_order ASC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_galleries_tenant_category
    ON galleries (tenant_id, category)
    WHERE deleted_at IS NULL AND category IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_galleries_tags_gin
    ON galleries USING GIN (tags)
    WHERE deleted_at IS NULL;
