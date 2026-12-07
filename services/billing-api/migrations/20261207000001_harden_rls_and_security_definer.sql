-- ==============================================================================
-- Hardening: Strict RLS on gateway_webhook_events & SECURITY DEFINER grants
-- ==============================================================================

-- 1. Tighten RLS policy on gateway_webhook_events so NO tenant session can read,
--    update, or delete rows with tenant_id IS NULL (unresolved payloads).
DROP POLICY IF EXISTS tenant_isolation_gateway_webhook_events ON gateway_webhook_events;

CREATE POLICY tenant_isolation_gateway_webhook_events ON gateway_webhook_events
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- 2. Minimal SECURITY DEFINER helpers for pre-resolution (tenant_id IS NULL)
--    webhook event ingestion and status updates under ikeda_app (NOBYPASSRLS).
--    Also supports retrying previously FAILED events on provider retry.
CREATE OR REPLACE FUNCTION public.ingest_unresolved_gateway_webhook_event(
    p_id UUID,
    p_provider VARCHAR(32),
    p_provider_event_id VARCHAR(255),
    p_event_type VARCHAR(100),
    p_signature_valid BOOLEAN,
    p_processing_status VARCHAR(20),
    p_payload JSONB,
    p_error_message TEXT,
    p_received_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    INSERT INTO gateway_webhook_events (
        id, tenant_id, provider, provider_event_id, event_type,
        signature_valid, processing_status, payload, error_message, received_at
    )
    VALUES (
        p_id, NULL, p_provider, p_provider_event_id, p_event_type,
        p_signature_valid, p_processing_status, p_payload, p_error_message, p_received_at
    )
    ON CONFLICT (provider, provider_event_id) DO UPDATE
        SET processing_status = EXCLUDED.processing_status,
            signature_valid = EXCLUDED.signature_valid,
            payload = EXCLUDED.payload,
            error_message = NULL,
            received_at = EXCLUDED.received_at,
            processed_at = NULL
        WHERE gateway_webhook_events.processing_status = 'FAILED'
          AND gateway_webhook_events.tenant_id IS NULL
    RETURNING id;
$$;

CREATE OR REPLACE FUNCTION public.update_unresolved_gateway_webhook_status(
    p_event_id UUID,
    p_status VARCHAR(20),
    p_error_message TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    UPDATE gateway_webhook_events
    SET processing_status = p_status,
        error_message = p_error_message,
        processed_at = NOW()
    WHERE id = p_event_id
      AND tenant_id IS NULL;
$$;

-- 3. Revoke PUBLIC execute on all SECURITY DEFINER functions and grant strictly to ikeda_app
REVOKE ALL ON FUNCTION public.resolve_billing_webhook_context(UUID, VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authenticate_api_key(VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ingest_unresolved_gateway_webhook_event(UUID, VARCHAR, VARCHAR, VARCHAR, BOOLEAN, VARCHAR, JSONB, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_unresolved_gateway_webhook_status(UUID, VARCHAR, TEXT) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.resolve_billing_webhook_context(UUID, VARCHAR, VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.ingest_unresolved_gateway_webhook_event(UUID, VARCHAR, VARCHAR, VARCHAR, BOOLEAN, VARCHAR, JSONB, TEXT, TIMESTAMPTZ) TO ikeda_app;
        GRANT EXECUTE ON FUNCTION public.update_unresolved_gateway_webhook_status(UUID, VARCHAR, TEXT) TO ikeda_app;
    END IF;
END $$;
