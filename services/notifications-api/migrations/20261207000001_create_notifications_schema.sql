-- ============================================================================
-- IkedaDev Notifications API — Initial Multi-Tenant Schema with Strict RLS
-- Database: notifications_db
-- Channel v1: EMAIL (extensible via `channel` column for future transports)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. email_provider_configs
-- Stores per-tenant (and platform-scope) email transport configuration.
-- Sensitive credentials (API keys / SMTP password) are encrypted at rest via
-- AES-256-GCM in `credentials_encrypted` and NEVER returned in HTTP responses.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_provider_configs (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL,
    scope                 VARCHAR(16) NOT NULL CHECK (scope IN ('PLATFORM', 'TENANT')),
    channel               VARCHAR(32) NOT NULL DEFAULT 'EMAIL' CHECK (channel IN ('EMAIL')),
    provider              VARCHAR(32) NOT NULL CHECK (provider IN ('RESEND', 'POSTMARK', 'SMTP')),
    from_email            VARCHAR(255) NOT NULL,
    from_name             VARCHAR(120),
    reply_to              VARCHAR(255),
    config_public         JSONB NOT NULL DEFAULT '{}'::jsonb,
    credentials_encrypted TEXT,
    credentials_hint      VARCHAR(64),
    is_active             BOOLEAN NOT NULL DEFAULT true,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_email_provider_configs_tenant_scope_channel
        UNIQUE (tenant_id, scope, channel)
);

CREATE INDEX IF NOT EXISTS idx_email_provider_configs_tenant
    ON email_provider_configs (tenant_id, scope);

ALTER TABLE email_provider_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_provider_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS email_provider_configs_tenant_isolation ON email_provider_configs;
CREATE POLICY email_provider_configs_tenant_isolation ON email_provider_configs
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- 2. email_templates
-- Domain-agnostic reusable email templates with safe `{{variable}}` interpolation.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_templates (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    scope       VARCHAR(16) NOT NULL CHECK (scope IN ('PLATFORM', 'TENANT')),
    key         VARCHAR(100) NOT NULL,
    name        VARCHAR(160) NOT NULL,
    subject     TEXT NOT NULL,
    html_body   TEXT NOT NULL,
    text_body   TEXT,
    is_active   BOOLEAN NOT NULL DEFAULT true,
    metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_email_templates_tenant_scope_key_active
    ON email_templates (tenant_id, scope, key)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_email_templates_tenant
    ON email_templates (tenant_id, scope, created_at DESC)
    WHERE deleted_at IS NULL;

ALTER TABLE email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_templates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS email_templates_tenant_isolation ON email_templates;
CREATE POLICY email_templates_tenant_isolation ON email_templates
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- 3. email_deliveries
-- Immutable audit/delivery log of every outbound email attempt.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_deliveries (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL,
    scope               VARCHAR(16) NOT NULL CHECK (scope IN ('PLATFORM', 'TENANT')),
    channel             VARCHAR(32) NOT NULL DEFAULT 'EMAIL' CHECK (channel IN ('EMAIL')),
    target_tenant_id    UUID,
    provider            VARCHAR(32) NOT NULL CHECK (provider IN ('RESEND', 'POSTMARK', 'SMTP')),
    from_email          VARCHAR(255) NOT NULL,
    to_emails           TEXT[] NOT NULL,
    cc_emails           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    bcc_emails          TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    reply_to            VARCHAR(255),
    subject             TEXT NOT NULL,
    template_key        VARCHAR(100),
    status              VARCHAR(24) NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
    provider_message_id VARCHAR(255),
    error_message       TEXT,
    idempotency_key     VARCHAR(255),
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at             TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_tenant_created
    ON email_deliveries (tenant_id, scope, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_tenant_status
    ON email_deliveries (tenant_id, status);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_target_tenant
    ON email_deliveries (tenant_id, target_tenant_id)
    WHERE target_tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_email_deliveries_idempotency
    ON email_deliveries (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

ALTER TABLE email_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_deliveries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS email_deliveries_tenant_isolation ON email_deliveries;
CREATE POLICY email_deliveries_tenant_isolation ON email_deliveries
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- 4. notification_idempotency_keys
-- Prevents duplicate email sends on client/cron retries.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_idempotency_keys (
    tenant_id       UUID NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    delivery_id     UUID NOT NULL REFERENCES email_deliveries(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_idempotency_tenant
    ON notification_idempotency_keys (tenant_id, created_at DESC);

ALTER TABLE notification_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_idempotency_keys FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_idempotency_keys_tenant_isolation ON notification_idempotency_keys;
CREATE POLICY notification_idempotency_keys_tenant_isolation ON notification_idempotency_keys
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
