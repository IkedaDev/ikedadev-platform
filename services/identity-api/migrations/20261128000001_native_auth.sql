-- ==============================================================================
-- IkedaDev Platform: Native Auth (Argon2id + RS256 JWKS + Refresh Token Rotation)
-- File: 20261128000001_native_auth.sql
-- Description:
--   1. Adds native password credential columns to `tenant_users`, preserves
--      existing `keycloak_user_id` UUIDs as `id` (sub continuity), and removes
--      the legacy `keycloak_user_id` column.
--   2. Enforces case-insensitive unique index on (tenant_id, LOWER(email)).
--   3. Creates `refresh_tokens` with family-based reuse detection and strict
--      PostgreSQL Row-Level Security (ENABLE + FORCE RLS).
--   4. Adds minimal SECURITY DEFINER pre-RLS lookup functions for login and
--      refresh tenant resolution (same pattern as `authenticate_api_key`).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Upgrade `tenant_users` for Native Authentication
-- ------------------------------------------------------------------------------

ALTER TABLE tenant_users
    ADD COLUMN IF NOT EXISTS password_hash TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'tenant_users'
          AND column_name = 'keycloak_user_id'
    ) THEN
        -- Preserve historical JWT `sub` values before dropping `keycloak_user_id`.
        UPDATE tenant_users
        SET id = keycloak_user_id
        WHERE keycloak_user_id IS NOT NULL
          AND id <> keycloak_user_id;

        ALTER TABLE tenant_users DROP CONSTRAINT IF EXISTS tenant_users_keycloak_user_id_key;
        ALTER TABLE tenant_users DROP COLUMN keycloak_user_id;
    END IF;
END $$;

DROP INDEX IF EXISTS uq_tenant_users_tenant_email;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_users_tenant_email
    ON tenant_users (tenant_id, LOWER(email))
    WHERE deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- 2. Refresh Tokens Table (Rotation + Family Reuse Detection + RLS)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    user_id UUID NOT NULL REFERENCES tenant_users(id),
    family_id UUID NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ DEFAULT NULL,
    replaced_by_id UUID DEFAULT NULL,
    user_agent TEXT DEFAULT NULL,
    ip_address TEXT DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family
    ON refresh_tokens (family_id);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_active
    ON refresh_tokens (user_id)
    WHERE revoked_at IS NULL;

ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_refresh_tokens ON refresh_tokens;
CREATE POLICY tenant_isolation_refresh_tokens ON refresh_tokens
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 3. Minimal Pre-RLS SECURITY DEFINER Functions
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth_find_login_candidates(
    p_email VARCHAR,
    p_tenant_slug VARCHAR DEFAULT NULL
)
RETURNS TABLE (
    user_id UUID,
    tenant_id UUID,
    tenant_slug VARCHAR,
    tenant_name VARCHAR,
    email VARCHAR,
    full_name VARCHAR,
    roles TEXT[],
    password_hash TEXT,
    must_change_password BOOLEAN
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
        u.full_name,
        u.roles,
        u.password_hash,
        u.must_change_password
    FROM tenant_users u
    INNER JOIN tenants t ON t.id = u.tenant_id
    WHERE LOWER(u.email) = LOWER(TRIM(p_email))
      AND u.is_active = true
      AND u.deleted_at IS NULL
      AND u.password_hash IS NOT NULL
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

CREATE OR REPLACE FUNCTION auth_resolve_refresh_token(p_token_hash VARCHAR(64))
RETURNS TABLE (tenant_id UUID)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT rt.tenant_id
    FROM refresh_tokens rt
    INNER JOIN tenants t ON t.id = rt.tenant_id
    WHERE rt.token_hash = p_token_hash
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.auth_find_login_candidates(VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_resolve_refresh_token(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.refresh_tokens TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.auth_find_login_candidates(VARCHAR, VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.auth_resolve_refresh_token(VARCHAR) TO ikeda_app;
    END IF;
END $$;
