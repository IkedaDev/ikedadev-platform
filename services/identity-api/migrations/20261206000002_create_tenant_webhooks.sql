-- ==============================================================================
-- Identity API — Tenant Lifecycle Deploy Hooks (`tenant_webhooks`)
-- Rebuilds tenant static/Astro sites when commercial `features` or `status`
-- change. Enforces `DEBOUNCED` (min 70s, default 90s) or `MANUAL` only to
-- outlive the 60s `CachedApiKeyValidator` TTL across distributed microservices.
-- Tenant-scoped with ENABLE + FORCE ROW LEVEL SECURITY for `ikeda_app`.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS tenant_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    name VARCHAR(150) NOT NULL,
    target_url TEXT NOT NULL,
    events TEXT[] NOT NULL DEFAULT '{tenant.features.updated}',
    is_active BOOLEAN NOT NULL DEFAULT true,
    trigger_mode VARCHAR(20) NOT NULL DEFAULT 'DEBOUNCED'
        CHECK (trigger_mode IN ('DEBOUNCED', 'MANUAL')),
    cooldown_seconds INTEGER NOT NULL DEFAULT 90
        CHECK (cooldown_seconds BETWEEN 70 AND 3600),
    pending_since TIMESTAMPTZ DEFAULT NULL,
    pending_changes_count INTEGER NOT NULL DEFAULT 0
        CHECK (pending_changes_count >= 0),
    last_triggered_at TIMESTAMPTZ DEFAULT NULL,
    last_status_code SMALLINT DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_tenant_webhooks_tenant
    ON tenant_webhooks (tenant_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_webhooks_pending
    ON tenant_webhooks (tenant_id)
    WHERE deleted_at IS NULL AND pending_since IS NOT NULL;

ALTER TABLE tenant_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_webhooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_tenant_webhooks ON tenant_webhooks;
CREATE POLICY tenant_isolation_tenant_webhooks ON tenant_webhooks
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tenant_webhooks TO ikeda_app;
    END IF;
END
$$;
