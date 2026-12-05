-- ==============================================================================
-- IkedaDev Platform: Opt-in Public Calendar Availability
-- File: 20261205000001_calendar_public_schedule.sql
-- Description:
--   1. Adds opt-in `is_public BOOLEAN NOT NULL DEFAULT false` to `calendars`.
--   2. Adds bounded read-only SECURITY DEFINER function `resolve_public_calendar`
--      so unauthenticated public schedule lookups respect NOBYPASSRLS (`ikeda_app`)
--      and only resolve calendars explicitly marked `is_public = true` and active.
-- ==============================================================================

ALTER TABLE calendars
    ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION resolve_public_calendar(p_calendar_id UUID)
RETURNS TABLE (
    id UUID,
    tenant_id UUID,
    timezone VARCHAR(100),
    working_hours JSONB
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
    SELECT c.id, c.tenant_id, c.timezone, c.working_hours
    FROM calendars c
    WHERE c.id = p_calendar_id
      AND c.is_public = true
      AND c.deleted_at IS NULL
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_public_calendar(UUID) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION resolve_public_calendar(UUID) TO ikeda_app;
    END IF;
END
$$;
