-- ==============================================================================
-- IkedaDev Platform: Tenant-Scoped Client Tag Catalog (`client_tags`)
-- File: 20261203000002_create_client_tags.sql
-- Description:
--   Adds `client_tags` table with strict PostgreSQL RLS so tenant/platform admins
--   manage a consistent tag catalog (with Kropy tone) that collaborators select
--   when creating or editing clients.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS client_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(40) NOT NULL,
    tone VARCHAR(16) NOT NULL DEFAULT 'gray' CHECK (tone IN ('blue', 'green', 'amber', 'red', 'gray')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_client_tags_tenant_name_lower
    ON client_tags (tenant_id, lower(name));

CREATE INDEX IF NOT EXISTS idx_client_tags_tenant_name
    ON client_tags (tenant_id, lower(name) ASC, created_at ASC);

ALTER TABLE client_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_tags FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_client_tags ON client_tags
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE client_tags TO ikeda_app;
    END IF;
END
$$;
