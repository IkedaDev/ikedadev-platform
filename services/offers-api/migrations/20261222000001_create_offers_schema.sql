-- ==============================================================================
-- IkedaDev Platform: Offers & Coupons Service Initial Schema
-- File: 20261222000001_create_offers_schema.sql
-- Database: offers_db
-- Description:
--   Multi-tenant Promotions & Coupons engine with versioned JSONB conditions
--   (Happy Hour / day-of-week schedules in v1), opaque UUID targeting,
--   transactional redemption ledger with idempotency, Soft Delete, and strict
--   PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. Offers Table (PROMOTION | COUPON)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS offers (
    id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                  UUID NOT NULL,
    offer_type                 VARCHAR(20) NOT NULL CHECK (offer_type IN ('PROMOTION', 'COUPON')),
    code                       VARCHAR(64) DEFAULT NULL,
    name                       VARCHAR(160) NOT NULL,
    description                TEXT DEFAULT NULL,
    discount_type              VARCHAR(32) NOT NULL CHECK (discount_type IN ('PERCENTAGE_BPS', 'FIXED_AMOUNT')),
    discount_value             BIGINT NOT NULL CHECK (discount_value > 0),
    max_discount_amount        BIGINT DEFAULT NULL CHECK (max_discount_amount IS NULL OR max_discount_amount > 0),
    currency                   VARCHAR(3) NOT NULL DEFAULT 'CLP' CHECK (currency ~ '^[A-Z]{3}$'),
    starts_at                  TIMESTAMPTZ NOT NULL,
    ends_at                    TIMESTAMPTZ DEFAULT NULL,
    min_subtotal_amount        BIGINT NOT NULL DEFAULT 0 CHECK (min_subtotal_amount >= 0),
    max_redemptions            INTEGER DEFAULT NULL CHECK (max_redemptions IS NULL OR max_redemptions > 0),
    max_redemptions_per_client INTEGER DEFAULT NULL CHECK (max_redemptions_per_client IS NULL OR max_redemptions_per_client > 0),
    conditions_version         SMALLINT NOT NULL DEFAULT 1 CHECK (conditions_version = 1),
    conditions                 JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(conditions) = 'object'),
    priority                   INTEGER NOT NULL DEFAULT 0,
    is_stackable               BOOLEAN NOT NULL DEFAULT false,
    is_public                  BOOLEAN NOT NULL DEFAULT false,
    is_active                  BOOLEAN NOT NULL DEFAULT true,
    metadata                   JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at                 TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT chk_offers_code_by_type CHECK (
        (offer_type = 'COUPON' AND code IS NOT NULL AND char_length(code) BETWEEN 2 AND 64 AND code = UPPER(BTRIM(code)))
        OR (offer_type = 'PROMOTION' AND code IS NULL)
    ),
    CONSTRAINT chk_offers_percentage_bounds CHECK (
        discount_type <> 'PERCENTAGE_BPS' OR discount_value <= 10000
    ),
    CONSTRAINT chk_offers_fixed_no_max_cap CHECK (
        discount_type <> 'FIXED_AMOUNT' OR max_discount_amount IS NULL
    ),
    CONSTRAINT chk_offers_time_window CHECK (
        ends_at IS NULL OR ends_at > starts_at
    ),
    CONSTRAINT chk_offers_coupon_never_public CHECK (
        offer_type <> 'COUPON' OR is_public = false
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_offers_tenant_code_active
    ON offers (tenant_id, code)
    WHERE code IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_offers_tenant_active_window
    ON offers (tenant_id, is_active, offer_type, starts_at, ends_at)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_offers_tenant_public_active
    ON offers (tenant_id, starts_at, ends_at, priority DESC)
    WHERE offer_type = 'PROMOTION' AND is_public = true AND is_active = true AND deleted_at IS NULL;

ALTER TABLE offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE offers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_offers ON offers;
CREATE POLICY tenant_isolation_offers ON offers
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 2. Offer Targets Table (Opaque UUIDs: ALL | CATEGORY | ITEM | VARIANT)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS offer_targets (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL,
    offer_id   UUID NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    scope_type VARCHAR(16) NOT NULL CHECK (scope_type IN ('ALL', 'CATEGORY', 'ITEM', 'VARIANT')),
    target_id  UUID DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_offer_targets_scope_target CHECK (
        (scope_type = 'ALL' AND target_id IS NULL)
        OR (scope_type <> 'ALL' AND target_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_offer_targets_all
    ON offer_targets (tenant_id, offer_id)
    WHERE scope_type = 'ALL';

CREATE UNIQUE INDEX IF NOT EXISTS uq_offer_targets_scoped
    ON offer_targets (tenant_id, offer_id, scope_type, target_id)
    WHERE target_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_offer_targets_offer
    ON offer_targets (tenant_id, offer_id);

ALTER TABLE offer_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer_targets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_offer_targets ON offer_targets;
CREATE POLICY tenant_isolation_offer_targets ON offer_targets
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 3. Offer Redemptions Ledger (Append-Mostly with Reversal & Idempotency)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS offer_redemptions (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                UUID NOT NULL,
    offer_id                 UUID NOT NULL REFERENCES offers(id) ON DELETE RESTRICT,
    idempotency_key          VARCHAR(255) NOT NULL,
    request_hash             VARCHAR(64) NOT NULL,
    client_id                UUID DEFAULT NULL,
    reference_type           VARCHAR(24) NOT NULL CHECK (reference_type IN ('INVOICE', 'BOOKING', 'SUBSCRIPTION', 'ORDER')),
    reference_id             UUID DEFAULT NULL,
    currency                 VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    discount_amount_snapshot BIGINT NOT NULL CHECK (discount_amount_snapshot >= 0),
    subtotal_snapshot        BIGINT NOT NULL CHECK (subtotal_snapshot >= 0),
    coupon_code_snapshot     VARCHAR(64) DEFAULT NULL,
    evaluated_at             TIMESTAMPTZ NOT NULL,
    schedule_at              TIMESTAMPTZ DEFAULT NULL,
    conditions_snapshot      JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(conditions_snapshot) = 'object'),
    status                   VARCHAR(16) NOT NULL DEFAULT 'APPLIED' CHECK (status IN ('APPLIED', 'REVERSED')),
    reversed_at              TIMESTAMPTZ DEFAULT NULL,
    metadata                 JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_offer_redemptions_reversed_at CHECK (
        (status = 'REVERSED' AND reversed_at IS NOT NULL)
        OR (status = 'APPLIED' AND reversed_at IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_offer_redemptions_idempotency
    ON offer_redemptions (tenant_id, idempotency_key, offer_id);

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_idempotency_lookup
    ON offer_redemptions (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer_applied
    ON offer_redemptions (tenant_id, offer_id)
    WHERE status = 'APPLIED';

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer_client_applied
    ON offer_redemptions (tenant_id, offer_id, client_id)
    WHERE status = 'APPLIED' AND client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer_created
    ON offer_redemptions (tenant_id, offer_id, created_at DESC);

ALTER TABLE offer_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer_redemptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_offer_redemptions ON offer_redemptions;
CREATE POLICY tenant_isolation_offer_redemptions ON offer_redemptions
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 4. Local API Keys Support (Decoupled offers_db / Isolated Integration Tests)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS api_keys (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL,
    name         VARCHAR(150) NOT NULL,
    key_prefix   VARCHAR(16) NOT NULL,
    key_hash     VARCHAR(64) NOT NULL UNIQUE,
    scopes       TEXT[] NOT NULL DEFAULT '{}',
    is_active    BOOLEAN NOT NULL DEFAULT true,
    expires_at   TIMESTAMPTZ DEFAULT NULL,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at   TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_offers_api_keys_tenant
    ON api_keys (tenant_id)
    WHERE revoked_at IS NULL;

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_offers_api_keys ON api_keys;
CREATE POLICY tenant_isolation_offers_api_keys ON api_keys
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE OR REPLACE FUNCTION authenticate_api_key(p_key_hash VARCHAR(64))
RETURNS TABLE (tenant_id UUID, scopes TEXT[])
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT tenant_id, scopes
    FROM api_keys
    WHERE key_hash = p_key_hash
      AND is_active = true
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > NOW())
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.authenticate_api_key(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
    END IF;
END $$;
