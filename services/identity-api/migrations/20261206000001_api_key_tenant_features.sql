-- ==============================================================================
-- IkedaDev Platform: API Key Tenant Features (1 API : N Commercial Modules)
-- File: 20261206000001_api_key_tenant_features.sql
-- Description:
--   Updates `public.authenticate_api_key(VARCHAR)` to also return the owning
--   tenant's `config->'features'` JSONB object so downstream Rust microservices
--   can enforce commercial module entitlements statelessly without inter-service
--   HTTP calls. Preserves all prior security hardening (SECURITY DEFINER,
--   SET search_path = public, ACTIVE non-deleted tenant, active non-revoked
--   non-expired key, REVOKE FROM PUBLIC, GRANT EXECUTE to ikeda_app & api_key_reader).
-- ==============================================================================

DROP FUNCTION IF EXISTS public.authenticate_api_key(VARCHAR);

CREATE FUNCTION public.authenticate_api_key(p_key_hash VARCHAR(64))
RETURNS TABLE (
    tenant_id UUID,
    scopes TEXT[],
    tenant_features JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        k.tenant_id,
        k.scopes,
        COALESCE(t.config->'features', '{}'::jsonb) AS tenant_features
    FROM api_keys k
    INNER JOIN tenants t ON t.id = k.tenant_id
    WHERE k.key_hash = p_key_hash
      AND k.is_active = true
      AND k.revoked_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at > NOW())
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.authenticate_api_key(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'api_key_reader') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO api_key_reader;
    END IF;
END
$$;
