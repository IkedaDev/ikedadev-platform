-- ==============================================================================
-- IkedaDev Platform: Inventory Service Idempotency Request Hash
-- File: 0002_add_idempotency_request_hash.sql
-- Database: inventory_db
-- Description:
--   Adds nullable SHA-256 `request_hash` (VARCHAR(64)) to `stock_movements`
--   and `stock_reservations` to detect Idempotency-Key reuse with a different
--   payload (409 Conflict). Existing rows remain compatible (`DEFAULT NULL`)
--   without mutating append-only rows or altering RLS policies.
-- ==============================================================================

ALTER TABLE stock_movements
    ADD COLUMN IF NOT EXISTS request_hash VARCHAR(64) DEFAULT NULL;

ALTER TABLE stock_reservations
    ADD COLUMN IF NOT EXISTS request_hash VARCHAR(64) DEFAULT NULL;
