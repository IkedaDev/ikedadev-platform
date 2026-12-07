-- ==============================================================================
-- IkedaDev Platform: Billing Service Platform SaaS Billing Queries
-- File: 20261206000003_platform_billing_queries.sql
-- Description:
--   1. Partial index for SaaS platform subscription invoice history queries.
--   2. Minimal SECURITY DEFINER function `list_all_platform_subscriptions()`
--      invoked exclusively behind `require_platform_admin` in Rust so the
--      consolidated Platform SaaS Billing view can list all tenant subscriptions
--      without weakening `FORCE ROW LEVEL SECURITY` on `platform_subscriptions`.
-- ==============================================================================

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_platform_subscription
    ON invoices (tenant_id, platform_subscription_id, created_at DESC)
    WHERE platform_subscription_id IS NOT NULL AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION list_all_platform_subscriptions()
RETURNS TABLE (
    id UUID,
    tenant_id UUID,
    plan_code VARCHAR(64),
    plan_name VARCHAR(150),
    status VARCHAR(20),
    billing_interval VARCHAR(20),
    interval_count INTEGER,
    amount BIGINT,
    currency VARCHAR(3),
    minor_unit_decimals SMALLINT,
    tax_rate_bps INTEGER,
    tax_included BOOLEAN,
    gateway_provider VARCHAR(32),
    external_subscription_id VARCHAR(255),
    current_period_start TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    grace_period_ends_at TIMESTAMPTZ,
    entitlements_snapshot JSONB,
    metadata JSONB,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT DISTINCT ON (ps.tenant_id)
        ps.id,
        ps.tenant_id,
        ps.plan_code,
        ps.plan_name,
        ps.status,
        ps.billing_interval,
        ps.interval_count,
        ps.amount,
        ps.currency,
        ps.minor_unit_decimals,
        ps.tax_rate_bps,
        ps.tax_included,
        ps.gateway_provider,
        ps.external_subscription_id,
        ps.current_period_start,
        ps.current_period_end,
        ps.grace_period_ends_at,
        ps.entitlements_snapshot,
        ps.metadata,
        ps.created_at,
        ps.updated_at
    FROM platform_subscriptions ps
    ORDER BY ps.tenant_id, ps.created_at DESC;
$$;

REVOKE ALL ON FUNCTION list_all_platform_subscriptions() FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION list_all_platform_subscriptions() TO ikeda_app;
    END IF;
END
$$;
