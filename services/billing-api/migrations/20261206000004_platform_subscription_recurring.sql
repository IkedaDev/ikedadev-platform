-- ==============================================================================
-- IkedaDev Platform: Billing Service Recurring Auto-Debit Support (Phase 2)
-- File: 20261206000004_platform_subscription_recurring.sql
-- Description:
--   Additive columns on `platform_subscriptions` for provider-agnostic
--   auto-recurring billing (`INVOICE` vs `AUTO_RECURRING`) and external
--   subscription status tracking, preserving `ENABLE` + `FORCE ROW LEVEL SECURITY`
--   under `ikeda_app` (`NOBYPASSRLS`).
-- ==============================================================================

ALTER TABLE platform_subscriptions
    ADD COLUMN IF NOT EXISTS billing_mode VARCHAR(20) NOT NULL DEFAULT 'INVOICE'
        CHECK (billing_mode IN ('INVOICE', 'AUTO_RECURRING')),
    ADD COLUMN IF NOT EXISTS external_subscription_status VARCHAR(32) DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_platform_subscriptions_external_id
    ON platform_subscriptions (external_subscription_id)
    WHERE external_subscription_id IS NOT NULL;

DROP FUNCTION IF EXISTS list_all_platform_subscriptions();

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
    billing_mode VARCHAR(20),
    external_subscription_id VARCHAR(255),
    external_subscription_status VARCHAR(32),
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
        ps.billing_mode,
        ps.external_subscription_id,
        ps.external_subscription_status,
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
