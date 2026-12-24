-- Index on idempotency_keys(expires_at) to support efficient periodic expiration sweeps.
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
    ON idempotency_keys (expires_at);
