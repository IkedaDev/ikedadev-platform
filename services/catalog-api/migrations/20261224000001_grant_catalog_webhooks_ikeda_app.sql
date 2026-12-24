-- Ensure runtime application role `ikeda_app` has explicit CRUD privileges on `catalog_webhooks`.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalog_webhooks TO ikeda_app;
    END IF;
END
$$;
