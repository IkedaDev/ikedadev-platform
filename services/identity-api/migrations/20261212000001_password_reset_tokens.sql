-- ==============================================================================
-- IkedaDev Platform: Autonomous Password Reset Tokens (RLS + Single-Use SHA-256)
-- File: 20261212000001_password_reset_tokens.sql
-- Description:
--   1. Creates `password_reset_tokens` with SHA-256 token hashing, expiration,
--      single-use tracking (`used_at`), and strict PostgreSQL RLS
--      (ENABLE + FORCE ROW LEVEL SECURITY).
--   2. Adds minimal SECURITY DEFINER pre-RLS lookup functions filtering strictly
--      `tenants.status = 'ACTIVE' AND tenants.deleted_at IS NULL` and
--      `tenant_users.is_active = true AND tenant_users.deleted_at IS NULL`.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Password Reset Tokens Table (RLS-scoped to tenant_id)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    user_id UUID NOT NULL REFERENCES tenant_users(id),
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_active
    ON password_reset_tokens (tenant_id, user_id)
    WHERE used_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires
    ON password_reset_tokens (expires_at)
    WHERE used_at IS NULL;

ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_password_reset_tokens ON password_reset_tokens;
CREATE POLICY tenant_isolation_password_reset_tokens ON password_reset_tokens
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 2. Minimal Pre-RLS SECURITY DEFINER Functions
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth_find_password_reset_candidates(
    p_email VARCHAR,
    p_tenant_slug VARCHAR DEFAULT NULL
)
RETURNS TABLE (
    user_id UUID,
    tenant_id UUID,
    tenant_slug VARCHAR,
    tenant_name VARCHAR,
    email VARCHAR,
    full_name VARCHAR
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        u.id AS user_id,
        u.tenant_id,
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        u.email,
        u.full_name
    FROM tenant_users u
    INNER JOIN tenants t ON t.id = u.tenant_id
    WHERE LOWER(u.email) = LOWER(TRIM(p_email))
      AND u.is_active = true
      AND u.deleted_at IS NULL
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
      AND (
          p_tenant_slug IS NULL
          OR TRIM(p_tenant_slug) = ''
          OR LOWER(t.slug) = LOWER(TRIM(p_tenant_slug))
      )
    ORDER BY u.created_at ASC
    LIMIT 5;
$$;

CREATE OR REPLACE FUNCTION auth_resolve_password_reset_token(p_token_hash VARCHAR(64))
RETURNS TABLE (tenant_id UUID)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT prt.tenant_id
    FROM password_reset_tokens prt
    INNER JOIN tenants t ON t.id = prt.tenant_id
    INNER JOIN tenant_users u ON u.id = prt.user_id AND u.tenant_id = prt.tenant_id
    WHERE prt.token_hash = p_token_hash
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
      AND u.is_active = true
      AND u.deleted_at IS NULL
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.auth_find_password_reset_candidates(VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_resolve_password_reset_token(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.password_reset_tokens TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.auth_find_password_reset_candidates(VARCHAR, VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.auth_resolve_password_reset_token(VARCHAR) TO ikeda_app;
    END IF;
END $$;
