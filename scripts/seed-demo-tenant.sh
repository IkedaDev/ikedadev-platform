#!/bin/sh
set -eu

# ==============================================================================
# IkedaDev Platform — Idempotent Local Dev Seed: Kōan Studio (demo-showcase)
# Runs automatically via /docker-entrypoint-initdb.d/02_seed_demo_tenant.sh
# or manually via: docker exec -i ikedadev-lite-postgres sh < scripts/seed-demo-tenant.sh
#
# Security:
#   - Zero real passwords (uses local dev Argon2id hash for Admin123!).
#   - Zero production API keys in plaintext (only SHA-256 hash for local dev).
#   - Local dev API key for examples/demo-site/.env: ik_dev_koan_demo_site_local_2026
# ==============================================================================

PG_USER="${POSTGRES_USER:-postgres}"
KOAN_TENANT_ID="a1b2c3d4-0001-4000-8000-000000000001"
KOAN_CALENDAR_ID="a1b2c3d4-0002-4000-8000-000000000001"
# Local dev Argon2id (m=19456, t=2, p=1) hash for Admin123!
DEV_ADMIN_HASH='$argon2id$v=19$m=19456,t=2,p=1$n34I8lcp7P62lgCPuqzTlQ$3lxBbhv5DVLgmmp3HGbRvxurHfNs/P3fER7kWuSNvHk'

db_exists() {
    psql -U "$PG_USER" -d postgres -t -A -c "SELECT 1 FROM pg_database WHERE datname = '$1'" | grep -q 1
}

echo ">>> [seed-demo-tenant] Seeding Kōan Studio (demo-showcase) tenant (idempotent)..."

if db_exists "identity_db"; then
psql -v ON_ERROR_STOP=1 --username "$PG_USER" --dbname "identity_db" \
    -v koan_tenant_id="$KOAN_TENANT_ID" \
    -v admin_hash="$DEV_ADMIN_HASH" <<-'EOSQL'
BEGIN;
INSERT INTO tenants (id, slug, name, status, config)
VALUES (
    :'koan_tenant_id'::uuid,
    'demo-showcase',
    'Kōan Studio',
    'ACTIVE',
    '{
      "locale": {"currency": "CLP", "language": "es", "timezone": "America/Santiago"},
      "branding": {"displayName": "Kōan Studio", "logoUrl": "", "primaryColor": "#2d6a4f", "accentColor": "#1b4332", "themeMode": "light"},
      "features": {"crm": true, "catalog": true, "events": true, "bookings": true, "telemetry": true, "blog": true, "site_sections": true, "gallery": true, "media": true, "offers": true, "billing": true, "notifications": true, "customer_auth": true}
    }'::jsonb
)
ON CONFLICT (id) DO UPDATE
SET config = jsonb_set(
    COALESCE(tenants.config, '{}'::jsonb),
    '{features}',
    COALESCE(tenants.config->'features', '{}'::jsonb) || '{"offers": true, "billing": true, "notifications": true, "customer_auth": true}'::jsonb,
    true
);

SELECT set_config('app.current_tenant', :'koan_tenant_id', true);

INSERT INTO tenant_users (id, tenant_id, email, full_name, roles, is_active, password_hash, password_updated_at, must_change_password)
VALUES (
    'a1b2c3d4-0003-4000-8000-000000000001'::uuid,
    :'koan_tenant_id'::uuid,
    'admin@koanstudio.cl',
    'Administración Kōan Studio (Local Dev)',
    ARRAY['tenant:admin'],
    true,
    :'admin_hash',
    NOW(),
    false
)
ON CONFLICT (id) DO NOTHING;

-- SHA-256 of local dev key: ik_dev_koan_demo_site_local_2026
INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, scopes, is_active, expires_at, revoked_at)
VALUES (
    'a1b2c3d4-0004-4000-8000-000000000001'::uuid,
    :'koan_tenant_id'::uuid,
    'Kōan Demo Site (Astro Local Dev)',
    'ik_dev_koan',
    '81fa762399b49a7fa8fc97e8483e620d1b505fd6e75754245f4b51d832d1e7e3',
    ARRAY[
      'content:sections:read',
      'content:blog:read',
      'content:gallery:read',
      'catalog:read',
      'media:read',
      'events:read',
      'events:write',
      'crm:read',
      'crm:write',
      'bookings:read',
      'bookings:write',
      'offers:read',
      'billing:read',
      'billing:write',
      'notifications:send',
      'customer_auth:read',
      'customer_auth:write'
    ],
    true,
    NULL,
    NULL
)
ON CONFLICT (id) DO UPDATE
SET scopes = EXCLUDED.scopes,
    is_active = true,
    revoked_at = NULL;
COMMIT;
EOSQL
fi

if db_exists "crm_db"; then
psql -v ON_ERROR_STOP=1 --username "$PG_USER" --dbname "crm_db" \
    -v koan_tenant_id="$KOAN_TENANT_ID" <<-'EOSQL'
BEGIN;
SELECT set_config('app.current_tenant', :'koan_tenant_id', true);

INSERT INTO clients (id, tenant_id, full_name, email, phone, notes, is_active, metadata, tags)
VALUES
    (
      'a1b2c3d4-0010-4000-8000-000000000001'::uuid,
      :'koan_tenant_id'::uuid,
      'Valentina Morales',
      'valentina.morales@example.com',
      '+56 9 7456 1234',
      'Prefiere aromaterapia de lavanda y presión media.',
      true,
      '{}'::jsonb,
      '{}'::text[]
    ),
    (
      'a1b2c3d4-0010-4000-8000-000000000002'::uuid,
      :'koan_tenant_id'::uuid,
      'Matías Fuenzalida',
      'matias.fuenzalida@example.com',
      '+56 9 6321 9876',
      'Corredor amateur, sesiones mensuales de descarga muscular.',
      true,
      '{}'::jsonb,
      '{}'::text[]
    )
ON CONFLICT DO NOTHING;
COMMIT;
EOSQL
fi

if db_exists "events_db"; then
psql -v ON_ERROR_STOP=1 --username "$PG_USER" --dbname "events_db" \
    -v koan_tenant_id="$KOAN_TENANT_ID" \
    -v koan_calendar_id="$KOAN_CALENDAR_ID" <<-'EOSQL'
BEGIN;
SELECT set_config('app.current_tenant', :'koan_tenant_id', true);

INSERT INTO calendars (id, tenant_id, name, timezone, allow_overlaps, is_public, working_hours)
VALUES (
    :'koan_calendar_id'::uuid,
    :'koan_tenant_id'::uuid,
    'Agenda Principal — Kōan Studio',
    'America/Santiago',
    false,
    true,
    '{
      "mon": [{"start": "09:30", "end": "13:30"}, {"start": "15:00", "end": "19:30"}],
      "tue": [{"start": "09:30", "end": "13:30"}, {"start": "15:00", "end": "19:30"}],
      "wed": [{"start": "09:30", "end": "13:30"}, {"start": "15:00", "end": "19:30"}],
      "thu": [{"start": "09:30", "end": "13:30"}, {"start": "15:00", "end": "19:30"}],
      "fri": [{"start": "09:30", "end": "13:30"}, {"start": "15:00", "end": "19:30"}],
      "sat": [{"start": "10:00", "end": "14:00"}]
    }'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO events (id, tenant_id, calendar_id, title, starts_at, ends_at, timezone, status, metadata)
VALUES
    (
      'a1b2c3d4-0020-4000-8000-000000000001'::uuid,
      :'koan_tenant_id'::uuid,
      :'koan_calendar_id'::uuid,
      'Sesión reservada — Valentina Morales',
      date_trunc('day', NOW() + interval '1 day') + interval '14 hours',
      date_trunc('day', NOW() + interval '1 day') + interval '15 hours',
      'America/Santiago',
      'CONFIRMED',
      '{}'::jsonb
    ),
    (
      'a1b2c3d4-0020-4000-8000-000000000002'::uuid,
      :'koan_tenant_id'::uuid,
      :'koan_calendar_id'::uuid,
      'Bloqueo mantenimiento sala',
      date_trunc('day', NOW() + interval '2 days') + interval '16 hours',
      date_trunc('day', NOW() + interval '2 days') + interval '17 hours',
      'America/Santiago',
      'CONFIRMED',
      '{}'::jsonb
    )
ON CONFLICT (id) DO NOTHING;
COMMIT;
EOSQL
fi

if db_exists "catalog_db"; then
psql -v ON_ERROR_STOP=1 --username "$PG_USER" --dbname "catalog_db" \
    -v koan_tenant_id="$KOAN_TENANT_ID" <<-'EOSQL'
BEGIN;
SELECT set_config('app.current_tenant', :'koan_tenant_id', true);

INSERT INTO categories (id, tenant_id, parent_id, name, slug, description, display_order, is_active)
VALUES
    ('a1b2c3d4-0030-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, NULL, 'Terapias & Sesiones', 'terapias-y-sesiones', 'Sesiones corporales agendables en sala.', 0, true),
    ('a1b2c3d4-0030-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, NULL, 'Tienda Botánica', 'tienda-botanica', 'Cosmética natural y aromaterapia en pequeños lotes.', 1, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog_items (id, tenant_id, category_id, item_type, sku, name, description, image_url, gallery_urls, base_price, currency, tax_rate_bps, tax_included, duration_minutes, buffer_minutes, unit_of_measure, track_inventory, is_active, metadata)
VALUES
    ('a1b2c3d4-0031-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000001'::uuid, 'SERVICE', 'KOAN-SRV-001', 'Masaje Descontracturante Profundo', 'Trabajo focalizado en espalda, cuello y hombros para liberar nudos musculares y restaurar movilidad.', 'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1000&q=80', ARRAY['https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1000&q=80'], 45000, 'CLP', 0, true, 60, 15, NULL, false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000001'::uuid, 'SERVICE', 'KOAN-SRV-002', 'Ritual Aromaterapia & Piedras Calientes', 'Masaje envolvente de cuerpo completo con basalto tibio y mezcla personalizada de aceites esenciales.', 'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1000&q=80', '{}'::text[], 58000, 'CLP', 0, true, 75, 15, NULL, false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000003'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000001'::uuid, 'SERVICE', 'KOAN-SRV-003', 'Sesión de Reflexología Podal', 'Estimulación de puntos reflejos en pies y tobillos para aliviar fatiga y equilibrar el descanso.', 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?auto=format&fit=crop&w=1000&q=80', '{}'::text[], 34000, 'CLP', 0, true, 45, 10, NULL, false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000004'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000002'::uuid, 'PRODUCT', 'KOAN-PRD-001', 'Aceite Esencial de Lavanda Andina', 'Destilación al vapor 100% pura de lavanda cultivada en precordillera.', 'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1000&q=80', ARRAY['https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1000&q=80'], 18900, 'CLP', 0, true, NULL, 0, 'frasco', false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000005'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000002'::uuid, 'PRODUCT', 'KOAN-PRD-002', 'Infusión Botánica Calma Nocturna', 'Mezcla artesanal de melisa, manzanilla entera, tilo y pétalos de lavanda (45 g).', 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=1000&q=80', '{}'::text[], 12500, 'CLP', 0, true, NULL, 0, 'bolsa', false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000006'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000002'::uuid, 'PRODUCT', 'KOAN-PRD-003', 'Bálsamo Muscular Árnica & Romero', 'Ungüento sólido con macerado de árnica montana, romero y manteca de karité.', 'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1000&q=80', '{}'::text[], 16900, 'CLP', 0, true, NULL, 0, 'tarro', false, true, '{}'::jsonb),
    ('a1b2c3d4-0031-4000-8000-000000000007'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0030-4000-8000-000000000001'::uuid, 'BUNDLE',  'KOAN-BND-001', 'Pack Desconexión Total (Masaje 60m + Aceite Lavanda)', 'Combina una sesión de Masaje Descontracturante Profundo con Aceite Esencial de Lavanda Andina.', 'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1000&q=80', '{}'::text[], 57900, 'CLP', 0, true, NULL, 0, NULL, false, true, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog_item_variants (id, tenant_id, item_id, name, sku, price_override, duration_override, is_active)
VALUES
    ('a1b2c3d4-0032-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0031-4000-8000-000000000004'::uuid, 'Frasco 15 ml', 'KOAN-PRD-001-15', 18900, NULL, true),
    ('a1b2c3d4-0032-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0031-4000-8000-000000000004'::uuid, 'Frasco 30 ml', 'KOAN-PRD-001-30', 31900, NULL, true)
ON CONFLICT (id) DO NOTHING;
COMMIT;
EOSQL
fi

if db_exists "content_db"; then
psql -v ON_ERROR_STOP=1 --username "$PG_USER" --dbname "content_db" \
    -v koan_tenant_id="$KOAN_TENANT_ID" <<-'EOSQL'
BEGIN;
SELECT set_config('app.current_tenant', :'koan_tenant_id', true);

INSERT INTO site_sections (id, tenant_id, section_key, title, description, display_order, fields_schema, content, status, is_structure_locked, published_at)
VALUES
    ('a1b2c3d4-0040-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'hero', 'Portada Principal', 'Encabezado principal editable.', 0,
     '[{"key":"eyebrow","label":"Etiqueta superior","type":"text","required":false},{"key":"headline","label":"Titular principal","type":"text","required":true},{"key":"subheadline","label":"Subtítulo","type":"textarea","required":true},{"key":"cta_primary_label","label":"Texto botón principal","type":"text","required":true},{"key":"cta_primary_href","label":"Enlace botón principal","type":"text","required":true},{"key":"image_url","label":"Imagen principal","type":"image","required":false}]'::jsonb,
     '{"eyebrow":"Bienestar Integral · Santiago","headline":"Pausa consciente para tu cuerpo y tus sentidos","subheadline":"Terapias corporales personalizadas, aromaterapia clínica y cosmética botánica artesanal en un refugio diseñado para restaurar tu equilibrio.","cta_primary_label":"Reservar sesión","cta_primary_href":"/reservar","image_url":"https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1400&q=80"}'::jsonb,
     'PUBLISHED', false, NOW()),
    ('a1b2c3d4-0040-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'about', 'Nuestra Filosofía', 'Historia del estudio con texto enriquecido.', 1,
     '[{"key":"title","label":"Título","type":"text","required":true},{"key":"body","label":"Contenido","type":"richtext","required":true},{"key":"image_url","label":"Fotografía del estudio","type":"image","required":false}]'::jsonb,
     '{"title":"Un refugio botánico en medio de la ciudad","body":"<p>En <strong>Kōan Studio</strong> combinamos técnicas terapéuticas basadas en evidencia con extractos botánicos de origen sostenible.</p><p>Cada sesión se adapta a tu ritmo: desde masoterapia descontracturante profunda hasta rituales sensoriales de aromaterapia.</p>","image_url":"https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1200&q=80"}'::jsonb,
     'PUBLISHED', false, NOW()),
    ('a1b2c3d4-0040-4000-8000-000000000003'::uuid, :'koan_tenant_id'::uuid, 'highlights', 'Pilares Kōan', 'Tarjetas de propuesta de valor.', 2,
     '[{"key":"title","label":"Título de sección","type":"text","required":true},{"key":"items","label":"Pilares","type":"repeater","required":false,"fields":[{"key":"title","label":"Título","type":"text","required":true},{"key":"description","label":"Descripción","type":"textarea","required":true}]}]'::jsonb,
     '{"title":"Por qué elegir Kōan Studio","items":[{"title":"Terapeutas certificados","description":"Especialistas en masoterapia clínica, drenaje linfático y reflexología."},{"title":"Botánica 100% pura","description":"Aceites esenciales quimiotipados y fórmulas libres de parabenos."},{"title":"Reserva en línea real","description":"Consulta disponibilidad actualizada al instante y confirma tu hora sin esperas."}]}'::jsonb,
     'PUBLISHED', false, NOW()),
    ('a1b2c3d4-0040-4000-8000-000000000004'::uuid, :'koan_tenant_id'::uuid, 'cta', 'Llamado a la acción', 'Bloque de conversión.', 3,
     '[{"key":"title","label":"Título","type":"text","required":true},{"key":"description","label":"Descripción","type":"textarea","required":true},{"key":"button_label","label":"Texto botón","type":"text","required":true},{"key":"button_href","label":"Enlace botón","type":"text","required":true}]'::jsonb,
     '{"title":"¿Listo para tu próxima pausa?","description":"Elige tu terapia y reserva en menos de un minuto con confirmación inmediata.","button_label":"Ver horarios disponibles","button_href":"/reservar"}'::jsonb,
     'PUBLISHED', false, NOW()),
    ('a1b2c3d4-0040-4000-8000-000000000005'::uuid, :'koan_tenant_id'::uuid, 'contact', 'Contacto y Ubicación', 'Datos de contacto del sitio.', 4,
     '[{"key":"address","label":"Dirección","type":"text","required":true},{"key":"phone","label":"Teléfono","type":"phone","required":true},{"key":"email","label":"Correo electrónico","type":"email","required":true},{"key":"hours","label":"Horario de atención","type":"text","required":true}]'::jsonb,
     '{"address":"Av. Providencia 2450, Of. 402, Providencia, Santiago","phone":"+56 9 8123 4567","email":"hola@koanstudio.cl","hours":"Lun a Vie 09:30–19:30 · Sáb 10:00–14:00"}'::jsonb,
     'PUBLISHED', false, NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO content_categories (id, tenant_id, name, slug, description, display_order)
VALUES
    ('a1b2c3d4-0041-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'Bienestar Integral', 'bienestar-integral', 'Guías terapéuticas y autocuidado.', 0),
    ('a1b2c3d4-0041-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'Botánica & Rituales', 'botanica-y-rituales', 'Aromaterapia y herbolaria.', 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO content_tags (id, tenant_id, name, slug)
VALUES
    ('a1b2c3d4-0042-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'Aromaterapia', 'aromaterapia'),
    ('a1b2c3d4-0042-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'Masoterapia', 'masoterapia'),
    ('a1b2c3d4-0042-4000-8000-000000000003'::uuid, :'koan_tenant_id'::uuid, 'Mindfulness', 'mindfulness'),
    ('a1b2c3d4-0042-4000-8000-000000000004'::uuid, :'koan_tenant_id'::uuid, 'Herbolaria', 'herbolaria')
ON CONFLICT (id) DO NOTHING;

INSERT INTO articles (id, tenant_id, category_id, slug, title, excerpt, content_json, content_html, cover_image_url, status, published_at, author_name_snapshot, word_count, reading_time_minutes, seo, metadata)
VALUES
    ('a1b2c3d4-0043-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0041-4000-8000-000000000001'::uuid, 'guia-masaje-descontracturante-recuperacion', 'Guía práctica del masaje descontracturante para el estrés laboral', 'Cómo liberar tensión cervical y lumbar acumulada frente a pantallas con sesiones periódicas.', '{"type":"doc","content":[]}'::jsonb, '<h2>¿Por qué se acumula tensión en cuello y hombros?</h2><p>Las jornadas prolongadas frente al computador mantienen al trapecio superior en contracción isométrica constante.</p><blockquote>Una pausa terapéutica mensual previene sobrecargas crónicas y mejora la calidad del sueño profundo.</blockquote><ul><li>Ajusta la altura del monitor a la línea de tus ojos.</li><li>Realiza 5 minutos de movilidad escapular cada tarde.</li></ul>', 'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1200&q=80', 'PUBLISHED', NOW(), 'Equipo Kōan Studio', 220, 2, '{"meta_title":"Masaje descontracturante para el estrés laboral | Kōan Studio","meta_description":"Descubre cómo el masaje descontracturante alivia la tensión cervical.","noindex":false}'::jsonb, '{}'::jsonb),
    ('a1b2c3d4-0043-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0041-4000-8000-000000000002'::uuid, 'aromaterapia-lavanda-andina-ritual-nocturno', 'Ritual nocturno con lavanda andina: ciencia y calma sensorial', 'El linalol presente en la lavanda pura ayuda a modular el sistema nervioso parasimpático antes de descansar.', '{"type":"doc","content":[]}'::jsonb, '<h2>El poder de los terpenos naturales</h2><p>La inhalación consciente de aceite esencial de <em>Lavandula angustifolia</em> durante 10 minutos favorece la transición hacia el reposo.</p>', 'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80', 'PUBLISHED', NOW(), 'Equipo Kōan Studio', 180, 1, '{"meta_title":"Ritual nocturno con lavanda andina | Kōan Studio","meta_description":"Aprende a incorporar aceite esencial de lavanda en tu rutina nocturna.","noindex":false}'::jsonb, '{}'::jsonb),
    ('a1b2c3d4-0043-4000-8000-000000000003'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0041-4000-8000-000000000001'::uuid, 'beneficios-reflexologia-podal-circulacion', 'Reflexología podal: equilibrio circulatorio desde la base', 'Estimulación precisa de zonas reflejas para aliviar piernas cansadas y promover relajación integral.', '{"type":"doc","content":[]}'::jsonb, '<h2>Más allá de un masaje de pies</h2><p>La reflexología podal combina presiones sostenidas y maniobras rítmicas que estimulan el retorno venoso.</p>', 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?auto=format&fit=crop&w=1200&q=80', 'PUBLISHED', NOW(), 'Equipo Kōan Studio', 165, 1, '{"meta_title":"Beneficios de la reflexología podal | Kōan Studio","meta_description":"Conoce cómo la reflexología podal alivia la fatiga.","noindex":false}'::jsonb, '{}'::jsonb),
    ('a1b2c3d4-0043-4000-8000-000000000004'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0041-4000-8000-000000000002'::uuid, 'borrador-ritual-invierno-preview', '[Borrador] Nuevo Ritual Botánico de Invierno 2026', 'Avance en estado DRAFT para probar la vista previa /preview?token=...', '{"type":"doc","content":[]}'::jsonb, '<h2>Vista previa editorial en vivo</h2><p>Este artículo permanece en estado <strong>DRAFT</strong> y se visualiza únicamente con un token HS256 temporal.</p>', 'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1200&q=80', 'DRAFT', NULL, 'Equipo Kōan Studio', 120, 1, '{"meta_title":"Borrador Ritual de Invierno","noindex":true}'::jsonb, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO galleries (id, tenant_id, slug, title, description, cover_image_url, status, display_order, event_date, category, tags, location, credit, is_featured, seo, metadata, published_at)
VALUES
    ('a1b2c3d4-0044-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'espacio-koan', 'Nuestro Espacio', 'Salas de terapia, luz natural y materiales nobles en Providencia.', 'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1200&q=80', 'PUBLISHED', 0, '2026-03-15', 'Espacios & Salas', ARRAY['providencia','salas','arquitectura','bienestar'], 'Av. Providencia 2450, Santiago', 'Estudio Luz Natural', true, '{"meta_title":"Nuestro Espacio | Galería Kōan Studio","meta_description":"Recorre las salas de masoterapia y aromaterapia de Kōan Studio.","noindex":false}'::jsonb, '{}'::jsonb, NOW()),
    ('a1b2c3d4-0044-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'botanica-artesanal', 'Laboratorio Botánico', 'Destilación en pequeños lotes y fórmulas con ingredientes chilenos.', 'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80', 'PUBLISHED', 1, '2026-04-02', 'Botánica & Taller', ARRAY['aromaterapia','lavanda','herbolaria','hecho-a-mano'], 'Taller Botánico · Santiago', 'Camila Rojas Fotografía', false, '{"meta_title":"Laboratorio Botánico | Galería Kōan Studio","meta_description":"Conoce el proceso artesanal de destilación y maceración.","noindex":false}'::jsonb, '{}'::jsonb, NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO gallery_items (id, tenant_id, gallery_id, title, caption, image_url, alt_text, display_order, metadata)
VALUES
    ('a1b2c3d4-0045-4000-8000-000000000001'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0044-4000-8000-000000000001'::uuid, 'Sala de Masoterapia', 'Camilla calefaccionada y acústica serena.', 'https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1200&q=80', 'Sala de masajes con luz cálida natural', 0, '{"credit":"Estudio Luz Natural","location":"Sala 1 · Providencia"}'::jsonb),
    ('a1b2c3d4-0045-4000-8000-000000000002'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0044-4000-8000-000000000001'::uuid, 'Rincón de Infusiones', 'Tisanas botánicas orgánicas al finalizar cada sesión.', 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=1200&q=80', 'Taza de infusión herbal junto a flores secas', 1, '{"credit":"Estudio Luz Natural","location":"Lounge Botánico"}'::jsonb),
    ('a1b2c3d4-0045-4000-8000-000000000003'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0044-4000-8000-000000000001'::uuid, 'Piedras Volcánicas & Aceites', 'Preparación previa a los rituales de calor profundo.', 'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1200&q=80', 'Piedras de basalto lisas con aceite esencial', 2, '{"credit":"Estudio Luz Natural","location":"Sala 2 · Providencia"}'::jsonb),
    ('a1b2c3d4-0045-4000-8000-000000000004'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0044-4000-8000-000000000002'::uuid, 'Esencia de Lavanda', 'Frasco ámbar con gotero de precisión.', 'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80', 'Frasco de aceite esencial de lavanda sobre madera', 0, '{"credit":"Camila Rojas Fotografía","location":"Taller Botánico"}'::jsonb),
    ('a1b2c3d4-0045-4000-8000-000000000005'::uuid, :'koan_tenant_id'::uuid, 'a1b2c3d4-0044-4000-8000-000000000002'::uuid, 'Extractos Herbales', 'Maceración lenta de árnica, caléndula y romero.', 'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1200&q=80', 'Hierbas frescas y frascos botánicos artesanales', 1, '{"credit":"Camila Rojas Fotografía","location":"Taller Botánico"}'::jsonb)
ON CONFLICT (id) DO NOTHING;
COMMIT;
EOSQL
fi

echo ">>> [seed-demo-tenant] Kōan Studio (demo-showcase) seed complete."
