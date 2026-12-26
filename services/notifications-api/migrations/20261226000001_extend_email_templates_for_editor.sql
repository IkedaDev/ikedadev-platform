-- ============================================================================
-- IkedaDev Notifications API — Extend `email_templates` for Custom Overrides,
-- Multi-Channel Support, and Future Visual Block Editor (Dual-Representation)
-- Additive migration (zero downtime, preserves strict PostgreSQL RLS).
-- ============================================================================

ALTER TABLE email_templates
    ADD COLUMN IF NOT EXISTS channel VARCHAR(30) NOT NULL DEFAULT 'email';

ALTER TABLE email_templates
    ADD COLUMN IF NOT EXISTS editor_mode VARCHAR(20) NOT NULL DEFAULT 'SIMPLE';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_email_templates_editor_mode'
    ) THEN
        ALTER TABLE email_templates
            ADD CONSTRAINT chk_email_templates_editor_mode
            CHECK (editor_mode IN ('SIMPLE', 'BLOCKS'));
    END IF;
END $$;

ALTER TABLE email_templates
    ADD COLUMN IF NOT EXISTS design_json JSONB DEFAULT NULL;

DROP INDEX IF EXISTS uq_email_templates_tenant_scope_key_active;

CREATE UNIQUE INDEX IF NOT EXISTS uq_email_templates_tenant_scope_channel_key_active
    ON email_templates (tenant_id, scope, channel, key)
    WHERE deleted_at IS NULL;

-- Ensure RLS remains strictly enabled and forced on email_templates
ALTER TABLE email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_templates FORCE ROW LEVEL SECURITY;
