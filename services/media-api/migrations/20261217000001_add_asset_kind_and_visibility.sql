-- ==============================================================================
-- IkedaDev Platform: Media Service — Policy-Driven Asset Kind & Visibility
-- File: 20261217000001_add_asset_kind_and_visibility.sql
-- Description:
--   Additive migration preparing `media_assets` for extensible asset kinds
--   (IMAGE, DOCUMENT, AUDIO, VIDEO) and future private visibility (PUBLIC/PRIVATE).
--   Existing RLS policies (`tenant_isolation_media_assets`) and `ikeda_app` grants
--   continue covering the entire table without modification.
-- ==============================================================================

ALTER TABLE media_assets
    ADD COLUMN IF NOT EXISTS asset_kind VARCHAR(20) NOT NULL DEFAULT 'IMAGE'
        CHECK (asset_kind IN ('IMAGE', 'DOCUMENT', 'AUDIO', 'VIDEO')),
    ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'PUBLIC'
        CHECK (visibility IN ('PUBLIC', 'PRIVATE'));

CREATE INDEX IF NOT EXISTS idx_media_assets_tenant_kind_ready
    ON media_assets (tenant_id, asset_kind, created_at DESC)
    WHERE deleted_at IS NULL AND status = 'READY';
