-- ==============================================================================
-- Content API — Hybrid Deploy Hooks (IMMEDIATE | DEBOUNCED | MANUAL)
-- Preserves IMMEDIATE for pre-existing webhooks, defaults new rows to DEBOUNCED.
-- ==============================================================================

ALTER TABLE publish_webhooks
    ADD COLUMN IF NOT EXISTS trigger_mode VARCHAR(20) NOT NULL DEFAULT 'IMMEDIATE',
    ADD COLUMN IF NOT EXISTS cooldown_seconds INTEGER NOT NULL DEFAULT 300,
    ADD COLUMN IF NOT EXISTS pending_since TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS pending_changes_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE publish_webhooks
    ALTER COLUMN trigger_mode SET DEFAULT 'DEBOUNCED';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_publish_webhooks_trigger_mode'
    ) THEN
        ALTER TABLE publish_webhooks
            ADD CONSTRAINT chk_publish_webhooks_trigger_mode
            CHECK (trigger_mode IN ('IMMEDIATE', 'DEBOUNCED', 'MANUAL'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_publish_webhooks_cooldown_seconds'
    ) THEN
        ALTER TABLE publish_webhooks
            ADD CONSTRAINT chk_publish_webhooks_cooldown_seconds
            CHECK (cooldown_seconds BETWEEN 30 AND 3600);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_publish_webhooks_pending_changes_count'
    ) THEN
        ALTER TABLE publish_webhooks
            ADD CONSTRAINT chk_publish_webhooks_pending_changes_count
            CHECK (pending_changes_count >= 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_publish_webhooks_pending
    ON publish_webhooks (tenant_id)
    WHERE deleted_at IS NULL AND pending_since IS NOT NULL;
