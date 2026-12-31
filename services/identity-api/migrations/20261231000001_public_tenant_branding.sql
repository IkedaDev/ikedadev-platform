-- ==============================================================================
-- IkedaDev Platform: Public Tenant Branding Pre-Auth Lookup (SECURITY DEFINER)
-- File: 20261231000001_public_tenant_branding.sql
-- Description:
--   Adds a minimal SECURITY DEFINER function returning ONLY public branding
--   fields (`name` and `config->'branding'`) for ACTIVE, non-deleted tenants
--   matched by slug. Prevents any exposure of tenant_id, status, features,
--   billing, or internal config keys.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_public_tenant_branding_by_slug(p_slug VARCHAR)
RETURNS TABLE (
    tenant_name VARCHAR,
    branding_config JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        t.name AS tenant_name,
        COALESCE(t.config -> 'branding', '{}'::jsonb) AS branding_config
    FROM public.tenants t
    WHERE LOWER(t.slug) = LOWER(TRIM(p_slug))
      AND t.status = 'ACTIVE'
      AND t.deleted_at IS NULL
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_tenant_branding_by_slug(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.get_public_tenant_branding_by_slug(VARCHAR) TO ikeda_app;
    END IF;
END $$;
