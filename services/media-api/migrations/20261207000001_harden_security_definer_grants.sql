-- Harden SECURITY DEFINER execute privileges (revoke PUBLIC, grant strictly to ikeda_app)
REVOKE ALL ON FUNCTION public.authenticate_api_key(VARCHAR) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO ikeda_app;
    END IF;
END $$;
