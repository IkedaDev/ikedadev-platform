-- ==============================================================================
-- IkedaDev Platform: Schema-Driven Template Design Settings (site_settings)
-- File: 20261218000001_create_site_settings.sql
-- Description:
--   Per-tenant schema-driven template design configuration (colors, theme,
--   typography, toggles, logo, etc.) under the `site_sections` commercial module,
--   supporting Astro SSR (ETag/Cache-Control) and SSG (Deploy Hooks),
--   with strict PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS site_settings (
    tenant_id UUID PRIMARY KEY,
    template_id VARCHAR(100) NOT NULL DEFAULT 'default',
    schema_version INTEGER NOT NULL DEFAULT 1,
    settings_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
    "values" JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by UUID DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE site_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_site_settings ON site_settings;
CREATE POLICY tenant_isolation_site_settings ON site_settings
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE site_settings TO ikeda_app;
    END IF;
END
$$;
