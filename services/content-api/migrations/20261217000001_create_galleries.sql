-- ==============================================================================
-- IkedaDev Platform: Photo Galleries (galleries & gallery_items) Schema
-- File: 20261217000001_create_galleries.sql
-- Description:
--   Independent commercial module `gallery` inside `content-api`, 100% decoupled
--   from `articles` and `site_sections`. Supports Astro SSR (ETag/Cache-Control)
--   and SSG (Deploy Hooks via `publish_webhooks`), with Soft Delete and strict
--   PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS galleries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    slug VARCHAR(120) NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT DEFAULT NULL,
    cover_image_url TEXT DEFAULT NULL
        CHECK (cover_image_url IS NULL OR char_length(cover_image_url) <= 2048),
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'PUBLISHED')),
    display_order INTEGER NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    published_at TIMESTAMPTZ DEFAULT NULL,
    updated_by UUID DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS gallery_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    gallery_id UUID NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    title VARCHAR(255) DEFAULT NULL,
    caption TEXT DEFAULT NULL,
    image_url TEXT NOT NULL
        CHECK (char_length(image_url) <= 2048),
    alt_text VARCHAR(255) DEFAULT NULL,
    display_order INTEGER NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_galleries_tenant_slug
    ON galleries (tenant_id, slug)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_galleries_tenant_status_order
    ON galleries (tenant_id, status, display_order ASC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_gallery_items_tenant_gallery_order
    ON gallery_items (tenant_id, gallery_id, display_order ASC)
    WHERE deleted_at IS NULL;

ALTER TABLE galleries ENABLE ROW LEVEL SECURITY;
ALTER TABLE galleries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_galleries ON galleries;
CREATE POLICY tenant_isolation_galleries ON galleries
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

ALTER TABLE gallery_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_gallery_items ON gallery_items;
CREATE POLICY tenant_isolation_gallery_items ON gallery_items
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE galleries TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE gallery_items TO ikeda_app;
    END IF;
END
$$;
