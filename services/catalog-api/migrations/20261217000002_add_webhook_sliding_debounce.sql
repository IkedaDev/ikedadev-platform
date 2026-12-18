-- ==============================================================================
-- IkedaDev Platform: Catalog API — Sliding Debounce for Catalog Webhooks
-- File: 20261217000002_add_webhook_sliding_debounce.sql
-- Description:
--   Adds `last_change_at` and `scheduled_for` to `catalog_webhooks` to support
--   callback-deferred sliding debounce with anti-starvation ceiling and
--   anti-amplification protection. Existing RLS policies and `ikeda_app` grants
--   continue covering the full table.
-- ==============================================================================

ALTER TABLE catalog_webhooks
    ADD COLUMN IF NOT EXISTS last_change_at TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ DEFAULT NULL;

UPDATE catalog_webhooks
SET last_change_at = COALESCE(last_change_at, pending_since)
WHERE pending_since IS NOT NULL;
