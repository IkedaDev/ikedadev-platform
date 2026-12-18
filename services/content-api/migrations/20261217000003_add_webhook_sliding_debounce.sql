-- ==============================================================================
-- IkedaDev Platform: Content API — Sliding Debounce for Publish Webhooks
-- File: 20261217000003_add_webhook_sliding_debounce.sql
-- Description:
--   Adds `last_change_at` and `scheduled_for` to `publish_webhooks` to support
--   callback-deferred sliding debounce with anti-starvation ceiling and
--   anti-amplification protection. Existing RLS policies and `ikeda_app` grants
--   continue covering the full table.
-- ==============================================================================

ALTER TABLE publish_webhooks
    ADD COLUMN IF NOT EXISTS last_change_at TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ DEFAULT NULL;

UPDATE publish_webhooks
SET last_change_at = COALESCE(last_change_at, pending_since)
WHERE pending_since IS NOT NULL;
