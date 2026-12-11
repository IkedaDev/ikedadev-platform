-- ==============================================================================
-- IkedaDev Platform: Identity Service — SUSPENDED Tenant Admin Billing-Only Auth
-- File: 20261211000001_allow_suspended_tenant_admin_auth.sql
-- Description:
--   Allows `tenant:admin` (and `platform:admin`) users of a `SUSPENDED` tenant
--   to authenticate and refresh their portal session solely to regularize their
--   SaaS subscription in `MyPlanView` (enforced by `tenant_status` JWT claim
--   and BFF billing-only middleware).
--   - `staff` / `tenant:member` remain strictly blocked when tenant is `SUSPENDED`.
--   - `INACTIVE` and soft-deleted tenants remain strictly blocked for everyone.
--   - `authenticate_api_key` is intentionally UNCHANGED and continues to require
--     `t.status = 'ACTIVE'` so public websites stay offline while suspended.
-- ==============================================================================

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
      AND t.deleted_at IS NULL
      AND (
          t.status = 'ACTIVE'
          OR (
              t.status = 'SUSPENDED'
              AND ('tenant:admin' = ANY(u.roles) OR 'platform:admin' = ANY(u.roles))
          )
      )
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
    INNER JOIN tenant_users u ON u.id = rt.user_id AND u.tenant_id = rt.tenant_id
    WHERE rt.token_hash = p_token_hash
      AND t.deleted_at IS NULL
      AND u.is_active = true
      AND u.deleted_at IS NULL
      AND (
          t.status = 'ACTIVE'
          OR (
              t.status = 'SUSPENDED'
              AND ('tenant:admin' = ANY(u.roles) OR 'platform:admin' = ANY(u.roles))
          )
      )
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.auth_find_login_candidates(VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_resolve_refresh_token(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.auth_find_login_candidates(VARCHAR, VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.auth_resolve_refresh_token(VARCHAR) TO ikeda_app;
    END IF;
END $$;
