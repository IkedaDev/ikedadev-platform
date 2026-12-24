-- ==============================================================================
-- IkedaDev Platform: Multi-Collaborator Web Calendars & Per-Calendar Contact
-- File: 20261224000001_calendar_multi_collaborator_web.sql
-- Description:
--   1. Adds additive multi-collaborator and web-visibility columns to `calendars`:
--      - owner_user_id UUID DEFAULT NULL (opaque reference to identity-api user)
--      - is_web_default BOOLEAN NOT NULL DEFAULT false
--      - public_label VARCHAR(120) DEFAULT NULL
--      - contact_phone VARCHAR(32) DEFAULT NULL
--      - display_order INTEGER NOT NULL DEFAULT 0
--   2. Safe backwards-compatible backfill: for any tenant that already has public
--      calendars (`is_public = true AND deleted_at IS NULL`) and none marked
--      `is_web_default = true`, promotes its earliest public calendar so existing
--      tenant websites continue working without env vars.
--   3. Adds partial unique index enforcing at most 1 web-default calendar per
--      `(tenant_id, owner_user_id)` and public lookup index for `GET /v1/public/calendars`.
-- ==============================================================================

ALTER TABLE calendars
    ADD COLUMN IF NOT EXISTS owner_user_id UUID DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS is_web_default BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS public_label VARCHAR(120) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(32) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;

-- Safe backfill: promote earliest active public calendar per tenant if none is web-default yet
WITH first_public AS (
    SELECT DISTINCT ON (tenant_id) id
    FROM calendars
    WHERE is_public = true
      AND deleted_at IS NULL
      AND tenant_id NOT IN (
          SELECT DISTINCT tenant_id
          FROM calendars
          WHERE is_web_default = true
            AND deleted_at IS NULL
      )
    ORDER BY tenant_id, created_at ASC, id ASC
)
UPDATE calendars
SET is_web_default = true,
    updated_at = NOW()
WHERE id IN (SELECT id FROM first_public);

CREATE UNIQUE INDEX IF NOT EXISTS uq_calendars_owner_web_default
    ON calendars (tenant_id, owner_user_id)
    WHERE owner_user_id IS NOT NULL AND is_web_default = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_calendars_web_public
    ON calendars (tenant_id, display_order ASC, created_at ASC)
    WHERE is_public = true AND is_web_default = true AND deleted_at IS NULL;

-- ==============================================================================
-- 4. Per-Tenant Calendar Settings (`whatsapp_mode`) with Strict RLS
-- ==============================================================================
CREATE TABLE IF NOT EXISTS calendar_settings (
    tenant_id UUID PRIMARY KEY,
    whatsapp_mode VARCHAR(20) NOT NULL DEFAULT 'GENERAL'
        CHECK (whatsapp_mode IN ('GENERAL', 'PER_CALENDAR')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE calendar_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_settings FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'calendar_settings'
          AND policyname = 'tenant_isolation_calendar_settings'
    ) THEN
        CREATE POLICY tenant_isolation_calendar_settings ON calendar_settings
            FOR ALL
            USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE ON TABLE calendar_settings TO ikeda_app;
    END IF;
END
$$;
