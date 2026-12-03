-- ==============================================================================
-- IkedaDev Platform: Dynamic Website Sections (site_sections) Schema
-- File: 20261203000001_create_site_sections.sql
-- Description:
--   Schema-driven dynamic website sections decoupled from blog articles,
--   supporting Astro SSR (ETag/Cache-Control) and SSG (Deploy Hooks),
--   with Soft Delete and strict PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS site_sections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    section_key VARCHAR(100) NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT DEFAULT NULL,
    display_order INTEGER NOT NULL DEFAULT 0,
    fields_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
    content JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'PUBLISHED')),
    is_structure_locked BOOLEAN NOT NULL DEFAULT false,
    published_at TIMESTAMPTZ DEFAULT NULL,
    updated_by UUID DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_site_sections_tenant_key
    ON site_sections (tenant_id, section_key)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_site_sections_tenant_status_order
    ON site_sections (tenant_id, status, display_order ASC)
    WHERE deleted_at IS NULL;

ALTER TABLE site_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_sections FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_site_sections ON site_sections;
CREATE POLICY tenant_isolation_site_sections ON site_sections
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE site_sections TO ikeda_app;
    END IF;
END
$$;
