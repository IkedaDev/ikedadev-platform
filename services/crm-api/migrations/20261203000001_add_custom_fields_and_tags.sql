-- ==============================================================================
-- IkedaDev Platform: CRM Custom Field Definitions & Quick Client Tags
-- File: 20261203000001_add_custom_fields_and_tags.sql
-- Description:
--   1. Adds `tags TEXT[] NOT NULL DEFAULT '{}'` with GIN index to `clients`.
--   2. Adds `client_custom_fields` table with strict PostgreSQL RLS so tenant
--      admins can define reusable typed custom fields for all clients.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Quick Tags on `clients`
-- ------------------------------------------------------------------------------

ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_clients_tags
    ON clients USING GIN (tags)
    WHERE deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- 2. Tenant-Scoped Custom Field Definitions (`client_custom_fields`)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS client_custom_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    key VARCHAR(64) NOT NULL,
    label VARCHAR(120) NOT NULL,
    field_type VARCHAR(20) NOT NULL CHECK (field_type IN ('text', 'number', 'date', 'boolean', 'select')),
    options TEXT[] NOT NULL DEFAULT '{}',
    placeholder VARCHAR(200) DEFAULT NULL,
    is_required BOOLEAN NOT NULL DEFAULT false,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_client_custom_fields_tenant_key UNIQUE (tenant_id, key),
    CONSTRAINT chk_client_custom_fields_key_format CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$')
);

CREATE INDEX IF NOT EXISTS idx_client_custom_fields_tenant_order
    ON client_custom_fields (tenant_id, sort_order ASC, created_at ASC);

ALTER TABLE client_custom_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_custom_fields FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_client_custom_fields ON client_custom_fields
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE client_custom_fields TO ikeda_app;
    END IF;
END
$$;
