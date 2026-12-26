-- ==============================================================================
-- IkedaDev Platform: B2C Customer Authentication (`customer_auth`)
-- File: 20261225000001_customer_auth.sql
-- Description:
--   1. Creates isolated B2C customer authentication schema (7 tenant-scoped
--      tables) with strict PostgreSQL Row-Level Security (ENABLE + FORCE RLS)
--      under `ikeda_app` (NOBYPASSRLS).
--   2. Adds minimal SECURITY DEFINER pre-RLS lookup functions for slug,
--      refresh token hash, and OAuth state hash resolution, verifying
--      `tenants.status = 'ACTIVE'`, `tenants.deleted_at IS NULL`, and
--      `COALESCE((tenants.config->'features'->>'customer_auth')::boolean, false) = true`.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Per-Tenant B2C Customer Auth Configuration
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_auth_configs (
    tenant_id UUID PRIMARY KEY REFERENCES tenants(id),
    allow_self_registration BOOLEAN NOT NULL DEFAULT true,
    password_enabled BOOLEAN NOT NULL DEFAULT true,
    otp_enabled BOOLEAN NOT NULL DEFAULT false,
    require_email_verification BOOLEAN NOT NULL DEFAULT false,
    allowed_redirect_origins TEXT[] NOT NULL DEFAULT '{}',
    access_token_ttl_seconds INTEGER NOT NULL DEFAULT 900 CHECK (access_token_ttl_seconds BETWEEN 60 AND 86400),
    refresh_token_ttl_days INTEGER NOT NULL DEFAULT 30 CHECK (refresh_token_ttl_days BETWEEN 1 AND 365),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE customer_auth_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_auth_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_auth_configs ON customer_auth_configs;
CREATE POLICY tenant_isolation_customer_auth_configs ON customer_auth_configs
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 2. Per-Tenant Extensible OAuth Providers (Secrets AES-256-GCM Encrypted)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_oauth_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    provider VARCHAR(32) NOT NULL,
    is_enabled BOOLEAN NOT NULL DEFAULT false,
    client_id TEXT NOT NULL,
    client_secret_encrypted JSONB NOT NULL,
    scopes TEXT[] NOT NULL DEFAULT '{}',
    extra_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_customer_oauth_providers_tenant_provider UNIQUE (tenant_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_customer_oauth_providers_tenant_enabled
    ON customer_oauth_providers (tenant_id, provider)
    WHERE is_enabled = true;

ALTER TABLE customer_oauth_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_oauth_providers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_oauth_providers ON customer_oauth_providers;
CREATE POLICY tenant_isolation_customer_oauth_providers ON customer_oauth_providers
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 3. B2C Customer Accounts (Strictly Isolated from B2B `tenant_users`)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    email VARCHAR(255) NOT NULL,
    password_hash TEXT DEFAULT NULL,
    full_name VARCHAR(255) DEFAULT NULL,
    avatar_url TEXT DEFAULT NULL,
    email_verified_at TIMESTAMPTZ DEFAULT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    crm_client_id UUID DEFAULT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_login_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_accounts_tenant_email_active
    ON customer_accounts (tenant_id, LOWER(email))
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_customer_accounts_tenant_crm_client
    ON customer_accounts (tenant_id, crm_client_id)
    WHERE crm_client_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_customer_accounts_tenant_created
    ON customer_accounts (tenant_id, created_at DESC)
    WHERE deleted_at IS NULL;

ALTER TABLE customer_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_accounts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_accounts ON customer_accounts;
CREATE POLICY tenant_isolation_customer_accounts ON customer_accounts
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 4. Linked External OAuth Identities
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    customer_account_id UUID NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
    provider VARCHAR(32) NOT NULL,
    provider_subject VARCHAR(255) NOT NULL,
    provider_email VARCHAR(255) DEFAULT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT false,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_customer_identities_tenant_provider_subject UNIQUE (tenant_id, provider, provider_subject)
);

CREATE INDEX IF NOT EXISTS idx_customer_identities_account
    ON customer_identities (tenant_id, customer_account_id);

ALTER TABLE customer_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_identities FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_identities ON customer_identities;
CREATE POLICY tenant_isolation_customer_identities ON customer_identities
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 5. B2C Customer Refresh Tokens (Rotation + Family Reuse Detection)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    customer_account_id UUID NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    token_family_id UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ DEFAULT NULL,
    replaced_by_id UUID DEFAULT NULL,
    device_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_refresh_tokens_family
    ON customer_refresh_tokens (tenant_id, token_family_id);

CREATE INDEX IF NOT EXISTS idx_customer_refresh_tokens_account_active
    ON customer_refresh_tokens (tenant_id, customer_account_id)
    WHERE revoked_at IS NULL;

ALTER TABLE customer_refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_refresh_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_refresh_tokens ON customer_refresh_tokens;
CREATE POLICY tenant_isolation_customer_refresh_tokens ON customer_refresh_tokens
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 6. Single-Use Customer Auth Tokens (VERIFY_EMAIL, RESET_PASSWORD, LOGIN_OTP)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_auth_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    customer_account_id UUID NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
    purpose VARCHAR(32) NOT NULL CHECK (purpose IN ('VERIFY_EMAIL', 'RESET_PASSWORD', 'LOGIN_OTP')),
    code_hash VARCHAR(64) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
    consumed_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_auth_tokens_account_purpose_active
    ON customer_auth_tokens (tenant_id, customer_account_id, purpose)
    WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_customer_auth_tokens_lookup
    ON customer_auth_tokens (tenant_id, purpose, code_hash)
    WHERE consumed_at IS NULL;

ALTER TABLE customer_auth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_auth_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_auth_tokens ON customer_auth_tokens;
CREATE POLICY tenant_isolation_customer_auth_tokens ON customer_auth_tokens
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 7. Single-Use OAuth PKCE States (10-minute TTL, Atomic Consumption)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customer_oauth_states (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    state_hash VARCHAR(64) NOT NULL UNIQUE,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    provider VARCHAR(32) NOT NULL,
    pkce_verifier_encrypted JSONB NOT NULL,
    nonce VARCHAR(128) NOT NULL,
    redirect_uri TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_oauth_states_expires
    ON customer_oauth_states (expires_at)
    WHERE consumed_at IS NULL;

ALTER TABLE customer_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_oauth_states FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customer_oauth_states ON customer_oauth_states;
CREATE POLICY tenant_isolation_customer_oauth_states ON customer_oauth_states
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ------------------------------------------------------------------------------
-- 8. Minimal Pre-RLS SECURITY DEFINER Functions
-- ------------------------------------------------------------------------------

-- Resolves an active tenant by slug for B2C customer auth routes, returning
-- `customer_auth_enabled` so the application can return `403 MODULE_DISABLED`
-- when the tenant exists and is ACTIVE but does not have `features.customer_auth = true`.
CREATE OR REPLACE FUNCTION customer_auth_resolve_tenant_by_slug(p_tenant_slug VARCHAR)
RETURNS TABLE (
    tenant_id UUID,
    tenant_slug VARCHAR,
    tenant_name VARCHAR,
    tenant_features JSONB,
    customer_auth_enabled BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        t.id AS tenant_id,
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        COALESCE(t.config->'features', '{}'::jsonb) AS tenant_features,
        COALESCE((t.config->'features'->>'customer_auth')::boolean, false) AS customer_auth_enabled
    FROM tenants t
    WHERE LOWER(t.slug) = LOWER(TRIM(p_tenant_slug))
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
    LIMIT 1;
$$;

-- Resolves the owning tenant for a customer refresh token hash ONLY when the
-- tenant is ACTIVE, non-deleted, and has `features.customer_auth = true`.
CREATE OR REPLACE FUNCTION customer_auth_resolve_refresh_token(p_token_hash VARCHAR(64))
RETURNS TABLE (
    tenant_id UUID,
    tenant_features JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        rt.tenant_id,
        COALESCE(t.config->'features', '{}'::jsonb) AS tenant_features
    FROM customer_refresh_tokens rt
    INNER JOIN tenants t ON t.id = rt.tenant_id
    WHERE rt.token_hash = p_token_hash
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
      AND COALESCE((t.config->'features'->>'customer_auth')::boolean, false) = true
    LIMIT 1;
$$;

-- Resolves the owning tenant for an OAuth state hash ONLY when the tenant is
-- ACTIVE, non-deleted, and has `features.customer_auth = true`.
CREATE OR REPLACE FUNCTION customer_auth_resolve_oauth_state(p_state_hash VARCHAR(64))
RETURNS TABLE (
    tenant_id UUID,
    provider VARCHAR,
    tenant_features JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        st.tenant_id,
        st.provider,
        COALESCE(t.config->'features', '{}'::jsonb) AS tenant_features
    FROM customer_oauth_states st
    INNER JOIN tenants t ON t.id = st.tenant_id
    WHERE st.state_hash = p_state_hash
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
      AND COALESCE((t.config->'features'->>'customer_auth')::boolean, false) = true
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.customer_auth_resolve_tenant_by_slug(VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.customer_auth_resolve_refresh_token(VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.customer_auth_resolve_oauth_state(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_auth_configs TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_oauth_providers TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_accounts TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_identities TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_refresh_tokens TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_auth_tokens TO ikeda_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_oauth_states TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_tenant_by_slug(VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_refresh_token(VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_oauth_state(VARCHAR) TO ikeda_app;
    END IF;
END $$;
