-- Hardening: restrict public.authenticate_api_key(VARCHAR) from PUBLIC
-- while preserving EXECUTE for ikeda_app and optional api_key_reader.
REVOKE ALL ON FUNCTION public.authenticate_api_key(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'api_key_reader') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO api_key_reader;
    END IF;
END
$$;

-- Support efficient periodic pruning of expired refresh tokens
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at
    ON refresh_tokens (expires_at);
