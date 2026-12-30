-- ==============================================================================
-- Identity API — Tenant Website Deployments (`tenant_deployments`)
-- Tracks per-tenant Cloudflare Workers site provisioning state, domains,
-- runtime mode (`static-only` | `hybrid-worker`), and future Cloudflare for SaaS
-- / `SHARED_EDGE_ENGINE` metadata.
-- Enforces strict tenant isolation (ENABLE + FORCE ROW LEVEL SECURITY for
-- `ikeda_app`) and anti-hijack partial unique indexes across active deployments.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS tenant_deployments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    deployment_mode VARCHAR(32) NOT NULL DEFAULT 'DEDICATED_WORKER'
        CHECK (deployment_mode IN ('DEDICATED_WORKER', 'SHARED_EDGE_ENGINE')),
    template_id VARCHAR(100) NOT NULL,
    site_tier VARCHAR(24) NOT NULL DEFAULT 'template'
        CHECK (site_tier IN ('template', 'semi-custom', 'enterprise')),
    runtime_mode VARCHAR(24) NOT NULL DEFAULT 'static-only'
        CHECK (runtime_mode IN ('static-only', 'hybrid-worker')),
    worker_name VARCHAR(63) NOT NULL,
    site_theme VARCHAR(64) NOT NULL DEFAULT 'default',
    default_domain VARCHAR(255) NOT NULL,
    custom_domain VARCHAR(255) DEFAULT NULL,
    custom_domain_status VARCHAR(24) NOT NULL DEFAULT 'NONE'
        CHECK (custom_domain_status IN ('NONE', 'PENDING_DNS', 'ACTIVE', 'ERROR')),
    custom_hostname_id VARCHAR(128) DEFAULT NULL,
    custom_domain_verification JSONB DEFAULT NULL,
    cloudflare_trigger_uuid VARCHAR(128) DEFAULT NULL,
    provisioned_api_key_id UUID DEFAULT NULL,
    provisioning_status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
        CHECK (provisioning_status IN ('PENDING', 'PROVISIONING', 'ACTIVE', 'FAILED', 'DEPROVISIONED')),
    last_provisioned_at TIMESTAMPTZ DEFAULT NULL,
    last_error TEXT DEFAULT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
);

-- One active deployment record per tenant
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_deployments_tenant_active
    ON tenant_deployments (tenant_id)
    WHERE deleted_at IS NULL;

-- Anti-hijack: physically impossible for two active tenants to share a Worker name
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_deployments_worker_name_active
    ON tenant_deployments (worker_name)
    WHERE deleted_at IS NULL;

-- Anti-hijack: physically impossible for two active tenants to share a default domain
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_deployments_default_domain_active
    ON tenant_deployments (default_domain)
    WHERE deleted_at IS NULL;

-- Anti-hijack: physically impossible for two active tenants to share a custom domain
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_deployments_custom_domain_active
    ON tenant_deployments (custom_domain)
    WHERE custom_domain IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE tenant_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_deployments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_tenant_deployments ON tenant_deployments;
CREATE POLICY tenant_isolation_tenant_deployments ON tenant_deployments
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tenant_deployments TO ikeda_app;
    END IF;
END
$$;
