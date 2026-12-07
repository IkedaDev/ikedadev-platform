-- ==============================================================================
-- IkedaDev Platform: Billing Service Initial Schema
-- File: 20261206000001_create_billing_schema.sql
-- Description:
--   Multi-tenant, multi-currency, multi-gateway billing microservice covering
--   one-off invoices/checkouts, tenant customer subscriptions, SaaS platform
--   subscriptions, payment transactions/refunds, idempotency, and webhook
--   deduplication with strict PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Payment Gateway Configurations (Multi-Gateway per Tenant)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS payment_gateway_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    provider VARCHAR(32) NOT NULL
        CHECK (provider IN ('MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE', 'MANUAL')),
    display_name VARCHAR(120) NOT NULL,
    environment VARCHAR(16) NOT NULL DEFAULT 'SANDBOX'
        CHECK (environment IN ('SANDBOX', 'PRODUCTION')),
    supported_currencies TEXT[] NOT NULL DEFAULT '{CLP}',
    credentials_encrypted JSONB NOT NULL DEFAULT '{}'::jsonb,
    webhook_secret_hash VARCHAR(128) DEFAULT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    is_default BOOLEAN NOT NULL DEFAULT false,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_tenant_provider_env
    ON payment_gateway_configs (tenant_id, provider, environment)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_tenant_default
    ON payment_gateway_configs (tenant_id)
    WHERE is_default = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_gateway_configs_tenant
    ON payment_gateway_configs (tenant_id)
    WHERE deleted_at IS NULL;

ALTER TABLE payment_gateway_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_gateway_configs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_gateway_configs ON payment_gateway_configs
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 2. Subscription Plans (Recurring Plans Defined by Each Tenant)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS subscription_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    catalog_item_id UUID DEFAULT NULL,
    code VARCHAR(64) NOT NULL,
    name VARCHAR(150) NOT NULL,
    description TEXT DEFAULT NULL,
    billing_interval VARCHAR(20) NOT NULL
        CHECK (billing_interval IN ('DAY', 'WEEK', 'MONTH', 'YEAR')),
    interval_count INTEGER NOT NULL DEFAULT 1 CHECK (interval_count > 0),
    trial_days INTEGER NOT NULL DEFAULT 0 CHECK (trial_days >= 0),
    grace_period_days INTEGER NOT NULL DEFAULT 3 CHECK (grace_period_days >= 0),
    amount BIGINT NOT NULL CHECK (amount >= 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
    tax_included BOOLEAN NOT NULL DEFAULT true,
    is_active BOOLEAN NOT NULL DEFAULT true,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_plans_tenant_code
    ON subscription_plans (tenant_id, code)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_subscription_plans_tenant_active
    ON subscription_plans (tenant_id, is_active)
    WHERE deleted_at IS NULL;

ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_plans FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_subscription_plans ON subscription_plans
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 3. Subscriptions (End-Customer Subscriptions of a Tenant)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    subscription_code VARCHAR(32) NOT NULL,
    plan_id UUID NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
    client_id UUID NOT NULL,
    gateway_provider VARCHAR(32) NOT NULL DEFAULT 'MERCADOPAGO'
        CHECK (gateway_provider IN ('MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE', 'MANUAL')),
    external_subscription_id VARCHAR(255) DEFAULT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'TRIALING'
        CHECK (status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'CANCELED', 'EXPIRED')),
    amount_snapshot BIGINT NOT NULL CHECK (amount_snapshot >= 0),
    discount_amount_snapshot BIGINT NOT NULL DEFAULT 0 CHECK (discount_amount_snapshot >= 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
    tax_included BOOLEAN NOT NULL DEFAULT true,
    applied_offer_id UUID DEFAULT NULL,
    current_period_start TIMESTAMPTZ NOT NULL,
    current_period_end TIMESTAMPTZ NOT NULL,
    grace_period_ends_at TIMESTAMPTZ DEFAULT NULL,
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
    canceled_at TIMESTAMPTZ DEFAULT NULL,
    paused_at TIMESTAMPTZ DEFAULT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT chk_subscriptions_period_range CHECK (current_period_end > current_period_start),
    CONSTRAINT chk_subscriptions_discount_lte_amount CHECK (discount_amount_snapshot <= amount_snapshot)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_tenant_code
    ON subscriptions (tenant_id, subscription_code)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_client
    ON subscriptions (tenant_id, client_id)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_status_period
    ON subscriptions (tenant_id, status, current_period_end)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_metadata
    ON subscriptions USING GIN (metadata)
    WHERE deleted_at IS NULL;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_subscriptions ON subscriptions
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 4. Platform Subscriptions (Tenants Subscribing to IkedaDev SaaS Plans)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS platform_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    plan_code VARCHAR(64) NOT NULL,
    plan_name VARCHAR(150) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'TRIALING'
        CHECK (status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELED')),
    billing_interval VARCHAR(20) NOT NULL DEFAULT 'MONTH'
        CHECK (billing_interval IN ('DAY', 'WEEK', 'MONTH', 'YEAR')),
    interval_count INTEGER NOT NULL DEFAULT 1 CHECK (interval_count > 0),
    amount BIGINT NOT NULL CHECK (amount >= 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
    tax_included BOOLEAN NOT NULL DEFAULT true,
    gateway_provider VARCHAR(32) NOT NULL DEFAULT 'MERCADOPAGO'
        CHECK (gateway_provider IN ('MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE', 'MANUAL')),
    external_subscription_id VARCHAR(255) DEFAULT NULL,
    current_period_start TIMESTAMPTZ NOT NULL,
    current_period_end TIMESTAMPTZ NOT NULL,
    grace_period_ends_at TIMESTAMPTZ DEFAULT NULL,
    entitlements_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_platform_subscriptions_period_range CHECK (current_period_end > current_period_start)
);

CREATE INDEX IF NOT EXISTS idx_platform_subscriptions_tenant
    ON platform_subscriptions (tenant_id, created_at DESC);

ALTER TABLE platform_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_platform_subscriptions ON platform_subscriptions
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 5. Invoices & Invoice Items (Immutable Commercial Snapshots)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    invoice_number VARCHAR(32) NOT NULL,
    client_id UUID DEFAULT NULL,
    subscription_id UUID DEFAULT NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
    platform_subscription_id UUID DEFAULT NULL REFERENCES platform_subscriptions(id) ON DELETE SET NULL,
    booking_id UUID DEFAULT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('DRAFT', 'OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE', 'REFUNDED', 'PARTIALLY_REFUNDED')),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    subtotal BIGINT NOT NULL CHECK (subtotal >= 0),
    discount_total BIGINT NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
    tax_total BIGINT NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
    total_amount BIGINT NOT NULL CHECK (total_amount >= 0),
    amount_paid BIGINT NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
    amount_refunded BIGINT NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
    due_at TIMESTAMPTZ DEFAULT NULL,
    paid_at TIMESTAMPTZ DEFAULT NULL,
    voided_at TIMESTAMPTZ DEFAULT NULL,
    notes TEXT DEFAULT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_tenant_number
    ON invoices (tenant_id, invoice_number)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status
    ON invoices (tenant_id, status)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_client
    ON invoices (tenant_id, client_id)
    WHERE client_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_subscription
    ON invoices (tenant_id, subscription_id)
    WHERE subscription_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_metadata
    ON invoices USING GIN (metadata)
    WHERE deleted_at IS NULL;

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_invoices ON invoices
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE TABLE IF NOT EXISTS invoice_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    source_item_id UUID DEFAULT NULL,
    source_variant_id UUID DEFAULT NULL,
    applied_offer_id UUID DEFAULT NULL,
    description_snapshot VARCHAR(255) NOT NULL,
    sku_snapshot VARCHAR(100) DEFAULT NULL,
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price_snapshot BIGINT NOT NULL CHECK (unit_price_snapshot >= 0),
    discount_amount_snapshot BIGINT NOT NULL DEFAULT 0 CHECK (discount_amount_snapshot >= 0),
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
    tax_included BOOLEAN NOT NULL DEFAULT true,
    line_subtotal BIGINT NOT NULL CHECK (line_subtotal >= 0),
    line_tax BIGINT NOT NULL DEFAULT 0 CHECK (line_tax >= 0),
    line_total BIGINT NOT NULL CHECK (line_total >= 0),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice
    ON invoice_items (tenant_id, invoice_id);

ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_invoice_items ON invoice_items
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 6. Payment Transactions & Refunds
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS payment_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
    gateway_provider VARCHAR(32) NOT NULL
        CHECK (gateway_provider IN ('MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE', 'MANUAL')),
    external_payment_id VARCHAR(255) DEFAULT NULL,
    external_preference_id VARCHAR(255) DEFAULT NULL,
    checkout_url TEXT DEFAULT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'AUTHORIZED', 'APPROVED', 'REJECTED', 'CANCELED', 'REFUNDED', 'CHARGEBACK')),
    amount BIGINT NOT NULL CHECK (amount >= 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    payment_method_type VARCHAR(64) DEFAULT NULL,
    failure_code VARCHAR(64) DEFAULT NULL,
    failure_message TEXT DEFAULT NULL,
    raw_provider_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    processed_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_invoice
    ON payment_transactions (tenant_id, invoice_id);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_external
    ON payment_transactions (gateway_provider, external_payment_id)
    WHERE external_payment_id IS NOT NULL;

ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_transactions ON payment_transactions
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE TABLE IF NOT EXISTS payment_refunds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    payment_transaction_id UUID NOT NULL REFERENCES payment_transactions(id) ON DELETE RESTRICT,
    external_refund_id VARCHAR(255) DEFAULT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'CLP',
    minor_unit_decimals SMALLINT NOT NULL DEFAULT 0 CHECK (minor_unit_decimals >= 0 AND minor_unit_decimals <= 4),
    reason TEXT DEFAULT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_tx
    ON payment_refunds (tenant_id, payment_transaction_id);

ALTER TABLE payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_refunds FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_payment_refunds ON payment_refunds
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 7. Gateway Webhook Events (Idempotent Deduplication) & Idempotency Keys
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS gateway_webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID DEFAULT NULL,
    provider VARCHAR(32) NOT NULL
        CHECK (provider IN ('MERCADOPAGO', 'TRANSBANK', 'KHIPU', 'PAYPAL', 'STRIPE', 'MANUAL')),
    provider_event_id VARCHAR(255) NOT NULL,
    event_type VARCHAR(100) NOT NULL,
    signature_valid BOOLEAN NOT NULL DEFAULT false,
    processing_status VARCHAR(20) NOT NULL DEFAULT 'RECEIVED'
        CHECK (processing_status IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED')),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message TEXT DEFAULT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT uq_gateway_webhook_provider_event UNIQUE (provider, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_gateway_webhook_events_tenant
    ON gateway_webhook_events (tenant_id, received_at DESC)
    WHERE tenant_id IS NOT NULL;

ALTER TABLE gateway_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_webhook_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_gateway_webhook_events ON gateway_webhook_events
    FOR ALL
    USING (
        tenant_id IS NULL
        OR tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    )
    WITH CHECK (
        tenant_id IS NULL
        OR tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    );

CREATE TABLE IF NOT EXISTS idempotency_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    response_status SMALLINT NOT NULL,
    response_body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT uq_billing_idempotency_tenant_key UNIQUE (tenant_id, idempotency_key)
);

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_billing_idempotency_keys ON idempotency_keys
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 8. Pre-RLS Minimal Webhook Tenant Resolver (SECURITY DEFINER)
--    Resolves tenant_id from opaque invoice_id / external_payment_id /
--    external_subscription_id so public gateway webhooks can immediately open
--    a strict tenant-scoped RLS transaction.
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION resolve_billing_webhook_context(
    p_invoice_id UUID DEFAULT NULL,
    p_external_payment_id VARCHAR(255) DEFAULT NULL,
    p_external_subscription_id VARCHAR(255) DEFAULT NULL
)
RETURNS TABLE (
    tenant_id UUID,
    invoice_id UUID,
    subscription_id UUID,
    platform_subscription_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_invoice_id IS NOT NULL THEN
        RETURN QUERY
        SELECT i.tenant_id, i.id, i.subscription_id, i.platform_subscription_id
        FROM invoices i
        WHERE i.id = p_invoice_id
          AND i.deleted_at IS NULL
        LIMIT 1;
        IF FOUND THEN
            RETURN;
        END IF;
    END IF;

    IF p_external_payment_id IS NOT NULL THEN
        RETURN QUERY
        SELECT pt.tenant_id, pt.invoice_id, i.subscription_id, i.platform_subscription_id
        FROM payment_transactions pt
        JOIN invoices i ON i.id = pt.invoice_id
        WHERE pt.external_payment_id = p_external_payment_id
        LIMIT 1;
        IF FOUND THEN
            RETURN;
        END IF;
    END IF;

    IF p_external_subscription_id IS NOT NULL THEN
        RETURN QUERY
        SELECT s.tenant_id, NULL::UUID, s.id, NULL::UUID
        FROM subscriptions s
        WHERE s.external_subscription_id = p_external_subscription_id
          AND s.deleted_at IS NULL
        LIMIT 1;
        IF FOUND THEN
            RETURN;
        END IF;

        RETURN QUERY
        SELECT ps.tenant_id, NULL::UUID, NULL::UUID, ps.id
        FROM platform_subscriptions ps
        WHERE ps.external_subscription_id = p_external_subscription_id
        LIMIT 1;
    END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 9. Local API Keys Support (Decoupled billing_db / Integration Tests)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(150) NOT NULL,
    key_prefix VARCHAR(16) NOT NULL,
    key_hash VARCHAR(64) NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT '{}',
    tenant_features JSONB NOT NULL DEFAULT '{"billing": true}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    expires_at TIMESTAMPTZ DEFAULT NULL,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_api_keys_tenant
    ON api_keys (tenant_id)
    WHERE revoked_at IS NULL;

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_billing_api_keys ON api_keys
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE OR REPLACE FUNCTION authenticate_api_key(p_key_hash VARCHAR(64))
RETURNS TABLE (tenant_id UUID, scopes TEXT[], tenant_features JSONB)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT tenant_id, scopes, tenant_features
    FROM api_keys
    WHERE key_hash = p_key_hash
      AND is_active = true
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > NOW())
    LIMIT 1;
$$;
