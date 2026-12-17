# Kōan Studio — Sitio Showcase (`examples/demo-site`)

Sitio web de referencia construido con **Astro 5 (SSG + SSR en Cloudflare Pages)** y **`@ikedadev/sdk`** que demuestra todas las capacidades de `ikedadev-platform` para el negocio ficticio híbrido **Kōan Studio — Bienestar, Terapias & Tienda Botánica** (`slug: demo-showcase`).

## Capacidades demostradas

- **Landing editable (SSG):** consume `site_sections` (`hero`, `about`, `highlights`, `cta`, `contact`) de `content-api` con `ETag`/`304`.
- **Blog + Vista Previa de Borrador:** `/blog`, `/blog/[slug]` (SSG con SEO y `content_html` sanitizado) y `/preview?token=...` (SSR con `Cache-Control: no-store` y `noindex, nofollow`).
- **Galería Fotográfica (`/galeria`):** consume `GET /v1/galleries?status=PUBLISHED&include_items=true` con degradación elegante ante `403 MODULE_DISABLED`.
- **Catálogo Híbrido (`/servicios`, `/productos`, `/productos/[id]`):** Servicios agendables, Productos con variantes y Pack/Bundle en CLP.
- **Agenda y Reservas en Vivo (`/reservar`):**
  - `GET /api/schedule?from=...&to=...&duration=...` (SSR, **cero PII**, validación Zod máx. 14 días).
  - `POST /api/bookings` (SSR, validación Zod + honeypot anti-bot + `Idempotency-Key`, crea/reutiliza cliente en `crm-api`, bloque en `events-api` y reserva en `bookings-api`).
- **Suspensión Automática (`Layout.astro` + `404.astro`):** consulta `getAstroSiteStatus()` en build/SSR y muestra pantalla limpia de sitio fuera de servicio (`noindex, nofollow`) sin romper el build (`getStaticPaths()` devuelve `[]`).

---

## 1. Sembrar el Tenant Demo (`demo-showcase`)

### Opción A — Automático con Docker Compose (Local Dev)
Al levantar un volumen limpio de `docker-compose.yml` o `docker-compose.lite.yml`, PostgreSQL ejecuta automáticamente `scripts/seed-demo-tenant.sh` (`02_seed_demo_tenant.sh`), igual que `seed-anami-masoterapia.sh`.

Si ya tienes el contenedor corriendo y quieres aplicarlo manualmente sin borrar datos:

```bash
docker exec -i ikedadev-lite-postgres sh < scripts/seed-demo-tenant.sh
```

Credenciales locales generadas por `seed-demo-tenant.sh`:
- **Portal Web (`demo-showcase`):** `admin@koanstudio.cl` / `Admin123!`
- **Variables para `examples/demo-site/.env`:**
  - `IKEDA_API_URL=http://localhost:8080`
  - `IKEDA_API_KEY=ik_dev_koan_demo_site_local_2026`
  - `IKEDA_TENANT_ID=a1b2c3d4-0001-4000-8000-000000000001`
  - `IKEDA_CALENDAR_ID=a1b2c3d4-0002-4000-8000-000000000001`

### Opción B — Vía API HTTP (QA / Neon / Entornos Remotos)
Con `ikeda-monolith` corriendo y las migraciones aplicadas (incluyendo `20261217000001_create_galleries.sql`), ejecuta el script HTTP idempotente desde la raíz del monorepo:

```bash
IKEDA_API_URL=http://localhost:8080 \
PLATFORM_ADMIN_API_KEY=<TU_PLATFORM_ADMIN_API_KEY> \
npx tsx scripts/seed-demo-tenant.ts
```

Al finalizar, el script imprimirá las variables listas para pegar en `examples/demo-site/.env` y una URL temporal `/preview?token=...` para probar el artículo borrador.

---

## 2. Levantar el Sitio Localmente

```bash
cd packages/sdk && npm run build
cd ../../examples/demo-site
cp .env.example .env
# (Opcional) Pega IKEDA_API_URL, IKEDA_API_KEY, IKEDA_TENANT_ID e IKEDA_CALENDAR_ID en .env
npm install
npm run dev
```

> **Modo fallback local:** Si dejas `IKEDA_API_KEY` vacía en local, el sitio compila y renderiza con datos tipados de demostración para desarrollo rápido.

---

## 3. Validación y Build de Producción

```bash
cd examples/demo-site
npm run check   # astro check (TypeScript estricto)
npm test        # vitest (URLs, formato CLP, agenda cero-PII, estado suspendido)
npm run build   # SSG + Cloudflare Pages worker
```

---

## 4. Despliegue en Cloudflare Pages

1. Conecta el repositorio en Cloudflare Pages con **Root directory:** `examples/demo-site` y **Build command:** `npm run build` (**Output:** `dist`).
2. Configura las variables de entorno **solo en servidor/build** (jamás `PUBLIC_*`):
   - `IKEDA_API_URL`
   - `IKEDA_API_KEY`
   - `IKEDA_TENANT_ID`
   - `IKEDA_CALENDAR_ID`
3. Crea un **Deploy Hook** en Cloudflare Pages y regístralo en:
   - `content-api` (`/v1/webhooks`) para reconstruir al publicar artículos, secciones o galerías.
   - `identity-api` (`tenant_webhooks`, modo `DEBOUNCED >= 70s`, eventos `tenant.status.updated` y `tenant.features.updated`) para activar/desactivar la pantalla de suspensión automáticamente.

---

## 5. Checklist de Pruebas End-to-End

1. **Edición de secciones:** Entra a `portal/web` → **Mi Sitio Web** → edita `hero` o `about` → publica y dispara el Deploy Hook (o recarga en dev).
2. **Vista previa de borrador:** Abre la URL `/preview?token=...` generada por el seed (o desde **Blog** en `portal/web`) y verifica `Cache-Control: no-store`.
3. **Reserva real:** Entra a `/reservar`, elige un servicio, selecciona un bloque libre y envía el formulario; verifica el código de reserva y que el bloque aparezca ocupado al recargar (y en `portal/web` → **Agenda y Reservas**).
4. **Suspensión automática:** Suspende `demo-showcase` desde **Negocios** (`platform:admin`); al reconstruir el sitio, `Layout.astro` y `404.astro` mostrarán la pantalla de suspensión con `noindex, nofollow`.
