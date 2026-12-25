#!/usr/bin/env node
/**
 * IkedaDev Platform — Idempotent Showcase Tenant Seed ("Kōan Studio")
 *
 * Seeds a complete hybrid business ("Kōan Studio — Bienestar, Terapias & Tienda Botánica",
 * slug: `demo-showcase`) against `ikeda-monolith` (or standalone microservices) via HTTP APIs.
 *
 * Usage:
 *   IKEDA_API_URL=http://localhost:8080 \
 *   PLATFORM_ADMIN_API_KEY=ik_live_... \
 *   npx tsx scripts/seed-demo-tenant.ts
 *
 * Optional:
 *   ROTATE_SITE_API_KEY=true   # Forces minting a fresh Site API Key even if one exists
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';

const BASE_URL = (process.env.IKEDA_API_URL || 'http://localhost:8080').replace(/\/+$/, '');
const ROUTING_MODE = (process.env.IKEDA_ROUTING_MODE || 'monolith').trim().toLowerCase();
const PLATFORM_ADMIN_API_KEY = (process.env.PLATFORM_ADMIN_API_KEY || '').trim();
const ROTATE_SITE_API_KEY = process.env.ROTATE_SITE_API_KEY === 'true';
const WRITE_DEMO_ENV_PATH = (process.env.WRITE_DEMO_ENV_PATH || '').trim();
const DEMO_SITE_PUBLIC_API_URL = (
  process.env.DEMO_SITE_PUBLIC_API_URL || 'http://localhost:8080'
).replace(/\/+$/, '');
const SEED_WAIT_TIMEOUT_SECONDS = Number(process.env.SEED_WAIT_TIMEOUT_SECONDS || '60');

const DEMO_SLUG = 'demo-showcase';
const DEMO_NAME = 'Kōan Studio';
const DEMO_CUSTOMER_EMAIL = 'cliente@koanstudio.demo';
const DEMO_CUSTOMER_PASS = 'KoanCliente2026!';
const DEMO_COUPON_CODE = 'BIENVENIDA10';

const MICROSERVICE_URLS: Record<string, string> = {
  identity: (process.env.IDENTITY_API_URL || 'http://identity-api:8082').replace(/\/+$/, ''),
  content: (process.env.CONTENT_API_URL || 'http://content-api:8086').replace(/\/+$/, ''),
  catalog: (process.env.CATALOG_API_URL || 'http://catalog-api:8083').replace(/\/+$/, ''),
  events: (process.env.EVENTS_API_URL || 'http://events-api:8080').replace(/\/+$/, ''),
  crm: (process.env.CRM_API_URL || 'http://crm-api:8081').replace(/\/+$/, ''),
  bookings: (process.env.BOOKINGS_API_URL || 'http://bookings-api:8084').replace(/\/+$/, ''),
  media: (process.env.MEDIA_API_URL || 'http://media-api:8087').replace(/\/+$/, ''),
  billing: (process.env.BILLING_API_URL || 'http://billing-api:8088').replace(/\/+$/, ''),
  notifications: (process.env.NOTIFICATIONS_API_URL || 'http://notifications-api:8089').replace(/\/+$/, ''),
  offers: (process.env.OFFERS_API_URL || 'http://offers-api:8090').replace(/\/+$/, ''),
};

type SeedService =
  | 'identity'
  | 'content'
  | 'catalog'
  | 'events'
  | 'crm'
  | 'bookings'
  | 'media'
  | 'billing'
  | 'notifications'
  | 'offers';

function resolveServiceUrl(service: SeedService, path: string): string {
  if (ROUTING_MODE === 'microservices') {
    return `${MICROSERVICE_URLS[service]}${path}`;
  }
  return `${BASE_URL}/${service}${path}`;
}

async function waitForApiReady(): Promise<void> {
  const healthUrl =
    ROUTING_MODE === 'microservices'
      ? `${MICROSERVICE_URLS.identity}/health`
      : `${BASE_URL}/health`;
  const deadline = Date.now() + Math.max(5, SEED_WAIT_TIMEOUT_SECONDS) * 1000;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt += 1;
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        if (attempt > 1) {
          console.log(`  ✓ API disponible tras ${attempt} intentos (${healthUrl})`);
        }
        return;
      }
    } catch {
      // Retry until deadline
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timeout esperando disponibilidad de ${healthUrl} tras ${SEED_WAIT_TIMEOUT_SECONDS}s`);
}

function readExistingEnvKey(envPath: string, key: string): string | null {
  if (!envPath || !existsSync(envPath)) return null;
  try {
    const content = readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      if (line.slice(0, idx).trim() === key) {
        const val = line.slice(idx + 1).trim();
        return val || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function writeDemoEnvFile(envPath: string, vars: Record<string, string>): void {
  const existingLines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const handled = new Set<string>();
  const output: string[] = [];

  for (const line of existingLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) {
      output.push(line);
      continue;
    }
    const key = trimmed.slice(0, trimmed.indexOf('=')).trim();
    if (key in vars) {
      output.push(`${key}=${vars[key]}`);
      handled.add(key);
    } else {
      output.push(line);
    }
  }

  for (const [k, v] of Object.entries(vars)) {
    if (!handled.has(k)) {
      output.push(`${k}=${v}`);
    }
  }

  mkdirSync(dirname(envPath), { recursive: true });
  writeFileSync(envPath, `${output.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
}

if (!PLATFORM_ADMIN_API_KEY) {
  console.error(
    'ERROR: Debes definir PLATFORM_ADMIN_API_KEY en el entorno para ejecutar el seed.\n' +
      'Ejemplo:\n' +
      '  IKEDA_API_URL=http://localhost:8080 PLATFORM_ADMIN_API_KEY=ik_live_... npx tsx scripts/seed-demo-tenant.ts',
  );
  process.exit(1);
}

interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data?: T;
}

async function apiRequest<T>(
  service: SeedService,
  method: string,
  path: string,
  options: {
    apiKey?: string;
    body?: unknown;
    idempotencyKey?: string;
    allowStatuses?: number[];
  },
): Promise<{ status: number; data: T | undefined; raw: unknown }> {
  const url = resolveServiceUrl(service, path);
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.apiKey) {
    headers['X-Api-Key'] = options.apiKey;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const res = await fetch(url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  const allowed = options.allowStatuses ?? [];
  if (!res.ok && !allowed.includes(res.status)) {
    throw new Error(
      `HTTP ${res.status} on ${method} ${url}: ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
    );
  }

  const envelope = parsed as ApiEnvelope<T> | null;
  return { status: res.status, data: envelope?.data, raw: parsed };
}

function isoDateAtOffset(daysFromToday: number, hourUtc: number, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysFromToday);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}

const DEMO_CONFIG = {
  branding: {
    displayName: 'Kōan Studio',
    logoUrl: '',
    primaryColor: '#2d6a4f',
    accentColor: '#1b4332',
    themeMode: 'light',
  },
  locale: {
    currency: 'CLP',
    timezone: 'America/Santiago',
    language: 'es',
  },
  features: {
    crm: true,
    catalog: true,
    events: true,
    bookings: true,
    telemetry: true,
    blog: true,
    site_sections: true,
    gallery: true,
    media: true,
    offers: true,
    billing: true,
    notifications: true,
    customer_auth: true,
  },
};

const SEED_SCOPES = [
  'content:sections:read',
  'content:sections:write',
  'content:sections:publish',
  'content:blog:read',
  'content:blog:write',
  'content:blog:publish',
  'content:gallery:read',
  'content:gallery:write',
  'content:gallery:publish',
  'catalog:read',
  'catalog:write',
  'events:read',
  'events:write',
  'crm:read',
  'crm:write',
  'bookings:read',
  'bookings:write',
  'media:read',
  'offers:read',
  'offers:write',
  'billing:read',
  'billing:write',
  'notifications:read',
  'notifications:send',
  'customer_auth:read',
  'customer_auth:write',
];

const SITE_PUBLIC_SCOPES = [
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
  'customer_auth:write',
];

async function main() {
  console.log(`\n🌿 [seed-demo-tenant] Seeding "${DEMO_NAME}" (${DEMO_SLUG}) against ${BASE_URL} (mode=${ROUTING_MODE})...\n`);
  await waitForApiReady();

  // 1. Ensure tenant exists & has all commercial features active
  const listTenants = await apiRequest<Array<{ id: string; slug: string; name: string }>>(
    'identity',
    'GET',
    '/v1/tenants',
    { apiKey: PLATFORM_ADMIN_API_KEY },
  );
  let tenant = (listTenants.data ?? []).find((t) => t.slug === DEMO_SLUG);

  if (!tenant) {
    const created = await apiRequest<{ id: string; slug: string; name: string }>(
      'identity',
      'POST',
      '/v1/tenants',
      {
        apiKey: PLATFORM_ADMIN_API_KEY,
        body: {
          slug: DEMO_SLUG,
          name: DEMO_NAME,
          config: DEMO_CONFIG,
        },
      },
    );
    if (!created.data) throw new Error('Failed to create demo-showcase tenant');
    tenant = created.data;
    console.log(`  ✓ Tenant creado: ${tenant.name} (${tenant.id})`);
  } else {
    await apiRequest('identity', 'PATCH', `/v1/tenants/${tenant.id}`, {
      apiKey: PLATFORM_ADMIN_API_KEY,
      body: {
        name: DEMO_NAME,
        status: 'ACTIVE',
        config: DEMO_CONFIG,
      },
    });
    console.log(`  ✓ Tenant actualizado: ${tenant.name} (${tenant.id})`);
  }

  // Ensure demo admin user exists (409 = already exists)
  const demoUserRes = await apiRequest<{ id: string; generated_password?: string }>(
    'identity',
    'POST',
    `/v1/tenants/${tenant.id}/users`,
    {
      apiKey: PLATFORM_ADMIN_API_KEY,
      body: {
        email: 'admin@koanstudio.cl',
        full_name: 'Administración Kōan Studio',
        roles: ['tenant:admin'],
        must_change_password: false,
      },
      allowStatuses: [409],
    },
  );
  if (demoUserRes.status === 201) {
    console.log(`  ✓ Usuario admin demo creado: admin@koanstudio.cl`);
  } else {
    console.log(`  · Usuario admin demo ya existe: admin@koanstudio.cl`);
  }

  // Mint ephemeral seed API key for writing domain data under tenant RLS
  const seedKeyRes = await apiRequest<{ key: { id: string }; raw_key: string }>(
    'identity',
    'POST',
    `/v1/tenants/${tenant.id}/api-keys`,
    {
      apiKey: PLATFORM_ADMIN_API_KEY,
      body: {
        name: `Seed Runner ${new Date().toISOString().slice(0, 16)}`,
        scopes: SEED_SCOPES,
      },
    },
  );
  if (!seedKeyRes.data) throw new Error('Failed to mint temporary seed API key');
  const seedKeyId = seedKeyRes.data.key.id;
  const seedApiKey = seedKeyRes.data.raw_key;

  // Ensure least-privilege Site API Key exists (reusing valid key from WRITE_DEMO_ENV_PATH when possible)
  const existingKeys = await apiRequest<Array<{ id: string; name: string; is_active: boolean }>>(
    'identity',
    'GET',
    `/v1/tenants/${tenant.id}/api-keys`,
    { apiKey: PLATFORM_ADMIN_API_KEY },
  );
  const existingSiteKey = (existingKeys.data ?? []).find(
    (k) => k.name === 'Kōan Demo Site (Astro)' && k.is_active,
  );

  let activeEnvKey: string | null = null;
  if (WRITE_DEMO_ENV_PATH && !ROTATE_SITE_API_KEY) {
    const candidateKey = readExistingEnvKey(WRITE_DEMO_ENV_PATH, 'IKEDA_API_KEY');
    if (candidateKey) {
      const [statusProbe, authProbe, billingProbe] = await Promise.all([
        apiRequest<{ status: string }>('identity', 'GET', '/v1/tenants/me/status', {
          apiKey: candidateKey,
          allowStatuses: [401, 403, 404],
        }),
        apiRequest('identity', 'GET', '/v1/customer-auth/admin/config', {
          apiKey: candidateKey,
          allowStatuses: [401, 403, 404],
        }),
        apiRequest('billing', 'GET', '/v1/plans', {
          apiKey: candidateKey,
          allowStatuses: [401, 403, 404],
        }),
      ]);
      if (
        statusProbe.status === 200 &&
        authProbe.status !== 401 &&
        authProbe.status !== 403 &&
        billingProbe.status !== 401 &&
        billingProbe.status !== 403
      ) {
        activeEnvKey = candidateKey;
        console.log('  ✓ Reutilizando IKEDA_API_KEY válida con scopes completos desde .env (sin rotar)');
      } else {
        console.log('  ↻ IKEDA_API_KEY existente en .env no tiene todos los scopes requeridos; emitiendo clave actualizada...');
      }
    }
  }

  let mintedSiteKey: string | null = activeEnvKey;
  if (!activeEnvKey && (!existingSiteKey || ROTATE_SITE_API_KEY || Boolean(WRITE_DEMO_ENV_PATH))) {
    if (existingSiteKey) {
      await apiRequest('identity', 'DELETE', `/v1/tenants/${tenant.id}/api-keys/${existingSiteKey.id}`, {
        apiKey: PLATFORM_ADMIN_API_KEY,
        allowStatuses: [204, 404],
      });
    }
    const createdSiteKey = await apiRequest<{ key: { id: string }; raw_key: string }>(
      'identity',
      'POST',
      `/v1/tenants/${tenant.id}/api-keys`,
      {
        apiKey: PLATFORM_ADMIN_API_KEY,
        body: {
          name: 'Kōan Demo Site (Astro)',
          scopes: SITE_PUBLIC_SCOPES,
        },
      },
    );
    mintedSiteKey = createdSiteKey.data?.raw_key ?? null;
    console.log('  ✓ API Key de mínimo privilegio emitida para examples/demo-site');
  } else if (!activeEnvKey) {
    console.log('  · API Key "Kōan Demo Site (Astro)" ya existe (usa ROTATE_SITE_API_KEY=true para rotar)');
  }

  let calendarId = '';
  let previewPath = '';

  try {
    // 2. Site Sections (content-api)
    console.log('\n📄 [2/7] Secciones editables (site_sections)...');
    const existingSections =
      (await apiRequest<Array<{ id: string; section_key: string; status: string }>>(
        'content',
        'GET',
        '/v1/sections',
        { apiKey: seedApiKey },
      )).data ?? [];

    const desiredSections = [
      {
        section_key: 'hero',
        title: 'Portada Principal',
        description: 'Encabezado principal editable desde Mi Sitio Web.',
        display_order: 0,
        fields_schema: [
          { key: 'eyebrow', label: 'Etiqueta superior', type: 'text', required: false },
          { key: 'headline', label: 'Titular principal', type: 'text', required: true },
          { key: 'subheadline', label: 'Subtítulo', type: 'textarea', required: true },
          { key: 'cta_primary_label', label: 'Texto botón principal', type: 'text', required: true },
          { key: 'cta_primary_href', label: 'Enlace botón principal', type: 'text', required: true },
          { key: 'image_url', label: 'Imagen principal', type: 'image', required: false },
        ],
        content: {
          eyebrow: 'Bienestar Integral · Santiago',
          headline: 'Pausa consciente para tu cuerpo y tus sentidos',
          subheadline:
            'Terapias corporales personalizadas, aromaterapia clínica y cosmética botánica artesanal en un refugio diseñado para restaurar tu equilibrio.',
          cta_primary_label: 'Reservar sesión',
          cta_primary_href: '/reservar',
          image_url:
            'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1400&q=80',
        },
      },
      {
        section_key: 'about',
        title: 'Nuestra Filosofía',
        description: 'Historia del estudio con texto enriquecido.',
        display_order: 1,
        fields_schema: [
          { key: 'title', label: 'Título', type: 'text', required: true },
          { key: 'body', label: 'Contenido', type: 'richtext', required: true },
          { key: 'image_url', label: 'Fotografía del estudio', type: 'image', required: false },
        ],
        content: {
          title: 'Un refugio botánico en medio de la ciudad',
          body: '<p>En <strong>Kōan Studio</strong> combinamos técnicas terapéuticas basadas en evidencia con extractos botánicos de origen sostenible.</p><p>Cada sesión se adapta a tu ritmo: desde masoterapia descontracturante profunda hasta rituales sensoriales de aromaterapia.</p>',
          image_url:
            'https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1200&q=80',
        },
      },
      {
        section_key: 'highlights',
        title: 'Pilares Kōan',
        description: 'Tarjetas de propuesta de valor.',
        display_order: 2,
        fields_schema: [
          { key: 'title', label: 'Título de sección', type: 'text', required: true },
          {
            key: 'items',
            label: 'Pilares',
            type: 'repeater',
            required: false,
            fields: [
              { key: 'title', label: 'Título', type: 'text', required: true },
              { key: 'description', label: 'Descripción', type: 'textarea', required: true },
            ],
          },
        ],
        content: {
          title: 'Por qué elegir Kōan Studio',
          items: [
            {
              title: 'Terapeutas certificados',
              description: 'Especialistas en masoterapia clínica, drenaje linfático y reflexología.',
            },
            {
              title: 'Botánica 100% pura',
              description: 'Aceites esenciales quimiotipados y fórmulas libres de parabenos.',
            },
            {
              title: 'Reserva en línea real',
              description: 'Consulta disponibilidad actualizada al instante y confirma tu hora sin esperas.',
            },
          ],
        },
      },
      {
        section_key: 'cta',
        title: 'Llamado a la acción',
        description: 'Bloque de conversión antes del pie de página.',
        display_order: 3,
        fields_schema: [
          { key: 'title', label: 'Título', type: 'text', required: true },
          { key: 'description', label: 'Descripción', type: 'textarea', required: true },
          { key: 'button_label', label: 'Texto botón', type: 'text', required: true },
          { key: 'button_href', label: 'Enlace botón', type: 'text', required: true },
        ],
        content: {
          title: '¿Listo para tu próxima pausa?',
          description: 'Elige tu terapia y reserva en menos de un minuto con confirmación inmediata.',
          button_label: 'Ver horarios disponibles',
          button_href: '/reservar',
        },
      },
      {
        section_key: 'contact',
        title: 'Contacto y Ubicación',
        description: 'Datos de contacto visibles en el sitio y pie de página.',
        display_order: 4,
        fields_schema: [
          { key: 'address', label: 'Dirección', type: 'text', required: true },
          { key: 'phone', label: 'Teléfono', type: 'phone', required: true },
          { key: 'email', label: 'Correo electrónico', type: 'email', required: true },
          { key: 'hours', label: 'Horario de atención', type: 'text', required: true },
        ],
        content: {
          address: 'Av. Providencia 2450, Of. 402, Providencia, Santiago',
          phone: '+56 9 8123 4567',
          email: 'hola@koanstudio.cl',
          hours: 'Lun a Vie 09:30–19:30 · Sáb 10:00–14:00',
        },
      },
    ];

    for (const sec of desiredSections) {
      const found = existingSections.find((s) => s.section_key === sec.section_key);
      let sectionId = found?.id;
      if (!sectionId) {
        const res = await apiRequest<{ id: string }>('content', 'POST', '/v1/sections', {
          apiKey: seedApiKey,
          body: sec,
        });
        sectionId = res.data?.id;
      } else {
        await apiRequest('content', 'PATCH', `/v1/sections/${sectionId}`, {
          apiKey: seedApiKey,
          body: {
            title: sec.title,
            description: sec.description,
            display_order: sec.display_order,
            fields_schema: sec.fields_schema,
            content: sec.content,
          },
        });
      }
      if (sectionId && found?.status !== 'PUBLISHED') {
        await apiRequest('content', 'PATCH', `/v1/sections/${sectionId}/status`, {
          apiKey: seedApiKey,
          body: { status: 'PUBLISHED' },
        });
      }
      console.log(`  ✓ Sección publicada: ${sec.section_key}`);
    }

    // 3. Blog Categories, Tags & Articles (content-api)
    console.log('\n✍️  [3/7] Blog (categorías, etiquetas, 3 publicados + 1 borrador)...');
    const existingCats =
      (await apiRequest<Array<{ id: string; slug: string }>>('content', 'GET', '/v1/categories', {
        apiKey: seedApiKey,
      })).data ?? [];
    const catMap = new Map<string, string>(existingCats.map((c) => [c.slug, c.id]));

    for (const cat of [
      { name: 'Bienestar Integral', slug: 'bienestar-integral', display_order: 0 },
      { name: 'Botánica & Rituales', slug: 'botanica-y-rituales', display_order: 1 },
    ]) {
      if (!catMap.has(cat.slug)) {
        const res = await apiRequest<{ id: string }>('content', 'POST', '/v1/categories', {
          apiKey: seedApiKey,
          body: cat,
        });
        if (res.data?.id) catMap.set(cat.slug, res.data.id);
      }
    }

    const existingTags =
      (await apiRequest<Array<{ id: string; slug: string }>>('content', 'GET', '/v1/tags', {
        apiKey: seedApiKey,
      })).data ?? [];
    const tagMap = new Map<string, string>(existingTags.map((t) => [t.slug, t.id]));

    for (const tag of ['Aromaterapia', 'Masoterapia', 'Mindfulness', 'Herbolaria']) {
      const slug = tag.toLowerCase();
      if (!tagMap.has(slug)) {
        const res = await apiRequest<{ id: string }>('content', 'POST', '/v1/tags', {
          apiKey: seedApiKey,
          body: { name: tag, slug },
        });
        if (res.data?.id) tagMap.set(slug, res.data.id);
      }
    }

    const existingArticlesRes = await apiRequest<Array<{ id: string; slug: string; status: string }>>(
      'content',
      'POST',
      '/v1/articles/search',
      {
        apiKey: seedApiKey,
        body: { pagination: { page: 1, limit: 50 } },
      },
    );
    const existingArticles = existingArticlesRes.data ?? [];

    const desiredArticles = [
      {
        slug: 'guia-masaje-descontracturante-recuperacion',
        title: 'Guía práctica del masaje descontracturante para el estrés laboral',
        excerpt:
          'Cómo liberar tensión cervical y lumbar acumulada frente a pantallas con sesiones periódicas y respiración diafragmática.',
        category_slug: 'bienestar-integral',
        tag_slugs: ['masoterapia', 'mindfulness'],
        cover_image_url:
          'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1200&q=80',
        content_html:
          '<h2>¿Por qué se acumula tensión en cuello y hombros?</h2><p>Las jornadas prolongadas frente al computador mantienen al trapecio superior en contracción isométrica constante, reduciendo la microcirculación local.</p><blockquote>Una pausa terapéutica mensual previene sobrecargas crónicas y mejora la calidad del sueño profundo.</blockquote><h3>3 hábitos complementarios entre sesiones</h3><ul><li>Ajusta la altura del monitor a la línea de tus ojos.</li><li>Realiza 5 minutos de movilidad escapular cada tarde.</li><li>Aplica calor tibio con aceite de árnica antes de dormir.</li></ul>',
        seo: {
          meta_title: 'Masaje descontracturante para el estrés laboral | Kōan Studio',
          meta_description:
            'Descubre cómo el masaje descontracturante alivia la tensión cervical y mejora tu descanso.',
        },
        publish: true,
      },
      {
        slug: 'aromaterapia-lavanda-andina-ritual-nocturno',
        title: 'Ritual nocturno con lavanda andina: ciencia y calma sensorial',
        excerpt:
          'El linalol presente en la lavanda pura ayuda a modular el sistema nervioso parasimpático antes de descansar.',
        category_slug: 'botanica-y-rituales',
        tag_slugs: ['aromaterapia', 'herbolaria'],
        cover_image_url:
          'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80',
        content_html:
          '<h2>El poder de los terpenos naturales</h2><p>La inhalación consciente de aceite esencial de <em>Lavandula angustifolia</em> durante 10 minutos favorece la transición hacia un estado de reposo.</p><ul><li>Usa 3 gotas en difusor ultrasónico 30 minutos antes de dormir.</li><li>Diluye al 2% en aceite portador de jojoba para masaje en sienes y muñecas.</li></ul>',
        seo: {
          meta_title: 'Ritual nocturno con lavanda andina | Kōan Studio',
          meta_description: 'Aprende a incorporar aceite esencial de lavanda en tu rutina de descanso.',
        },
        publish: true,
      },
      {
        slug: 'beneficios-reflexologia-podal-circulacion',
        title: 'Reflexología podal: equilibrio circulatorio desde la base',
        excerpt:
          'Estimulación precisa de zonas reflejas para aliviar piernas cansadas y promover relajación integral.',
        category_slug: 'bienestar-integral',
        tag_slugs: ['masoterapia', 'mindfulness'],
        cover_image_url:
          'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?auto=format&fit=crop&w=1200&q=80',
        content_html:
          '<h2>Más allá de un masaje de pies</h2><p>La reflexología podal combina presiones sostenidas y maniobras rítmicas que estimulan el retorno venoso y reducen la fatiga postural.</p><blockquote>Ideal para personas que pasan largas horas de pie o entrenan carrera de fondo.</blockquote>',
        seo: {
          meta_title: 'Beneficios de la reflexología podal | Kōan Studio',
          meta_description: 'Conoce cómo la reflexología podal alivia la fatiga y mejora tu bienestar.',
        },
        publish: true,
      },
      {
        slug: 'borrador-ritual-invierno-preview',
        title: '[Borrador] Nuevo Ritual Botánico de Invierno 2026',
        excerpt: 'Avance exclusivo en estado DRAFT para probar la vista previa firmada /preview?token=...',
        category_slug: 'botanica-y-rituales',
        tag_slugs: ['herbolaria', 'aromaterapia'],
        cover_image_url:
          'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1200&q=80',
        content_html:
          '<h2>Vista previa editorial en vivo</h2><p>Este artículo permanece en estado <strong>DRAFT</strong>. Solo es visible mediante un token HS256 temporal generado por <code>content-api</code> y nunca se indexa en buscadores.</p>',
        seo: { meta_title: 'Borrador Ritual de Invierno', noindex: true },
        publish: false,
      },
    ];

    for (const art of desiredArticles) {
      let existing = existingArticles.find((a) => a.slug === art.slug);
      let articleId = existing?.id;
      const tagIds = art.tag_slugs.map((s) => tagMap.get(s)).filter((x): x is string => Boolean(x));

      if (!articleId) {
        const res = await apiRequest<{ id: string }>('content', 'POST', '/v1/articles', {
          apiKey: seedApiKey,
          body: {
            slug: art.slug,
            title: art.title,
            excerpt: art.excerpt,
            category_id: catMap.get(art.category_slug) ?? null,
            tag_ids: tagIds,
            cover_image_url: art.cover_image_url,
            content_html: art.content_html,
            content_json: { type: 'doc', content: [] },
            author_name_snapshot: 'Equipo Kōan Studio',
            seo: art.seo,
          },
        });
        articleId = res.data?.id;
      }

      if (articleId && art.publish && existing?.status !== 'PUBLISHED') {
        await apiRequest('content', 'PATCH', `/v1/articles/${articleId}/status`, {
          apiKey: seedApiKey,
          body: { status: 'PUBLISHED' },
        });
      }

      if (articleId && !art.publish) {
        const tokenRes = await apiRequest<{ token: string; preview_path: string }>(
          'content',
          'POST',
          `/v1/articles/${articleId}/preview-token`,
          { apiKey: seedApiKey },
        );
        if (tokenRes.data?.token) {
          previewPath = `/preview?token=${encodeURIComponent(tokenRes.data.token)}`;
        }
      }
      console.log(`  ✓ Artículo (${art.publish ? 'PUBLISHED' : 'DRAFT'}): ${art.slug}`);
    }

    // 4. Galleries (content-api -> gallery module)
    console.log('\n🖼️  [4/7] Galerías fotográficas (content-api /v1/galleries)...');
    const existingGalleries =
      (await apiRequest<Array<{ id: string; slug: string; status: string; items_count: number }>>(
        'content',
        'GET',
        '/v1/galleries',
        { apiKey: seedApiKey },
      )).data ?? [];

    const desiredGalleries = [
      {
        slug: 'espacio-koan',
        title: 'Nuestro Espacio',
        description: 'Salas de terapia, luz natural y materiales nobles en Providencia.',
        cover_image_url:
          'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1200&q=80',
        display_order: 0,
        event_date: '2026-03-15',
        category: 'Espacios & Salas',
        tags: ['providencia', 'salas', 'arquitectura', 'bienestar'],
        location: 'Av. Providencia 2450, Santiago',
        credit: 'Estudio Luz Natural',
        is_featured: true,
        seo: {
          meta_title: 'Nuestro Espacio | Galería Kōan Studio',
          meta_description:
            'Recorre las salas de masoterapia y aromaterapia de Kōan Studio en Providencia.',
          og_image_url:
            'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1200&q=80',
          noindex: false,
        },
        items: [
          {
            title: 'Sala de Masoterapia',
            caption: 'Camilla calefaccionada y acústica serena.',
            alt_text: 'Sala de masajes con luz cálida natural',
            image_url:
              'https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1200&q=80',
            metadata: { credit: 'Estudio Luz Natural', location: 'Sala 1 · Providencia' },
          },
          {
            title: 'Rincón de Infusiones',
            caption: 'Tisanas botánicas orgánicas al finalizar cada sesión.',
            alt_text: 'Taza de infusión herbal junto a flores secas',
            image_url:
              'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=1200&q=80',
            metadata: { credit: 'Estudio Luz Natural', location: 'Lounge Botánico' },
          },
          {
            title: 'Piedras Volcánicas & Aceites',
            caption: 'Preparación previa a los rituales de calor profundo.',
            alt_text: 'Piedras de basalto lisas con aceite esencial',
            image_url:
              'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1200&q=80',
            metadata: { credit: 'Estudio Luz Natural', location: 'Sala 2 · Providencia' },
          },
        ],
      },
      {
        slug: 'botanica-artesanal',
        title: 'Laboratorio Botánico',
        description: 'Destilación en pequeños lotes y fórmulas con ingredientes chilenos.',
        cover_image_url:
          'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80',
        display_order: 1,
        event_date: '2026-04-02',
        category: 'Botánica & Taller',
        tags: ['aromaterapia', 'lavanda', 'herbolaria', 'hecho-a-mano'],
        location: 'Taller Botánico · Santiago',
        credit: 'Camila Rojas Fotografía',
        is_featured: false,
        seo: {
          meta_title: 'Laboratorio Botánico | Galería Kōan Studio',
          meta_description:
            'Conoce el proceso artesanal de destilación y maceración de nuestros aceites y bálsamos.',
          og_image_url:
            'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80',
          noindex: false,
        },
        items: [
          {
            title: 'Esencia de Lavanda',
            caption: 'Frasco ámbar con gotero de precisión.',
            alt_text: 'Frasco de aceite esencial de lavanda sobre madera',
            image_url:
              'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1200&q=80',
            metadata: { credit: 'Camila Rojas Fotografía', location: 'Taller Botánico' },
          },
          {
            title: 'Extractos Herbales',
            caption: 'Maceración lenta de árnica, caléndula y romero.',
            alt_text: 'Hierbas frescas y frascos botánicos artesanales',
            image_url:
              'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1200&q=80',
            metadata: { credit: 'Camila Rojas Fotografía', location: 'Taller Botánico' },
          },
        ],
      },
    ];

    for (const gal of desiredGalleries) {
      const found = existingGalleries.find((g) => g.slug === gal.slug);
      let galId = found?.id;
      if (!galId) {
        const res = await apiRequest<{ id: string }>('content', 'POST', '/v1/galleries', {
          apiKey: seedApiKey,
          body: {
            slug: gal.slug,
            title: gal.title,
            description: gal.description,
            cover_image_url: gal.cover_image_url,
            display_order: gal.display_order,
            event_date: gal.event_date,
            category: gal.category,
            tags: gal.tags,
            location: gal.location,
            credit: gal.credit,
            is_featured: gal.is_featured,
            seo: gal.seo,
          },
        });
        galId = res.data?.id;
      }
      if (galId && (!found || found.items_count === 0)) {
        await apiRequest('content', 'POST', `/v1/galleries/${galId}/items/batch`, {
          apiKey: seedApiKey,
          body: { items: gal.items },
        });
      }
      if (galId && found?.status !== 'PUBLISHED') {
        await apiRequest('content', 'PATCH', `/v1/galleries/${galId}/status`, {
          apiKey: seedApiKey,
          body: { status: 'PUBLISHED' },
        });
      }
      console.log(`  ✓ Galería publicada: ${gal.slug}`);
    }

    // 5. Catalog (Categories, 3 Services, 3 Products, 1 Bundle)
    console.log('\n🛍️  [5/7] Catálogo híbrido (servicios, productos y pack)...');
    const existingCatalogCats =
      (await apiRequest<Array<{ id: string; slug: string }>>('catalog', 'GET', '/v1/categories', {
        apiKey: seedApiKey,
      })).data ?? [];
    const catalogCatMap = new Map<string, string>(existingCatalogCats.map((c) => [c.slug, c.id]));

    for (const cat of [
      {
        name: 'Terapias & Sesiones',
        slug: 'terapias-y-sesiones',
        description: 'Sesiones corporales agendables en sala.',
        display_order: 0,
      },
      {
        name: 'Tienda Botánica',
        slug: 'tienda-botanica',
        description: 'Cosmética natural y aromaterapia en pequeños lotes.',
        display_order: 1,
      },
    ]) {
      if (!catalogCatMap.has(cat.slug)) {
        const res = await apiRequest<{ id: string }>('catalog', 'POST', '/v1/categories', {
          apiKey: seedApiKey,
          body: cat,
        });
        if (res.data?.id) catalogCatMap.set(cat.slug, res.data.id);
      }
    }

    const existingItems =
      (await apiRequest<Array<{ id: string; sku: string | null; name: string }>>(
        'catalog',
        'POST',
        '/v1/items/search',
        { apiKey: seedApiKey, body: { pagination: { page: 1, limit: 100 } } },
      )).data ?? [];
    const itemBySku = new Map<string, string>();
    for (const it of existingItems) {
      if (it.sku) itemBySku.set(it.sku, it.id);
    }

    const catalogItemsToSeed = [
      {
        sku: 'KOAN-SRV-001',
        name: 'Masaje Descontracturante Profundo',
        description:
          'Trabajo focalizado en espalda, cuello y hombros para liberar nudos musculares y restaurar movilidad.',
        category_slug: 'terapias-y-sesiones',
        base_price: 45000,
        currency: 'CLP',
        item_type: 'SERVICE',
        duration_minutes: 60,
        buffer_minutes: 15,
        image_url:
          'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [
          'https://images.unsplash.com/photo-1600334089648-b0d9d3028eb2?auto=format&fit=crop&w=1000&q=80',
        ],
      },
      {
        sku: 'KOAN-SRV-002',
        name: 'Ritual Aromaterapia & Piedras Calientes',
        description:
          'Masaje envolvente de cuerpo completo con basalto tibio y mezcla personalizada de aceites esenciales.',
        category_slug: 'terapias-y-sesiones',
        base_price: 58000,
        currency: 'CLP',
        item_type: 'SERVICE',
        duration_minutes: 75,
        buffer_minutes: 15,
        image_url:
          'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [],
      },
      {
        sku: 'KOAN-SRV-003',
        name: 'Sesión de Reflexología Podal',
        description:
          'Estimulación de puntos reflejos en pies y tobillos para aliviar fatiga y equilibrar el descanso.',
        category_slug: 'terapias-y-sesiones',
        base_price: 34000,
        currency: 'CLP',
        item_type: 'SERVICE',
        duration_minutes: 45,
        buffer_minutes: 10,
        image_url:
          'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [],
      },
      {
        sku: 'KOAN-PRD-001',
        name: 'Aceite Esencial de Lavanda Andina',
        description:
          'Destilación al vapor 100% pura de lavanda cultivada en precordillera. Ideal para difusor o masaje diluido.',
        category_slug: 'tienda-botanica',
        base_price: 18900,
        currency: 'CLP',
        item_type: 'PRODUCT',
        unit_of_measure: 'frasco',
        track_inventory: false,
        image_url:
          'https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [
          'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1000&q=80',
        ],
        variants: [
          { name: 'Frasco 15 ml', sku: 'KOAN-PRD-001-15', price_override: 18900 },
          { name: 'Frasco 30 ml', sku: 'KOAN-PRD-001-30', price_override: 31900 },
        ],
      },
      {
        sku: 'KOAN-PRD-002',
        name: 'Infusión Botánica Calma Nocturna',
        description:
          'Mezcla artesanal de melisa, manzanilla entera, tilo y pétalos de lavanda (45 g · 25 tazas).',
        category_slug: 'tienda-botanica',
        base_price: 12500,
        currency: 'CLP',
        item_type: 'PRODUCT',
        unit_of_measure: 'bolsa',
        track_inventory: false,
        image_url:
          'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [],
      },
      {
        sku: 'KOAN-PRD-003',
        name: 'Bálsamo Muscular Árnica & Romero',
        description:
          'Ungüento sólido de rápida absorción con macerado de árnica montana, romero y manteca de karité.',
        category_slug: 'tienda-botanica',
        base_price: 16900,
        currency: 'CLP',
        item_type: 'PRODUCT',
        unit_of_measure: 'tarro',
        track_inventory: false,
        image_url:
          'https://images.unsplash.com/photo-1515377905703-c4788e51af15?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [],
      },
      {
        sku: 'KOAN-PRD-004',
        name: 'Polera Algodón Orgánico Kōan',
        description:
          'Polera unisex de algodón orgánico peinado (220 g/m²), corte relajado ideal para práctica consciente y uso diario.',
        category_slug: 'tienda-botanica',
        base_price: 22900,
        currency: 'CLP',
        item_type: 'PRODUCT',
        unit_of_measure: 'unidad',
        track_inventory: false,
        image_url:
          'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=1000&q=80',
        gallery_urls: [
          'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=1000&q=80',
        ],
        option_schema: [
          { key: 'color', label: 'Color', values: ['Negro', 'Blanco'] },
          { key: 'talla', label: 'Talla', values: ['S', 'M', 'L'] },
        ],
        variants: [
          {
            name: 'Negro / S',
            sku: 'KOAN-POL-NEG-S',
            attributes: { color: 'Negro', talla: 'S' },
            image_url:
              'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=1000&q=80',
            display_order: 0,
            is_active: true,
          },
          {
            name: 'Negro / M',
            sku: 'KOAN-POL-NEG-M',
            attributes: { color: 'Negro', talla: 'M' },
            image_url:
              'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=1000&q=80',
            display_order: 1,
            is_active: true,
          },
          {
            name: 'Negro / L',
            sku: 'KOAN-POL-NEG-L',
            price_override: 24900,
            attributes: { color: 'Negro', talla: 'L' },
            image_url:
              'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=1000&q=80',
            display_order: 2,
            is_active: true,
          },
          {
            name: 'Blanco / S',
            sku: 'KOAN-POL-BLA-S',
            attributes: { color: 'Blanco', talla: 'S' },
            image_url:
              'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=1000&q=80',
            display_order: 3,
            is_active: true,
          },
          {
            name: 'Blanco / M',
            sku: 'KOAN-POL-BLA-M',
            attributes: { color: 'Blanco', talla: 'M' },
            image_url:
              'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=1000&q=80',
            display_order: 4,
            is_active: true,
          },
          {
            name: 'Blanco / L',
            sku: 'KOAN-POL-BLA-L',
            price_override: 24900,
            attributes: { color: 'Blanco', talla: 'L' },
            image_url:
              'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=1000&q=80',
            display_order: 5,
            is_active: false,
          },
        ],
      },
    ];

    for (const item of catalogItemsToSeed) {
      if (!itemBySku.has(item.sku)) {
        const { category_slug, variants, ...payload } = item;
        const created = await apiRequest<{ id: string }>('catalog', 'POST', '/v1/items', {
          apiKey: seedApiKey,
          body: {
            ...payload,
            category_id: catalogCatMap.get(category_slug) ?? null,
          },
        });
        if (created.data?.id) {
          itemBySku.set(item.sku, created.data.id);
          if (variants) {
            for (const v of variants) {
              await apiRequest('catalog', 'POST', `/v1/items/${created.data.id}/variants`, {
                apiKey: seedApiKey,
                body: v,
              });
            }
          }
        }
      }
      console.log(`  ✓ Catálogo: ${item.sku} — ${item.name}`);
    }

    // 1 Pack / Bundle referencing Service 1 + Product 1
    const srv1Id = itemBySku.get('KOAN-SRV-001');
    const prd1Id = itemBySku.get('KOAN-PRD-001');
    if (srv1Id && prd1Id && !itemBySku.has('KOAN-BND-001')) {
      const bundle = await apiRequest<{ id: string }>('catalog', 'POST', '/v1/items', {
        apiKey: seedApiKey,
        body: {
          sku: 'KOAN-BND-001',
          name: 'Pack Desconexión Total (Masaje 60m + Aceite Lavanda)',
          description:
            'Combina una sesión de Masaje Descontracturante Profundo con nuestro Aceite Esencial de Lavanda Andina para llevar la calma a casa.',
          category_id: catalogCatMap.get('terapias-y-sesiones') ?? null,
          base_price: 57900,
          currency: 'CLP',
          item_type: 'BUNDLE',
          items: [
            { item_id: srv1Id, quantity: 1 },
            { item_id: prd1Id, quantity: 1 },
          ],
          image_url:
            'https://images.unsplash.com/photo-1540555700478-4be289fbecef?auto=format&fit=crop&w=1000&q=80',
        },
      });
      if (bundle.data?.id) itemBySku.set('KOAN-BND-001', bundle.data.id);
      console.log('  ✓ Pack/Bundle: KOAN-BND-001 — Pack Desconexión Total');
    }

    // 6. Calendar & Availability (events-api)
    console.log('\n📅 [6/7] Agenda principal y bloques ocupados (events-api)...');
    const calendars =
      (await apiRequest<Array<{ id: string; name: string }>>('events', 'GET', '/v1/calendars', {
        apiKey: seedApiKey,
      })).data ?? [];
    const existingCal = calendars.find((c) => c.name === 'Agenda Principal — Kōan Studio');

    const workingHours = {
      mon: [
        { start: '09:30', end: '13:30' },
        { start: '15:00', end: '19:30' },
      ],
      tue: [
        { start: '09:30', end: '13:30' },
        { start: '15:00', end: '19:30' },
      ],
      wed: [
        { start: '09:30', end: '13:30' },
        { start: '15:00', end: '19:30' },
      ],
      thu: [
        { start: '09:30', end: '13:30' },
        { start: '15:00', end: '19:30' },
      ],
      fri: [
        { start: '09:30', end: '13:30' },
        { start: '15:00', end: '19:30' },
      ],
      sat: [{ start: '10:00', end: '14:00' }],
    };

    if (!existingCal) {
      const createdCal = await apiRequest<{ id: string }>('events', 'POST', '/v1/calendars', {
        apiKey: seedApiKey,
        body: {
          name: 'Agenda Principal — Kōan Studio',
          timezone: 'America/Santiago',
          allow_overlaps: false,
          is_public: true,
          working_hours: workingHours,
        },
      });
      calendarId = createdCal.data?.id ?? '';
      console.log(`  ✓ Calendario público creado: ${calendarId}`);
    } else {
      calendarId = existingCal.id;
      await apiRequest('events', 'PATCH', `/v1/calendars/${calendarId}`, {
        apiKey: seedApiKey,
        body: {
          is_public: true,
          allow_overlaps: false,
          working_hours: workingHours,
        },
      });
      console.log(`  ✓ Calendario público actualizado: ${calendarId}`);
    }

    // Create 2 sample busy blocks in upcoming days (idempotent via Idempotency-Key)
    const sampleEvent1 = await apiRequest<{ id: string }>('events', 'POST', '/v1/events', {
      apiKey: seedApiKey,
      idempotencyKey: 'koan-demo-event-001',
      allowStatuses: [409],
      body: {
        calendar_id: calendarId,
        title: 'Sesión reservada — Valentina Morales',
        starts_at: isoDateAtOffset(1, 14, 0),
        ends_at: isoDateAtOffset(1, 15, 0),
        timezone: 'America/Santiago',
        status: 'CONFIRMED',
      },
    });
    await apiRequest('events', 'POST', '/v1/events', {
      apiKey: seedApiKey,
      idempotencyKey: 'koan-demo-event-002',
      allowStatuses: [409],
      body: {
        calendar_id: calendarId,
        title: 'Bloqueo mantenimiento sala',
        starts_at: isoDateAtOffset(2, 16, 0),
        ends_at: isoDateAtOffset(2, 17, 0),
        timezone: 'America/Santiago',
        status: 'CONFIRMED',
      },
    });

    // 7. Site Settings (content-api)
    console.log('\n🎨 [7/11] Diseño y SEO dinámicos (site_settings)...');
    await apiRequest('content', 'PUT', '/v1/site-settings', {
      apiKey: seedApiKey,
      allowStatuses: [200, 201, 404],
      body: {
        template_id: 'koan-wellness-v1',
        schema_version: 1,
        settings_schema: [
          { key: 'site_name', label: 'Nombre del sitio', type: 'text', group: 'Identidad', default: 'Kōan Studio' },
          { key: 'tagline', label: 'Eslogan', type: 'text', group: 'Identidad', default: 'Bienestar, Terapias & Tienda Botánica' },
          {
            key: 'theme_preset',
            label: 'Paleta base',
            type: 'select',
            group: 'Apariencia',
            default: 'botanical',
            options: [
              { value: 'botanical', label: 'Botánico (Verde Salvia)' },
              { value: 'sand', label: 'Arena Cálida' },
              { value: 'slate', label: 'Pizarra Mineral' },
              { value: 'midnight', label: 'Índigo Nocturno' },
            ],
          },
          { key: 'primary_color', label: 'Color primario', type: 'color', group: 'Apariencia', default: '#2d6a4f' },
          { key: 'accent_color', label: 'Color acento', type: 'color', group: 'Apariencia', default: '#1b4332' },
          { key: 'seo_title', label: 'Título SEO', type: 'text', group: 'SEO' },
          { key: 'seo_description', label: 'Descripción SEO', type: 'textarea', group: 'SEO' },
        ],
        values: {
          site_name: 'Kōan Studio',
          tagline: 'Bienestar, Terapias & Tienda Botánica',
          theme_preset: 'botanical',
          primary_color: '#2d6a4f',
          accent_color: '#1b4332',
          seo_title: 'Kōan Studio — Bienestar, Terapias & Tienda Botánica',
          seo_description:
            'Terapias corporales personalizadas, aromaterapia clínica y cosmética botánica artesanal en Santiago.',
        },
      },
    });
    console.log('  ✓ site_settings sincronizados');

    // 8. CRM Custom Fields, Tags, Enriched Clients & Bookings (crm-api + bookings-api)
    console.log('\n👥 [8/11] CRM enriquecido (campos, etiquetas, clientes) y reservas...');
    const existingCustomFields =
      (
        await apiRequest<Array<{ id: string; field_key: string }>>('crm', 'GET', '/v1/custom-fields', {
          apiKey: seedApiKey,
          allowStatuses: [404],
        })
      ).data ?? [];
    for (const cf of [
      { field_key: 'preferencia_presion', label: 'Preferencia de presión', field_type: 'TEXT' },
      { field_key: 'alergias_botanicas', label: 'Alergias botánicas', field_type: 'TEXT' },
    ]) {
      if (!existingCustomFields.some((f) => f.field_key === cf.field_key)) {
        await apiRequest('crm', 'POST', '/v1/custom-fields', {
          apiKey: seedApiKey,
          allowStatuses: [404, 409],
          body: cf,
        });
      }
    }

    const existingCrmTags =
      (
        await apiRequest<Array<{ id: string; name: string }>>('crm', 'GET', '/v1/tags', {
          apiKey: seedApiKey,
          allowStatuses: [404],
        })
      ).data ?? [];
    for (const tag of [
      { name: 'VIP', color: '#2d6a4f' },
      { name: 'Frecuente', color: '#1e4e68' },
    ]) {
      if (!existingCrmTags.some((t) => t.name.toLowerCase() === tag.name.toLowerCase())) {
        await apiRequest('crm', 'POST', '/v1/tags', {
          apiKey: seedApiKey,
          allowStatuses: [404, 409],
          body: tag,
        });
      }
    }

    const clientsByEmail: Record<string, string> = {};
    for (const c of [
      {
        full_name: 'Sofía Méndez',
        email: DEMO_CUSTOMER_EMAIL,
        phone: '+56 9 8123 4567',
        notes: 'Clienta demo con acceso B2C, membresía mensual e historial de facturas.',
        metadata: { preferencia_presion: 'Media-profunda', alergias_botanicas: 'Ninguna' },
      },
      {
        full_name: 'Valentina Morales',
        email: 'valentina.morales@example.com',
        phone: '+56 9 7456 1234',
        notes: 'Prefiere aromaterapia de lavanda y presión media.',
        metadata: { preferencia_presion: 'Media', alergias_botanicas: 'Ninguna' },
      },
      {
        full_name: 'Matías Fuenzalida',
        email: 'matias.fuenzalida@example.com',
        phone: '+56 9 6321 9876',
        notes: 'Corredor amateur, sesiones mensuales de descarga muscular.',
        metadata: { preferencia_presion: 'Fuerte', alergias_botanicas: 'Eucalipto' },
      },
    ]) {
      const search = await apiRequest<Array<{ id: string }>>('crm', 'POST', '/v1/clients/search', {
        apiKey: seedApiKey,
        body: {
          filter: { and: [{ field: 'email', operator: 'eq', value: c.email }] },
          pagination: { page: 1, limit: 1 },
        },
      });
      if (search.data && search.data.length > 0) {
        clientsByEmail[c.email] = search.data[0].id;
      } else {
        const created = await apiRequest<{ id: string }>('crm', 'POST', '/v1/clients', {
          apiKey: seedApiKey,
          body: c,
        });
        if (created.data?.id) clientsByEmail[c.email] = created.data.id;
      }
      console.log(`  ✓ Cliente CRM: ${c.full_name} (${c.email})`);
    }

    const demoCrmClientId = clientsByEmail[DEMO_CUSTOMER_EMAIL] || '';
    let demoBookingId = '';

    if (demoCrmClientId && srv1Id) {
      const existingBookings =
        (
          await apiRequest<Array<{ id: string; notes?: string | null }>>(
            'bookings',
            'POST',
            '/v1/bookings/search',
            {
              apiKey: seedApiKey,
              body: {
                filter: { and: [{ field: 'client_id', operator: 'eq', value: demoCrmClientId }] },
                pagination: { page: 1, limit: 10 },
              },
            },
          )
        ).data ?? [];

      const seededBooking = existingBookings.find((b) =>
        (b.notes || '').includes('seed-demo-booking-primary'),
      );
      if (seededBooking) {
        demoBookingId = seededBooking.id;
      } else {
        const createdBooking = await apiRequest<{ id: string }>('bookings', 'POST', '/v1/bookings', {
          apiKey: seedApiKey,
          idempotencyKey: 'koan-demo-booking-customer-001',
          allowStatuses: [409],
          body: {
            client_id: demoCrmClientId,
            calendar_id: calendarId || null,
            event_id: sampleEvent1.data?.id ?? null,
            starts_at: isoDateAtOffset(1, 14, 0),
            ends_at: isoDateAtOffset(1, 15, 0),
            timezone: 'America/Santiago',
            status: 'SCHEDULED',
            currency: 'CLP',
            notes: 'Reserva demo cliente (seed-demo-booking-primary)',
            items: [
              {
                catalog_item_id: srv1Id,
                name_snapshot: 'Masaje Descontracturante Profundo',
                unit_price_snapshot: 45000,
                tax_rate_bps: 1900,
                tax_included: true,
                duration_minutes_snapshot: 60,
                buffer_minutes_snapshot: 15,
                quantity: 1,
              },
            ],
          },
        });
        demoBookingId = createdBooking.data?.id ?? '';
      }
      console.log(`  ✓ Reserva del cliente demo vinculada (${demoBookingId || 'existente'})`);
    }

    // 9. Offers & Coupons (offers-api)
    console.log('\n🏷️  [9/11] Promociones públicas y cupones (offers-api)...');
    const existingOffers =
      (
        await apiRequest<Array<{ id: string; name: string; code?: string | null }>>(
          'offers',
          'POST',
          '/v1/offers/search',
          {
            apiKey: seedApiKey,
            allowStatuses: [403, 404],
            body: { pagination: { page: 1, limit: 50 } },
          },
        )
      ).data ?? [];

    if (!existingOffers.some((o) => o.name === 'Mañanas de Calma — 15% OFF')) {
      await apiRequest('offers', 'POST', '/v1/offers', {
        apiKey: seedApiKey,
        allowStatuses: [403, 409],
        body: {
          offer_type: 'PROMOTION',
          name: 'Mañanas de Calma — 15% OFF',
          description: 'Descuento automático de lunes a viernes entre 09:30 y 12:30 en terapias.',
          discount_type: 'PERCENTAGE_BPS',
          discount_value: 1500,
          max_discount_amount: 12000,
          currency: 'CLP',
          starts_at: new Date().toISOString(),
          min_subtotal_amount: 0,
          priority: 10,
          is_stackable: true,
          is_public: true,
          is_active: true,
          conditions: {
            schedule: {
              timezone: 'America/Santiago',
              windows: [{ days: [1, 2, 3, 4, 5], start: '09:30', end: '12:30' }],
            },
          },
          targets: [{ scope_type: 'ALL' }],
        },
      });
      console.log('  ✓ Promoción pública creada: Mañanas de Calma — 15% OFF');
    } else {
      console.log('  · Promoción pública ya existe');
    }

    if (!existingOffers.some((o) => (o.code || '').toUpperCase() === DEMO_COUPON_CODE)) {
      await apiRequest('offers', 'POST', '/v1/offers', {
        apiKey: seedApiKey,
        allowStatuses: [403, 409],
        body: {
          offer_type: 'COUPON',
          code: DEMO_COUPON_CODE,
          name: 'Cupón Bienvenida Kōan 10% OFF',
          description: '10% de descuento en tu próxima reserva o producto botánico.',
          discount_type: 'PERCENTAGE_BPS',
          discount_value: 1000,
          currency: 'CLP',
          starts_at: new Date().toISOString(),
          min_subtotal_amount: 0,
          priority: 20,
          is_stackable: true,
          is_public: false,
          is_active: true,
          targets: [{ scope_type: 'ALL' }],
        },
      });
      console.log(`  ✓ Cupón creado: ${DEMO_COUPON_CODE} (10% OFF)`);
    } else {
      console.log(`  · Cupón ya existe: ${DEMO_COUPON_CODE}`);
    }

    // 10. Billing: Plan, Subscription & 3 Realistic Invoices (billing-api)
    console.log('\n💳 [10/11] Facturación, abonos parciales y membresías (billing-api)...');
    const existingPlans =
      (
        await apiRequest<Array<{ id: string; code: string }>>('billing', 'GET', '/v1/plans', {
          apiKey: seedApiKey,
          allowStatuses: [403, 404],
        })
      ).data ?? [];

    let membershipPlanId = existingPlans.find((p) => p.code === 'KOAN-MENSUAL')?.id || '';
    if (!membershipPlanId) {
      const createdPlan = await apiRequest<{ id: string }>('billing', 'POST', '/v1/plans', {
        apiKey: seedApiKey,
        allowStatuses: [403, 409],
        body: {
          code: 'KOAN-MENSUAL',
          name: 'Membresía Kōan Mensual',
          description: 'Incluye 2 terapias mensuales de 60 min y 10% OFF en tienda botánica.',
          billing_interval: 'MONTH',
          interval_count: 1,
          trial_days: 0,
          grace_period_days: 5,
          amount: 79000,
          currency: 'CLP',
          tax_rate_bps: 1900,
          tax_included: true,
          is_active: true,
        },
      });
      membershipPlanId = createdPlan.data?.id ?? '';
      console.log(`  ✓ Plan recurrente creado: Membresía Kōan Mensual (${membershipPlanId})`);
    } else {
      console.log('  · Plan recurrente ya existe: KOAN-MENSUAL');
    }

    if (demoCrmClientId && membershipPlanId) {
      const existingSubs =
        (
          await apiRequest<Array<{ id: string; plan_id: string }>>(
            'billing',
            'POST',
            '/v1/subscriptions/search',
            {
              apiKey: seedApiKey,
              allowStatuses: [403, 404],
              body: {
                filter: { and: [{ field: 'client_id', operator: 'eq', value: demoCrmClientId }] },
                pagination: { page: 1, limit: 10 },
              },
            },
          )
        ).data ?? [];

      if (!existingSubs.some((s) => s.plan_id === membershipPlanId)) {
        await apiRequest('billing', 'POST', '/v1/subscriptions', {
          apiKey: seedApiKey,
          idempotencyKey: 'koan-demo-sub-001',
          allowStatuses: [403, 409],
          body: {
            plan_id: membershipPlanId,
            client_id: demoCrmClientId,
            gateway_provider: 'MANUAL',
            status: 'ACTIVE',
          },
        });
        console.log('  ✓ Membresía activa creada para cliente demo');
      } else {
        console.log('  · Membresía activa ya existe para cliente demo');
      }
    }

    if (demoCrmClientId) {
      const existingInvoices =
        (
          await apiRequest<Array<{ id: string; status: string; metadata?: Record<string, unknown> }>>(
            'billing',
            'POST',
            '/v1/invoices/search',
            {
              apiKey: seedApiKey,
              allowStatuses: [403, 404],
              body: {
                filter: { and: [{ field: 'client_id', operator: 'eq', value: demoCrmClientId }] },
                pagination: { page: 1, limit: 50 },
              },
            },
          )
        ).data ?? [];

      const findInv = (seedKey: string) =>
        existingInvoices.find((inv) => inv.metadata?.seed_key === seedKey);

      // Invoice 1: PAID (with discount + 19% IVA)
      if (!findInv('koan-inv-paid')) {
        const invPaid = await apiRequest<{ id: string; total_amount: number }>(
          'billing',
          'POST',
          '/v1/invoices',
          {
            apiKey: seedApiKey,
            idempotencyKey: 'koan-demo-inv-paid-001',
            allowStatuses: [403, 409],
            body: {
              client_id: demoCrmClientId,
              currency: 'CLP',
              status: 'OPEN',
              notes: 'Sesión completada y pagada con descuento de bienvenida',
              metadata: { seed_key: 'koan-inv-paid' },
              items: [
                {
                  description_snapshot: 'Pack Desconexión Total (Masaje 60m + Aceite Lavanda)',
                  sku_snapshot: 'KOAN-BND-001',
                  quantity: 1,
                  unit_price_snapshot: 57900,
                  discount_amount_snapshot: 5790,
                  tax_rate_bps: 1900,
                  tax_included: true,
                },
              ],
            },
          },
        );
        if (invPaid.data?.id) {
          await apiRequest('billing', 'POST', `/v1/invoices/${invPaid.data.id}/checkout`, {
            apiKey: seedApiKey,
            idempotencyKey: 'koan-demo-pay-paid-001',
            allowStatuses: [403, 409],
            body: {
              provider: 'MANUAL',
              payment_source: 'MANUAL',
              amount: invPaid.data.total_amount,
              payment_method_type: 'TRANSFERENCIA',
              reference: 'TRF-KOAN-2026-01',
            },
          });
          console.log('  ✓ Factura PAID sembrada con pago completo');
        }
      } else {
        console.log('  · Factura PAID ya existe');
      }

      // Invoice 2: PARTIALLY_PAID (50.000 CLP total, 20.000 CLP paid, 30.000 CLP pending)
      if (!findInv('koan-inv-partial')) {
        const invPartial = await apiRequest<{ id: string }>('billing', 'POST', '/v1/invoices', {
          apiKey: seedApiKey,
          idempotencyKey: 'koan-demo-inv-partial-001',
          allowStatuses: [403, 409],
          body: {
            client_id: demoCrmClientId,
            currency: 'CLP',
            status: 'OPEN',
            due_at: isoDateAtOffset(7, 23, 59),
            notes: 'Programa de 2 sesiones — abono inicial del 40%',
            metadata: { seed_key: 'koan-inv-partial' },
            items: [
              {
                description_snapshot: 'Ritual Aromaterapia Clínica (Bono 2 sesiones)',
                sku_snapshot: 'KOAN-SRV-002',
                quantity: 1,
                unit_price_snapshot: 50000,
                discount_amount_snapshot: 0,
                tax_rate_bps: 1900,
                tax_included: true,
              },
            ],
          },
        });
        if (invPartial.data?.id) {
          await apiRequest('billing', 'POST', `/v1/invoices/${invPartial.data.id}/checkout`, {
            apiKey: seedApiKey,
            idempotencyKey: 'koan-demo-pay-partial-001',
            allowStatuses: [403, 409],
            body: {
              provider: 'MANUAL',
              payment_source: 'MANUAL',
              amount: 20000,
              payment_method_type: 'TRANSFERENCIA',
              reference: 'ABONO-KOAN-001',
            },
          });
          console.log('  ✓ Factura PARTIALLY_PAID sembrada (20.000 / 50.000 CLP)');
        }
      } else {
        console.log('  · Factura PARTIALLY_PAID ya existe');
      }

      // Invoice 3: OPEN linked to demoBookingId
      if (!findInv('koan-inv-open')) {
        await apiRequest('billing', 'POST', '/v1/invoices', {
          apiKey: seedApiKey,
          idempotencyKey: 'koan-demo-inv-open-001',
          allowStatuses: [403, 409],
          body: {
            client_id: demoCrmClientId,
            booking_id: demoBookingId || null,
            currency: 'CLP',
            status: 'OPEN',
            due_at: isoDateAtOffset(3, 23, 59),
            notes: 'Factura asociada a tu próxima reserva agendada',
            metadata: { seed_key: 'koan-inv-open' },
            items: [
              {
                description_snapshot: 'Masaje Descontracturante Profundo (60 min)',
                sku_snapshot: 'KOAN-SRV-001',
                quantity: 1,
                unit_price_snapshot: 45000,
                discount_amount_snapshot: 0,
                tax_rate_bps: 1900,
                tax_included: true,
              },
            ],
          },
        });
        console.log('  ✓ Factura OPEN sembrada y vinculada a la reserva demo');
      } else {
        console.log('  · Factura OPEN ya existe');
      }
    }

    // 11. Customer Auth Config & Demo B2C Account (identity-api)
    console.log('\n🔐 [11/11] Acceso de Clientes B2C (customer_auth)...');
    await apiRequest('identity', 'PUT', '/v1/customer-auth/admin/config', {
      apiKey: seedApiKey,
      allowStatuses: [403],
      body: {
        allow_self_registration: true,
        password_enabled: true,
        otp_enabled: true,
        require_email_verification: false,
        allowed_redirect_origins: [
          'http://localhost:4321',
          'http://127.0.0.1:4321',
          'http://localhost:4322',
        ],
      },
    });
    console.log('  ✓ Configuración customer_auth activada (contraseña + OTP + autorregistro)');

    // Register demo B2C customer if not already present
    await apiRequest('identity', 'POST', `/v1/customer-auth/${DEMO_SLUG}/register`, {
      allowStatuses: [201, 409],
      body: {
        email: DEMO_CUSTOMER_EMAIL,
        password: DEMO_CUSTOMER_PASS,
        full_name: 'Sofía Méndez',
      },
    });

    const accountsRes = await apiRequest<
      Array<{ id: string; email: string; email_verified_at: string | null; crm_client_id: string | null }>
    >('identity', 'GET', `/v1/customer-auth/admin/accounts?q=${encodeURIComponent(DEMO_CUSTOMER_EMAIL)}`, {
      apiKey: seedApiKey,
      allowStatuses: [403, 404],
    });
    const demoAccount = (accountsRes.data ?? []).find(
      (a) => a.email.toLowerCase() === DEMO_CUSTOMER_EMAIL,
    );

    if (demoAccount) {
      if (!demoAccount.email_verified_at) {
        const verReq = await apiRequest<{ issued: boolean; delivery?: { code: string } }>(
          'identity',
          'POST',
          `/v1/customer-auth/${DEMO_SLUG}/email/verification/request`,
          {
            apiKey: seedApiKey,
            allowStatuses: [403, 404],
            body: { email: DEMO_CUSTOMER_EMAIL },
          },
        );
        if (verReq.data?.delivery?.code) {
          await apiRequest('identity', 'POST', `/v1/customer-auth/${DEMO_SLUG}/email/verify`, {
            allowStatuses: [200, 400],
            body: { email: DEMO_CUSTOMER_EMAIL, token: verReq.data.delivery.code },
          });
        }
      }

      if (demoCrmClientId && demoAccount.crm_client_id !== demoCrmClientId) {
        await apiRequest('identity', 'PATCH', `/v1/customer-auth/admin/accounts/${demoAccount.id}`, {
          apiKey: seedApiKey,
          body: { crm_client_id: demoCrmClientId, is_active: true },
        });
      }
      console.log(`  ✓ Cuenta B2C lista y vinculada a CRM: ${DEMO_CUSTOMER_EMAIL}`);
    }
  } finally {
    // Always revoke temporary high-privilege seed key
    await apiRequest('identity', 'DELETE', `/v1/tenants/${tenant.id}/api-keys/${seedKeyId}`, {
      apiKey: PLATFORM_ADMIN_API_KEY,
      allowStatuses: [204, 404],
    });
  }

  if (WRITE_DEMO_ENV_PATH && mintedSiteKey) {
    writeDemoEnvFile(WRITE_DEMO_ENV_PATH, {
      IKEDA_API_URL: DEMO_SITE_PUBLIC_API_URL,
      IKEDA_ROUTING_MODE: 'monolith',
      IKEDA_API_KEY: mintedSiteKey,
      IKEDA_TENANT_ID: tenant.id,
      IKEDA_TENANT_SLUG: DEMO_SLUG,
      IKEDA_CALENDAR_ID: calendarId,
      ALLOW_INSECURE_HTTP_URLS: 'true',
    });
    console.log(`\n📝 Variables sincronizadas automáticamente en ${WRITE_DEMO_ENV_PATH}`);
  }

  console.log('\n======================================================================');
  console.log('✅ Seed completo de Kōan Studio (demo-showcase) finalizado con éxito.');
  console.log('======================================================================');
  console.log('Variables para examples/demo-site/.env:\n');
  console.log(`IKEDA_API_URL=${DEMO_SITE_PUBLIC_API_URL}`);
  console.log(`IKEDA_ROUTING_MODE=monolith`);
  console.log(`IKEDA_TENANT_ID=${tenant.id}`);
  console.log(`IKEDA_TENANT_SLUG=${DEMO_SLUG}`);
  console.log(`IKEDA_CALENDAR_ID=${calendarId}`);
  if (mintedSiteKey) {
    console.log(`IKEDA_API_KEY=${mintedSiteKey}`);
  } else {
    console.log('# IKEDA_API_KEY=<usa la clave existente o ejecuta con ROTATE_SITE_API_KEY=true>');
  }
  console.log('\n👤 Cliente B2C Demo (/login -> /mi-cuenta):');
  console.log(`   Email:      ${DEMO_CUSTOMER_EMAIL}`);
  console.log(`   Contraseña: ${DEMO_CUSTOMER_PASS}`);
  console.log(`\n🏷️  Cupón Demo (/reservar): ${DEMO_COUPON_CODE} (10% OFF)`);
  if (previewPath) {
    console.log(`\n🔎 URL de prueba para borrador (TTL 30 min): http://localhost:4321${previewPath}`);
  }
  console.log('');
}

main().catch((err) => {
  console.error('\n❌ Error ejecutando seed-demo-tenant.ts:', err);
  process.exit(1);
});
