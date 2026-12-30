-- ==============================================================================
-- IkedaDev Platform: Inventory Service Initial Schema
-- File: 0001_create_inventory_schema.sql
-- Database: inventory_db
-- Description:
--   Multi-tenant multi-warehouse inventory management with exact BIGINT stock
--   balances, PostgreSQL 17 UNIQUE NULLS NOT DISTINCT composite keys,
--   append-only Kardex ledger (stock_movements), TTL stock reservations,
--   idempotency constraints, and strict PostgreSQL Row-Level Security (RLS).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. Warehouses Table (Multi-Warehouse per Tenant, Soft Delete)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS warehouses (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL,
    name       VARCHAR(150) NOT NULL,
    code       VARCHAR(64) NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active  BOOLEAN NOT NULL DEFAULT true,
    metadata   JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT chk_warehouses_name_non_empty CHECK (char_length(BTRIM(name)) >= 1),
    CONSTRAINT chk_warehouses_code_format CHECK (
        char_length(code) BETWEEN 1 AND 64
        AND code = UPPER(BTRIM(code))
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_tenant_code_active
    ON warehouses (tenant_id, code)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_tenant_default_active
    ON warehouses (tenant_id)
    WHERE is_default = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_warehouses_tenant_active
    ON warehouses (tenant_id, is_active, created_at ASC)
    WHERE deleted_at IS NULL;

ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouses FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_warehouses ON warehouses;
CREATE POLICY tenant_isolation_warehouses ON warehouses
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 2. Stock Levels Table (Exact BIGINT Balances per Warehouse / Item / Variant)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS stock_levels (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    warehouse_id    UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    catalog_item_id UUID NOT NULL,
    variant_id      UUID DEFAULT NULL,
    on_hand         BIGINT NOT NULL DEFAULT 0,
    reserved        BIGINT NOT NULL DEFAULT 0,
    reorder_point   BIGINT NOT NULL DEFAULT 0,
    allow_backorder BOOLEAN NOT NULL DEFAULT false,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_stock_levels_tenant_wh_item_variant
        UNIQUE NULLS NOT DISTINCT (tenant_id, warehouse_id, catalog_item_id, variant_id),
    CONSTRAINT chk_stock_levels_reserved_non_neg CHECK (reserved >= 0),
    CONSTRAINT chk_stock_levels_reorder_non_neg CHECK (reorder_point >= 0),
    CONSTRAINT chk_stock_levels_available CHECK (allow_backorder OR on_hand >= reserved)
);

CREATE INDEX IF NOT EXISTS idx_stock_levels_tenant_wh_item
    ON stock_levels (tenant_id, warehouse_id, catalog_item_id);

CREATE INDEX IF NOT EXISTS idx_stock_levels_tenant_item_variant
    ON stock_levels (tenant_id, catalog_item_id, variant_id);

ALTER TABLE stock_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_levels FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_stock_levels ON stock_levels;
CREATE POLICY tenant_isolation_stock_levels ON stock_levels
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 3. Stock Movements Table (Strictly Append-Only Kardex Ledger)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS stock_movements (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    warehouse_id    UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    catalog_item_id UUID NOT NULL,
    variant_id      UUID DEFAULT NULL,
    movement_type   VARCHAR(24) NOT NULL CHECK (
        movement_type IN (
            'IN',
            'OUT',
            'ADJUSTMENT',
            'TRANSFER_IN',
            'TRANSFER_OUT',
            'RESERVE',
            'RELEASE',
            'COMMIT'
        )
    ),
    quantity_delta  BIGINT NOT NULL,
    balance_after   BIGINT NOT NULL,
    reason          VARCHAR(255) DEFAULT NULL,
    reference_type  VARCHAR(64) DEFAULT NULL,
    reference_id    UUID DEFAULT NULL,
    actor_id        UUID DEFAULT NULL,
    idempotency_key VARCHAR(255) DEFAULT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_tenant_idempotency
    ON stock_movements (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_created
    ON stock_movements (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_wh_item
    ON stock_movements (tenant_id, warehouse_id, catalog_item_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_stock_movements_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'stock_movements is strictly append-only; UPDATE and DELETE are prohibited';
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_movements_append_only ON stock_movements;
CREATE TRIGGER trg_stock_movements_append_only
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW
    EXECUTE FUNCTION prevent_stock_movements_mutation();

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_stock_movements ON stock_movements;
CREATE POLICY tenant_isolation_stock_movements ON stock_movements
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 4. Stock Reservations Table (Temporary Stock Holds with TTL & Idempotency)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS stock_reservations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    warehouse_id    UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    catalog_item_id UUID NOT NULL,
    variant_id      UUID DEFAULT NULL,
    quantity        BIGINT NOT NULL CHECK (quantity > 0),
    status          VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (
        status IN ('ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED')
    ),
    reference_type  VARCHAR(64) DEFAULT NULL,
    reference_id    UUID DEFAULT NULL,
    idempotency_key VARCHAR(255) DEFAULT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_reservations_tenant_idempotency
    ON stock_reservations (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_reservations_active_item_expires
    ON stock_reservations (tenant_id, warehouse_id, catalog_item_id, expires_at)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_stock_reservations_active_expires
    ON stock_reservations (tenant_id, expires_at)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_stock_reservations_tenant_created
    ON stock_reservations (tenant_id, created_at DESC);

ALTER TABLE stock_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_reservations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_stock_reservations ON stock_reservations;
CREATE POLICY tenant_isolation_stock_reservations ON stock_reservations
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 5. Local API Keys Support (Decoupled inventory_db / Isolated Integration Tests)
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

CREATE INDEX IF NOT EXISTS idx_inventory_api_keys_tenant
    ON api_keys (tenant_id)
    WHERE revoked_at IS NULL;

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_inventory_api_keys ON api_keys;
CREATE POLICY tenant_isolation_inventory_api_keys ON api_keys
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

-- ------------------------------------------------------------------------------
-- 6. Least-Privilege Grants for Application Role `ikeda_app` (NOBYPASSRLS)
-- ------------------------------------------------------------------------------

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT USAGE ON SCHEMA public TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
            public.warehouses,
            public.stock_levels,
            public.stock_reservations,
            public.api_keys
            TO ikeda_app;
        GRANT SELECT, INSERT ON TABLE public.stock_movements TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
    END IF;
END $$;
