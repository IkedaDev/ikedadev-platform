-- ==============================================================================
-- IkedaDev Platform: Platform Billing Webhooks (platform:admin only)
-- File: 20261206000002_create_platform_billing_webhooks.sql
-- Description:
--   Dedicated HMAC-signed outbound webhooks managed strictly by `platform:admin`
--   to react non-destructively (e.g. pause/deactivate or reactivate a tenant's
--   external website) when a tenant's SaaS platform subscription transitions to
--   expiring_soon, PAST_DUE, SUSPENDED, CANCELED, or ACTIVE.
--   Completely isolated from tenant-managed Deploy Hooks (content/catalog).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS platform_billing_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(150) NOT NULL,
    target_url TEXT NOT NULL,
    signing_secret TEXT DEFAULT NULL,
    events TEXT[] NOT NULL DEFAULT '{platform.subscription.past_due,platform.subscription.suspended,platform.subscription.reactivated}',
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_triggered_at TIMESTAMPTZ DEFAULT NULL,
    last_status_code SMALLINT DEFAULT NULL,
    last_error TEXT DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_platform_billing_webhooks_tenant_active
    ON platform_billing_webhooks (tenant_id, is_active)
    WHERE deleted_at IS NULL;

ALTER TABLE platform_billing_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_billing_webhooks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_platform_billing_webhooks ON platform_billing_webhooks
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
