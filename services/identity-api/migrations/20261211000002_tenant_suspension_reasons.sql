-- ==============================================================================
-- IkedaDev Platform: Identity Service — Multi-Reason Tenant Suspension Guard
-- File: 20261211000002_tenant_suspension_reasons.sql
-- Description:
--   1. Adds `suspension_reasons TEXT[] NOT NULL DEFAULT '{}'` to `tenants` so
--      independent suspension sources (`BILLING`, `ADMIN`, `MAINTENANCE`,
--      `ABUSE`, or custom UPPER_SNAKE_CASE codes) never overwrite each other.
--   2. Backfills existing `SUSPENDED` non-deleted tenants with `ARRAY['ADMIN']`.
--   3. Adds pre-RLS `SECURITY DEFINER` function
--      `public.resolve_tenant_status_by_api_key(VARCHAR)` powering
--      `GET /v1/tenants/me/status` (returns only `status` and
--      `suspension_reasons` for `ACTIVE` or `SUSPENDED` non-deleted tenants
--      with a valid active, non-revoked, non-expired API key).
--   4. Leaves `public.authenticate_api_key(VARCHAR)` strictly unchanged
--      (`t.status = 'ACTIVE'`) so domain APIs remain blocked while suspended.
-- ==============================================================================

ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS suspension_reasons TEXT[] NOT NULL DEFAULT '{}';

UPDATE tenants
SET suspension_reasons = ARRAY['ADMIN']
WHERE status = 'SUSPENDED'
  AND deleted_at IS NULL
  AND cardinality(suspension_reasons) = 0;

CREATE OR REPLACE FUNCTION public.resolve_tenant_status_by_api_key(p_key_hash VARCHAR(64))
RETURNS TABLE (
    status VARCHAR(20),
    suspension_reasons TEXT[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        t.status,
        t.suspension_reasons
    FROM api_keys k
    INNER JOIN tenants t ON t.id = k.tenant_id
    WHERE k.key_hash = p_key_hash
      AND k.is_active = true
      AND k.revoked_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at > NOW())
      AND t.deleted_at IS NULL
      AND t.status IN ('ACTIVE', 'SUSPENDED')
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_tenant_status_by_api_key(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.resolve_tenant_status_by_api_key(VARCHAR) TO ikeda_app;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'api_key_reader') THEN
        GRANT EXECUTE ON FUNCTION public.resolve_tenant_status_by_api_key(VARCHAR) TO api_key_reader;
    END IF;
END
$$;
