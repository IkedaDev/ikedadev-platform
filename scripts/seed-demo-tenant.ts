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

const BASE_URL = (process.env.IKEDA_API_URL || 'http://localhost:8080').replace(/\/+$/, '');
const PLATFORM_ADMIN_API_KEY = (process.env.PLATFORM_ADMIN_API_KEY || '').trim();
const ROTATE_SITE_API_KEY = process.env.ROTATE_SITE_API_KEY === 'true';

const DEMO_SLUG = 'demo-showcase';
const DEMO_NAME = 'Kōan Studio';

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
  service: 'identity' | 'content' | 'catalog' | 'events' | 'crm' | 'bookings' | 'media',
  method: string,
  path: string,
  options: {
    apiKey: string;
    body?: unknown;
    idempotencyKey?: string;
    allowStatuses?: number[];
  },
): Promise<{ status: number; data: T | undefined; raw: unknown }> {
  const url = `${BASE_URL}/${service}${path}`;
  const headers: Record<string, string> = {
    'X-Api-Key': options.apiKey,
    Accept: 'application/json',
  };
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
    billing: true,
    notifications: true,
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
];

async function main() {
  console.log(`\n🌿 [seed-demo-tenant] Seeding "${DEMO_NAME}" (${DEMO_SLUG}) against ${BASE_URL}...\n`);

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

  // Ensure least-privilege Site API Key exists
  const existingKeys = await apiRequest<Array<{ id: string; name: string; is_active: boolean }>>(
    'identity',
    'GET',
    `/v1/tenants/${tenant.id}/api-keys`,
    { apiKey: PLATFORM_ADMIN_API_KEY },
  );
  const existingSiteKey = (existingKeys.data ?? []).find(
    (k) => k.name === 'Kōan Demo Site (Astro)' && k.is_active,
  );
  let mintedSiteKey: string | null = null;
  if (!existingSiteKey || ROTATE_SITE_API_KEY) {
    if (existingSiteKey && ROTATE_SITE_API_KEY) {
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
  } else {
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

    // 7. CRM Clients & Sample Booking (crm-api + bookings-api)
    console.log('\n👥 [7/7] Clientes CRM y reserva de ejemplo...');
    const clientIds: string[] = [];
    for (const c of [
      {
        full_name: 'Valentina Morales',
        email: 'valentina.morales@example.com',
        phone: '+56 9 7456 1234',
        notes: 'Prefiere aromaterapia de lavanda y presión media.',
      },
      {
        full_name: 'Matías Fuenzalida',
        email: 'matias.fuenzalida@example.com',
        phone: '+56 9 6321 9876',
        notes: 'Corredor amateur, sesiones mensuales de descarga muscular.',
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
        clientIds.push(search.data[0].id);
      } else {
        const created = await apiRequest<{ id: string }>('crm', 'POST', '/v1/clients', {
          apiKey: seedApiKey,
          body: c,
        });
        if (created.data?.id) clientIds.push(created.data.id);
      }
      console.log(`  ✓ Cliente CRM: ${c.full_name}`);
    }

    if (clientIds[0] && srv1Id) {
      await apiRequest('bookings', 'POST', '/v1/bookings', {
        apiKey: seedApiKey,
        idempotencyKey: 'koan-demo-booking-001',
        allowStatuses: [409],
        body: {
          client_id: clientIds[0],
          calendar_id: calendarId || null,
          event_id: sampleEvent1.data?.id ?? null,
          starts_at: isoDateAtOffset(1, 14, 0),
          ends_at: isoDateAtOffset(1, 15, 0),
          timezone: 'America/Santiago',
          status: 'SCHEDULED',
          currency: 'CLP',
          notes: 'Reserva de ejemplo generada por seed-demo-tenant.ts',
          items: [
            {
              catalog_item_id: srv1Id,
              name_snapshot: 'Masaje Descontracturante Profundo',
              unit_price_snapshot: 45000,
              duration_minutes_snapshot: 60,
              buffer_minutes_snapshot: 15,
              quantity: 1,
            },
          ],
        },
      });
      console.log('  ✓ Reserva de ejemplo registrada (idempotente)');
    }
  } finally {
    // Always revoke temporary high-privilege seed key
    await apiRequest('identity', 'DELETE', `/v1/tenants/${tenant.id}/api-keys/${seedKeyId}`, {
      apiKey: PLATFORM_ADMIN_API_KEY,
      allowStatuses: [204, 404],
    });
  }

  console.log('\n======================================================================');
  console.log('✅ Seed de Kōan Studio (demo-showcase) completado con éxito.');
  console.log('======================================================================');
  console.log('Copia estas variables en examples/demo-site/.env:\n');
  console.log(`IKEDA_API_URL=${BASE_URL}`);
  console.log(`IKEDA_TENANT_ID=${tenant.id}`);
  console.log(`IKEDA_CALENDAR_ID=${calendarId}`);
  if (mintedSiteKey) {
    console.log(`IKEDA_API_KEY=${mintedSiteKey}`);
  } else {
    console.log('# IKEDA_API_KEY=<usa la clave existente o ejecuta con ROTATE_SITE_API_KEY=true>');
  }
  if (previewPath) {
    console.log(`\n🔎 URL de prueba para borrador (TTL 30 min): http://localhost:4321${previewPath}`);
  }
  console.log('');
}

main().catch((err) => {
  console.error('\n❌ Error ejecutando seed-demo-tenant.ts:', err);
  process.exit(1);
});
