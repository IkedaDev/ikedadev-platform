-- ==============================================================================
-- Catalog API — Hybrid Deploy Hooks (`catalog_webhooks`)
-- Tenant-scoped with ENABLE + FORCE ROW LEVEL SECURITY for `ikeda_app`.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS catalog_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(150) NOT NULL,
    target_url TEXT NOT NULL,
    events TEXT[] NOT NULL DEFAULT '{catalog.item.changed,catalog.category.changed,catalog.variant.changed}',
    is_active BOOLEAN NOT NULL DEFAULT true,
    trigger_mode VARCHAR(20) NOT NULL DEFAULT 'DEBOUNCED'
        CHECK (trigger_mode IN ('IMMEDIATE', 'DEBOUNCED', 'MANUAL')),
    cooldown_seconds INTEGER NOT NULL DEFAULT 300
        CHECK (cooldown_seconds BETWEEN 30 AND 3600),
    pending_since TIMESTAMPTZ DEFAULT NULL,
    pending_changes_count INTEGER NOT NULL DEFAULT 0
        CHECK (pending_changes_count >= 0),
    last_triggered_at TIMESTAMPTZ DEFAULT NULL,
    last_status_code SMALLINT DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_webhooks_tenant
    ON catalog_webhooks (tenant_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_webhooks_pending
    ON catalog_webhooks (tenant_id)
    WHERE deleted_at IS NULL AND pending_since IS NOT NULL;

ALTER TABLE catalog_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_webhooks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_catalog_webhooks ON catalog_webhooks
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
