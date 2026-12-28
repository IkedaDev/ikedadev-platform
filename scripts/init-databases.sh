#!/bin/sh
set -eu

# ==============================================================================
# IkedaDev Platform — Local PostgreSQL Multi-Database Initialization
# Runs automatically via /docker-entrypoint-initdb.d/ on fresh Postgres volumes.
#
# Resolves target databases automatically from:
#   1. Explicit IKEDA_DATABASES (space-separated list), OR
#   2. IKEDA_FEATURES (Cargo feature list: "lite", "full", or comma-separated modules), OR
#   3. Default: all 8 service databases.
# ==============================================================================

resolve_databases_from_features() {
    features_csv="$1"
    dbs=""
    old_ifs="$IFS"
    IFS=','
    for feat in $features_csv; do
        feat="$(printf '%s' "$feat" | tr -d '[:space:]')"
        case "$feat" in
            full)
                dbs="$dbs events_db crm_db identity_db catalog_db bookings_db content_db media_db billing_db notifications_db offers_db inventory_db telemetry_db"
                ;;
            lite)
                dbs="$dbs events_db crm_db identity_db catalog_db bookings_db content_db media_db billing_db notifications_db offers_db inventory_db"
                ;;
            identity)      dbs="$dbs identity_db" ;;
            crm)           dbs="$dbs crm_db" ;;
            events)        dbs="$dbs events_db" ;;
            catalog)       dbs="$dbs catalog_db" ;;
            bookings)      dbs="$dbs bookings_db" ;;
            content)       dbs="$dbs content_db" ;;
            media)         dbs="$dbs media_db" ;;
            telemetry)     dbs="$dbs telemetry_db" ;;
            billing)       dbs="$dbs billing_db" ;;
            notifications) dbs="$dbs notifications_db" ;;
            offers)        dbs="$dbs offers_db" ;;
            inventory)     dbs="$dbs inventory_db" ;;
        esac
    done
    IFS="$old_ifs"
    # Always ensure identity_db exists and deduplicate
    dbs="$dbs identity_db"
    printf '%s\n' $dbs | awk '!seen[$0]++' | tr '\n' ' '
}

if [ -n "${IKEDA_DATABASES:-}" ]; then
    TARGET_DATABASES="$IKEDA_DATABASES"
elif [ -n "${IKEDA_FEATURES:-}" ]; then
    TARGET_DATABASES="$(resolve_databases_from_features "$IKEDA_FEATURES")"
else
    TARGET_DATABASES="events_db crm_db identity_db catalog_db bookings_db telemetry_db content_db media_db billing_db notifications_db offers_db inventory_db"
fi

echo ">>> [init-databases] Ensuring target service databases exist: $TARGET_DATABASES"
for db_name in $TARGET_DATABASES; do
    if [ "$db_name" = "$POSTGRES_DB" ]; then
        continue
    fi
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
        SELECT 'CREATE DATABASE ${db_name}'
        WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${db_name}')\gexec
EOSQL
done

apply_migrations() {
    db_name="$1"
    dir_path="$2"

    if [ ! -d "$dir_path" ]; then
        echo ">>> [init-databases] Warning: migration directory $dir_path not found, skipping $db_name"
        return
    fi

    for sql_file in "$dir_path"/*.sql; do
        [ -e "$sql_file" ] || continue
        echo ">>> [init-databases] Applying $(basename "$sql_file") to $db_name..."
        psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db_name" -f "$sql_file"
    done
}

echo ">>> [init-databases] Creating dedicated NOBYPASSRLS application role (ikeda_app)..."
APP_DB_USER="${IKEDA_APP_USER:-ikeda_app}"
APP_DB_PASSWORD="${IKEDA_APP_PASSWORD:-ikeda_app_password}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v app_user="$APP_DB_USER" \
    -v app_password="$APP_DB_PASSWORD" <<-'EOSQL'
    SELECT set_config('init.app_user', :'app_user', false);
    SELECT set_config('init.app_password', :'app_password', false);
    DO $$
    DECLARE
        v_user TEXT := current_setting('init.app_user');
        v_pass TEXT := current_setting('init.app_password');
    BEGIN
        IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = v_user) THEN
            EXECUTE format(
                'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
                v_user,
                v_pass
            );
        ELSE
            EXECUTE format(
                'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
                v_user,
                v_pass
            );
        END IF;
    END
    $$;
EOSQL

grant_app_privileges() {
    db_name="$1"
    echo ">>> [init-databases] Granting least-privilege NOBYPASSRLS access on $db_name to $APP_DB_USER..."
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db_name" \
        -v db_name="$db_name" \
        -v app_user="$APP_DB_USER" <<-'EOSQL'
        GRANT CONNECT ON DATABASE :"db_name" TO :"app_user";
        GRANT USAGE ON SCHEMA public TO :"app_user";
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_user";
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";
        ALTER DEFAULT PRIVILEGES IN SCHEMA public
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
        ALTER DEFAULT PRIVILEGES IN SCHEMA public
            GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
        SELECT set_config('init.app_user', :'app_user', false);
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'authenticate_api_key'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.authenticate_api_key(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'auth_find_login_candidates'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.auth_find_login_candidates(VARCHAR, VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'auth_resolve_refresh_token'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.auth_resolve_refresh_token(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'resolve_public_calendar'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.resolve_public_calendar(UUID) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'resolve_billing_webhook_context'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.resolve_billing_webhook_context(UUID, VARCHAR, VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'list_all_platform_subscriptions'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.list_all_platform_subscriptions() TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'ingest_unresolved_gateway_webhook_event'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.ingest_unresolved_gateway_webhook_event(UUID, VARCHAR, VARCHAR, VARCHAR, BOOLEAN, VARCHAR, JSONB, TEXT, TIMESTAMPTZ) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'update_unresolved_gateway_webhook_status'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.update_unresolved_gateway_webhook_status(UUID, VARCHAR, TEXT) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'resolve_tenant_status_by_api_key'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.resolve_tenant_status_by_api_key(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'auth_find_password_reset_candidates'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.auth_find_password_reset_candidates(VARCHAR, VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'auth_resolve_password_reset_token'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.auth_resolve_password_reset_token(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'customer_auth_resolve_tenant_by_slug'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_tenant_by_slug(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'customer_auth_resolve_refresh_token'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_refresh_token(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = 'customer_auth_resolve_oauth_state'
            ) THEN
                EXECUTE format(
                    'GRANT EXECUTE ON FUNCTION public.customer_auth_resolve_oauth_state(VARCHAR) TO %I',
                    current_setting('init.app_user')
                );
            END IF;
        END
        $$;
EOSQL
}

for db_name in $TARGET_DATABASES; do
    case "$db_name" in
        events_db)    apply_migrations "events_db"    "/migrations/events" ;;
        crm_db)       apply_migrations "crm_db"       "/migrations/crm" ;;
        identity_db)  apply_migrations "identity_db"  "/migrations/identity" ;;
        catalog_db)   apply_migrations "catalog_db"   "/migrations/catalog" ;;
        bookings_db)  apply_migrations "bookings_db"  "/migrations/bookings" ;;
        telemetry_db) apply_migrations "telemetry_db" "/migrations/telemetry" ;;
        content_db)   apply_migrations "content_db"   "/migrations/content" ;;
        media_db)         apply_migrations "media_db"         "/migrations/media" ;;
        billing_db)       apply_migrations "billing_db"       "/migrations/billing" ;;
        notifications_db) apply_migrations "notifications_db" "/migrations/notifications" ;;
        offers_db)        apply_migrations "offers_db"        "/migrations/offers" ;;
        inventory_db)     apply_migrations "inventory_db"     "/migrations/inventory" ;;
    esac
    grant_app_privileges "$db_name"
done

# Seed deterministic local dev tenant, M2M API key, and Native Auth Argon2id demo users in identity_db
DEV_TENANT_ID="11111111-1111-4111-8111-111111111111"
DEV_API_KEY="${LOCAL_DEV_API_KEY:-ik_live_dev_tenant_portal_local_2026}"
DEV_API_KEY_PREFIX="$(printf '%s' "$DEV_API_KEY" | cut -c1-16)"
DEV_API_KEY_HASH="$(printf '%s' "$DEV_API_KEY" | sha256sum | awk '{print $1}')"

# Argon2id (m=19456, t=2, p=1) hashes for Admin123! and Staff123!
ADMIN_PASSWORD_HASH='$argon2id$v=19$m=19456,t=2,p=1$n34I8lcp7P62lgCPuqzTlQ$3lxBbhv5DVLgmmp3HGbRvxurHfNs/P3fER7kWuSNvHk'
STAFF_PASSWORD_HASH='$argon2id$v=19$m=19456,t=2,p=1$FF5x+P6YyqOCy2nfjjXwQg$RsO3gz74+IZ8ZfN0p021dv3N3Gr0wWkCP3vgbL2oz90'

echo ">>> [init-databases] Seeding local dev tenant, API key & Native Auth demo users in identity_db..."
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "identity_db" \
    -v dev_tenant_id="$DEV_TENANT_ID" \
    -v dev_api_key_prefix="$DEV_API_KEY_PREFIX" \
    -v dev_api_key_hash="$DEV_API_KEY_HASH" \
    -v admin_hash="$ADMIN_PASSWORD_HASH" \
    -v staff_hash="$STAFF_PASSWORD_HASH" <<-'EOSQL'
    BEGIN;
    INSERT INTO tenants (id, slug, name, status, config)
    VALUES (
        :'dev_tenant_id'::uuid,
        'demo-tenant',
        'Demo Tenant Local',
        'ACTIVE',
        '{"env": "local"}'::jsonb
    )
    ON CONFLICT (id) DO NOTHING;

    SELECT set_config('app.current_tenant', :'dev_tenant_id', true);

    INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
    VALUES (
        :'dev_tenant_id'::uuid,
        'Local Tenant Portal BFF Key',
        :'dev_api_key_prefix',
        :'dev_api_key_hash',
        ARRAY['tenant:admin', 'platform:admin', 'events:write', 'crm:write', 'catalog:write', 'identity:write', 'bookings:write', 'telemetry:read', 'telemetry:write', 'content:read', 'content:write', 'content:publish', 'media:read', 'media:write', 'media:delete', 'billing:read', 'billing:write', 'billing:refund', 'billing:gateways:write', 'notifications:read', 'notifications:send', 'notifications:config:write', 'offers:read', 'offers:redeem', 'offers:write'],
        true
    )
    ON CONFLICT (key_hash) DO NOTHING;

    INSERT INTO tenant_users (id, tenant_id, email, full_name, roles, is_active, password_hash, password_updated_at, must_change_password)
    VALUES (
        '22222222-2222-4222-8222-222222222222',
        :'dev_tenant_id'::uuid,
        'admin@demo.ikedadev.com',
        'Admin Demo Tenant',
        ARRAY['platform:admin', 'tenant:admin', 'events:write', 'crm:write', 'catalog:write', 'identity:write', 'bookings:write', 'telemetry:read', 'telemetry:write', 'content:read', 'content:write', 'content:publish', 'media:read', 'media:write', 'media:delete', 'billing:read', 'billing:write', 'billing:refund', 'billing:gateways:write', 'notifications:read', 'notifications:send', 'notifications:config:write', 'offers:read', 'offers:redeem', 'offers:write'],
        true,
        :'admin_hash',
        NOW(),
        false
    )
    ON CONFLICT (id) DO UPDATE
    SET password_hash = COALESCE(tenant_users.password_hash, EXCLUDED.password_hash),
        password_updated_at = COALESCE(tenant_users.password_updated_at, NOW());

    INSERT INTO tenant_users (id, tenant_id, email, full_name, roles, is_active, password_hash, password_updated_at, must_change_password)
    VALUES (
        '33333333-3333-4333-8333-333333333333',
        :'dev_tenant_id'::uuid,
        'staff@demo.ikedadev.com',
        'Staff Demo Tenant',
        ARRAY['tenant:member', 'events:write', 'crm:write', 'bookings:write', 'telemetry:read', 'telemetry:write', 'content:read', 'content:write', 'media:read', 'media:write'],
        true,
        :'staff_hash',
        NOW(),
        false
    )
    ON CONFLICT (id) DO UPDATE
    SET password_hash = COALESCE(tenant_users.password_hash, EXCLUDED.password_hash),
        password_updated_at = COALESCE(tenant_users.password_updated_at, NOW());
    COMMIT;
EOSQL

echo ">>> [init-databases] Databases initialized and Native Auth demo users ready!"
