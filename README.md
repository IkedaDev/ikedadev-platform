# ikedadev-platform

Monorepo modular en **Rust (Cargo Workspace)** diseñado bajo **Clean Architecture** y **aislamiento multi-tenant estricto (PostgreSQL RLS)** para alojar el ecosistema de microservicios de la plataforma IkedaDev (y su **Monolito Modular Lite** `ikeda-monolith` vía Cargo Features), acompañado del **Portal SaaS administrativo (`portal/bff` + `portal/web`)** con **Design System Kropy**, branding dinámico por tenant y **Auth Nativo** (Argon2id + RS256 JWKS + Refresh Tokens con rotación).

---

## 🏛️ Estructura del Monorepo

```text
ikedadev-platform/
├── Cargo.toml                           # Workspace root con dependencias unificadas
├── docker-compose.yml                   # Entorno local por perfiles (postgres, apis, full, observability)
├── docker-compose.lite.yml              # Modo Lite (< 1 GB RAM): Postgres 17 + ikeda-monolith + portal-bff
├── crates/
│   └── ikeda-core/                      # Librería compartida por los 12 microservicios
│       ├── response/                    # ApiResponse<T>, PaginatedApiResponse<T>, PaginationMeta
│       ├── error/                       # AppError mapeado a HTTP con enmascaramiento seguro en 500
│       ├── tenant/                      # TenantContext, Extractor Axum (JWT JWKS + CachedApiKeyValidator)
│       ├── criteria/                    # Criteria Pattern (AND/OR recursivo) + sqlx_builder (feature `sqlx`)
│       ├── crypto.rs                    # AesGcmSecretCipher (AES-256-GCM para billing-api y notifications-api)
│       ├── db.rs / etag.rs              # Pool PostgreSQL (create_pool, begin_tenant_tx) y helpers ETag
│       ├── money.rs                     # Multi-moneda ISO 4217 (CurrencyCode) y aritmética entera i128 (impuestos/descuentos)
│       └── observability/               # init_tracing (JSON/pretty), http_trace_layer y request_id_layer (X-Request-Id)
├── services/
│   ├── events-api/                      # Calendarios, eventos, recurrencia RFC 5545 y disponibilidad
│   ├── crm-api/                         # Clientes finales multi-tenant, JSONB metadata y búsqueda Criteria
│   ├── identity-api/                    # Tenants, API Keys M2M (SHA-256), usuarios y Auth Nativo (Argon2id + RS256 JWKS)
│   ├── ikeda-monolith/                  # Cáscara delgada del Monolito Modular (Cargo features: lite | full)
│   ├── catalog-api/                     # Categorías, servicios, productos, bundles, variantes y batch lookup
│   ├── bookings-api/                    # Reservas multi-servicio con snapshots congelados, estados e idempotencia
│   ├── telemetry-api/                   # Eventos append-only (TRACKING/AUDIT), timeline de cliente y métricas
│   ├── content-api/                     # Headless CMS multi-tenant (TipTap JSON/HTML, SSR+SSG, Deploy Hooks)
│   ├── media-api/                       # Servicio transversal de medios multi-tenant (Cloudflare R2/BYOS, cuotas, RLS)
│   ├── billing-api/                     # Cobros multi-pasarela (Mercado Pago/Manual), suscripciones, multi-moneda y RLS
│   ├── notifications-api/               # Notificaciones agnósticas (v1 Email: Resend/Postmark/SMTP), AES-256-GCM, idempotencia y RLS
│   ├── offers-api/                      # Promociones, cupones, horarios Happy Hour, evaluación de descuentos, canjes y Deploy Hooks
│   └── inventory-api/                   # Stock multi-bodega exacto (BIGINT), Kardex append-only, reservas TTL y consulta batch en vivo
├── deploy/
│   └── observability/                   # Stack opcional local/K3s: Grafana Loki, Promtail y Grafana pre-aprovisionado
├── scripts/
│   ├── init-databases.sh                # Crea las 12 DBs, aplica migraciones y siembra tenant/key local
│   ├── test-api.sh / test-api.ps1       # Scripts de smoke test local
├── docs/
│   ├── hosting-k3s-argocd.md            # Guía operativa de hosting en K3s con ArgoCD (multi-stage QA/Prod)
│   ├── ikeda-api-contract.md            # Contrato oficial de APIs, DTOs y 45 scopes
│   ├── monolith-lite-and-custom-builds.md # Guía de builds Lite/Full/Custom del monolito
│   └── platform-documentation.html      # Documentación técnica interactiva de la plataforma
├── packages/
│   └── sdk/                             # SDK TypeScript oficial (@ikedadev/sdk, 0 deps de runtime)
├── portal/                              # Portal SaaS multi-tenant (BFF Hono + Web React/Vite + Design System Kropy)
│   ├── README.md                        # Guía completa de arquitectura, branding, telemetría y despliegue
│   ├── bff/                             # Backend-for-Frontend con sesiones HttpOnly, /api/settings, X-Request-Id y AUDIT
│   └── web/                             # SPA administrativa en React 19 + TypeScript + Vite (Cloudflare Pages)
└── .github/workflows/
    ├── ci.yml                           # Quality Gate del workspace en PRs a main (fmt, clippy -D warnings, tests)
    ├── _dockerhub-publish.yml           # Workflow reusable multi-arch (linux/amd64, linux/arm64) + GitOps ikedadev-infra
    ├── ikeda-monolith-dockerhub.yml     # Build OCI multi-arch (cargo-chef) y push a Docker Hub
    ├── portal-bff-dockerhub.yml         # Build Node 22 Alpine de portal/bff y push a Docker Hub
    ├── platform-billing-cron.yml        # Cron diario de facturación SaaS (process-due + notify-expiring)
    ├── demo-site-ci.yml                 # Validación de ejemplo Astro SSG contra @ikedadev/sdk
    ├── inventory-api.yml                # Validación dedicada + PostgreSQL 17 RLS/concurrencia para inventory-api
    └── sdk-ts.yml                       # Pipeline del SDK oficial TypeScript (@ikedadev/sdk)
```

---

## 🗺️ Servicios, Puertos, Bases de Datos y OpenAPI

| Servicio | Puerto Local | Base de Datos | Swagger UI | OpenAPI JSON | Health Check |
| :--- | :---: | :---: | :--- | :--- | :--- |
| **`events-api`** | `8080` | `events_db` | `http://localhost:8080/swagger-ui` | `http://localhost:8080/openapi.json` | `http://localhost:8080/health` |
| **`crm-api`** | `8081` | `crm_db` | `http://localhost:8081/swagger-ui` | `http://localhost:8081/openapi.json` | `http://localhost:8081/health` |
| **`identity-api`** | `8082` | `identity_db` | `http://localhost:8082/swagger-ui` | `http://localhost:8082/openapi.json` | `http://localhost:8082/health` |
| **`catalog-api`** | `8083` | `catalog_db` | `http://localhost:8083/swagger-ui` | `http://localhost:8083/openapi.json` | `http://localhost:8083/health` |
| **`bookings-api`** | `8084` | `bookings_db` | `http://localhost:8084/swagger-ui` | `http://localhost:8084/openapi.json` | `http://localhost:8084/health` |
| **`telemetry-api`** | `8085` | `telemetry_db` | `http://localhost:8085/swagger-ui` | `http://localhost:8085/openapi.json` | `http://localhost:8085/health` |
| **`content-api`** | `8086` | `content_db` | `http://localhost:8086/swagger-ui` | `http://localhost:8086/openapi.json` | `http://localhost:8086/health` |
| **`media-api`** | `8087` | `media_db` | `http://localhost:8087/swagger-ui` | `http://localhost:8087/openapi.json` | `http://localhost:8087/health` |
| **`billing-api`** | `8088` | `billing_db` | `http://localhost:8088/swagger-ui` | `http://localhost:8088/openapi.json` | `http://localhost:8088/health` |
| **`notifications-api`** | `8089` | `notifications_db` | `http://localhost:8089/swagger-ui` | `http://localhost:8089/openapi.json` | `http://localhost:8089/health` |
| **`offers-api`** | `8090` | `offers_db` | `http://localhost:8090/swagger-ui` | `http://localhost:8090/openapi.json` | `http://localhost:8090/health` |
| **`inventory-api`** | `8091` | `inventory_db` | `http://localhost:8091/swagger-ui` | `http://localhost:8091/openapi.json` | `http://localhost:8091/health` · `/ready` |
| **Monolito Lite (`ikeda-monolith`)** | `8080` | Multi-DB (`lite` / `full`) | `/identity/.well-known/jwks.json` | `/<mod>/swagger-ui` | `http://localhost:8080/health` · `/ready` |
| **PostgreSQL 17** | `5432` | Multi-DB (`events_db`, `crm_db`, `identity_db`, `catalog_db`, `bookings_db`, `telemetry_db`, `content_db`, `media_db`, `billing_db`, `notifications_db`, `offers_db`, `inventory_db`) | — | — | `pg_isready` |
| **Grafana / Loki** *(opcional)* | `3000` / `3100` | Volumen `loki_data` | — | — | `http://localhost:3100/ready` |
| **Portal SaaS BFF (`portal/bff`)** | `4000` | — (`SessionStore` + Auth Nativo) | — | — | `http://localhost:4000/health` |
| **Portal SaaS Web (`portal/web`)** | `5173` | — | — | — | `http://localhost:5173` |

> **Secciones Dinámicas del Sitio Web (`site_sections`) en `content-api`:** Módulo schema-driven separado del Blog (`/v1/sections`, `/v1/sections/by-key/{key}`) con RLS, sanitización `ammonia` en campos `richtext`, soporte `repeater`, bloqueo de estructura (`is_structure_locked` por `platform:admin`), `ETag`/`Cache-Control` para **Astro SSR** y eventos `section.*` en Deploy Hooks para **Astro SSG**.

```ts
// Ejemplo Astro (SSR o SSG) consumiendo todas las secciones publicadas en 1 llamada
const res = await fetch(`${import.meta.env.CONTENT_API_URL}/v1/sections?status=PUBLISHED`, {
  headers: { 'X-Api-Key': import.meta.env.CONTENT_READ_API_KEY },
});
const { data: sections } = await res.json();
const hero = sections.find((s: { section_key: string }) => s.section_key === 'hero')?.content;
```

---

## 🚀 Pila Tecnológica

- **Backend (Rust 1.85+, Edición 2021):** `axum`, `tokio`, `tower-http`, `sqlx` (PostgreSQL + `tls-rustls`), `utoipa` + `utoipa-swagger-ui`, `jsonwebtoken` (JWKS RS256), `rrule` (RFC 5545).
- **Observabilidad y Telemetría:** módulo compartido `ikeda_core::observability` (logs JSON/pretty vía `tracing`, correlación `X-Request-Id`, latencia y `tenant_id` sin registrar credenciales sensibles), microservicio `telemetry-api` (`:8085`) para eventos `TRACKING`/`AUDIT` y perfil opcional `observability` en Docker Compose (**Loki + Promtail + Grafana** en `deploy/observability/`).
- **Identidad y Autenticación Nativa:** `identity-api` (`NativeIdentityProvider` detrás de `IdentityProviderPort`) gestiona hashing **Argon2id** en `spawn_blocking`, emisión **JWT RS256** con rotación de `kid` (`GET /.well-known/jwks.json`) y claim `features: Vec<String>` con los módulos comerciales activos del tenant, **Refresh Tokens** opacos con rotación y detección de robo por `family_id` (RLS), rate limiting anti-fuerza bruta, y API Keys M2M (SHA-256) centralizadas en `identity_db` con caché (`CachedApiKeyValidator`, incluyendo `tenant_features` desde `authenticate_api_key`).
- **Aislamiento Multi-Tenant:** PostgreSQL **Row-Level Security (RLS)** habilitado y forzado (`ENABLE` + `FORCE ROW LEVEL SECURITY`) en todas las tablas de negocio.
- **Portal SaaS (`portal/`):** BFF en TypeScript + Hono (`portal/bff`, `@hono/node-server`, `zod`, endpoints `/api/settings`, `/api/branding/:slug`, `/api/billing/*`, `/api/platform/tenants/:id/subscription*`, `/webhooks/gateways/:provider` y `/internal/webhooks/billing`, con puerto `SubscriptionNotificationHook` conectado a `notifications-api`) y SPA en React 19 + Vite (`portal/web`, desplegable en Cloudflare Pages) con **Design System Kropy**, branding dinámico por tenant, vista de **Cobros y Suscripciones (`BillingView`)** y panel `platform:admin` para suscripciones SaaS y webhooks firmados de suspensión no destructiva.

---

## 🔒 Aislamiento Multi-Tenant y Seguridad

Todas las tablas de negocio en los 12 servicios aplican **RLS estricto** basado en la variable de sesión transaccional `app.current_tenant`:

```sql
ALTER TABLE <tabla> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <tabla> FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_<tabla> ON <tabla>
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
```

- Cada repositorio SQLx abre una transacción mediante `begin_tenant_tx(pool, tenant_id)` ejecutando `SELECT set_config('app.current_tenant', $1, true);` (local a la transacción, seguro con connection poolers como PgBouncer/Neon).
- `events-api`, `crm-api`, `catalog-api`, `bookings-api`, `telemetry-api`, `content-api`, `media-api`, `billing-api`, `notifications-api` y `offers-api` validan `X-Api-Key` contra `IDENTITY_DATABASE_URL` mediante la función `SECURITY DEFINER` `authenticate_api_key($1)` envuelta en `CachedApiKeyValidator` (con fallback a `DATABASE_URL` solo para pruebas locales aisladas).
- El traductor de `Criteria` a SQLx (`ikeda-core` con feature `sqlx`) valida todos los campos contra una whitelist por entidad, escapa wildcards `ILIKE` (`ESCAPE '\'`), limita la profundidad de anidamiento y usa parámetros vinculados (`push_bind`).
- El feature flag `dev-auth` está **deshabilitado por defecto** en todos los `Cargo.toml` y `Dockerfile`.

### 🔑 Taxonomía de Scopes Granulares y Módulos Comerciales (`1 API : N Módulos`)

La plataforma desacopla el **servicio técnico (API)** del **módulo comercial (`tenants.config.features`)** aplicando defensa en 3 capas (`portal/web`, `portal/bff` `requireFeature`, y Rust `ctx.require_feature(...)` → `403 MODULE_DISABLED`), 100% stateless desde el claim `features` del JWT o `tenant_features` de `authenticate_api_key`. En `content-api`, **`blog`**, **`site_sections`** y **`gallery`** (opt-in, default `false`) se habilitan y comercializan de forma independiente (con fallback legacy desde `features.content` solo para `blog` y `site_sections`).

`POST /v1/api-keys` exige al menos 1 scope válido perteneciente a la whitelist oficial (`GET /v1/api-keys/scopes`), valida que los módulos asociados estén activos en el tenant (`403 MODULE_DISABLED`) y prohíbe emitir scopes administrativos o comodín (`tenant:admin`, `platform:admin`, `*`):

| API | Módulo Comercial (`features`) | Funcionalidad | Scopes granulares | Retrocompatibilidad |
| :--- | :--- | :--- | :--- | :--- |
| **`content-api`** | `blog` | **Blog** (Artículos, Revisiones, Taxonomías) | `content:blog:read`, `content:blog:write`, `content:blog:publish` | `content:read`, `content:write`, `content:publish` (subordinados a `blog: true`) |
| **`content-api`** | `site_sections` | **Mi Sitio Web** (`site_sections`) | `content:sections:read`, `content:sections:write`, `content:sections:publish` | `content:read`, `content:write`, `content:publish` (subordinados a `site_sections: true`) |
| **`content-api`** | `gallery` (opt-in) | **Galería** (`galleries` + `gallery_items`) | `content:gallery:read`, `content:gallery:write`, `content:gallery:publish` | `content:read`, `content:write`, `content:publish` (subordinados a `gallery: true`) |
| **`content-api`** | `blog`, `site_sections` o `gallery` | **Deploy Hooks** (Webhooks SSG) | `content:webhooks:read`, `content:webhooks:write` | `content:read` (lectura), `content:publish` (lectura y escritura); eventos `article.*`/`section.*`/`gallery.*` validados por módulo |
| **`media-api`** | `media` | Biblioteca de Medios | `media:read`, `media:write`, `media:delete` | `tenant:admin` / `platform:admin` (requerido en contexto `branding`) |
| **`crm-api`** | `crm` | Clientes | `crm:read`, `crm:write` | `tenant:admin` / `platform:admin` |
| **`catalog-api`** | `catalog` | Categorías, Ítems, Variantes y Deploy Hooks | `catalog:read`, `catalog:write`, `catalog:webhooks:read`, `catalog:webhooks:write` | `tenant:admin` / `platform:admin` |
| **`events-api`** | `events` | Calendarios, Eventos y Disponibilidad | `events:read`, `events:write` | `tenant:admin` / `platform:admin` |
| **`bookings-api`** | `bookings` | Reservas | `bookings:read`, `bookings:write` | `tenant:admin` / `platform:admin` |
| **`telemetry-api`** | `telemetry` | Tracking, Auditoría y Métricas | `telemetry:read`, `telemetry:write` | `tenant:admin` / `platform:admin` |
| **`billing-api`** | `billing` | Facturas, Planes, Suscripciones y Pasarelas | `billing:read`, `billing:write`, `billing:refund`, `billing:gateways:write` | `tenant:admin` / `platform:admin` |
| **`notifications-api`** | `notifications` | Proveedores de Correo, Plantillas y Envíos | `notifications:read`, `notifications:send`, `notifications:config:write` | `tenant:admin` / `platform:admin` |
| **`offers-api`** | `offers` | Promociones, Cupones, Happy Hour, Canjes y Deploy Hooks | `offers:read`, `offers:write`, `offers:redeem`, `offers:webhooks:read`, `offers:webhooks:write` | `tenant:admin` / `platform:admin` |
| **`identity-api`** | — | Usuarios y API Keys del Tenant | `identity:read`, `identity:write` | Nunca permite escalar a `tenant:admin`, `platform:admin` ni `*` |

---

## 🐳 Levantar el Entorno Local

El archivo [`docker-compose.yml`](docker-compose.yml) usa perfiles para levantar solo lo que necesites:

```bash
# 1. Solo PostgreSQL (crea las DBs, corre migraciones y siembra tenant/key/usuarios demo)
docker compose up -d

# 2. Versión Lite (Monolito Modular < 1 GB RAM: Postgres + ikeda-monolith + portal-bff)
# Ver guía completa de features y builds personalizados para clientes en docs/monolith-lite-and-custom-builds.md
docker compose -f docker-compose.lite.yml up -d --build
# Opcionalmente con módulos custom o Full (en PowerShell usar $env:IKEDA_FEATURES="full"):
IKEDA_FEATURES="full" docker compose -f docker-compose.lite.yml up -d --build

# 3. PostgreSQL + los 11 microservicios Rust compilados en contenedor
docker compose --profile apis up -d

# 4. Stack completo (PostgreSQL + los 11 microservicios Rust)
docker compose --profile full up -d

# 5. Stack completo + observabilidad local opcional (Loki :3100 + Promtail + Grafana :3000)
docker compose --profile full --profile observability up -d
```

También puedes ejecutar cada microservicio directamente con Cargo (copiando su `.env.example` a `.env` si deseas sobreescribir variables):

```bash
cargo run -p events-api
cargo run -p crm-api
cargo run -p identity-api
cargo run -p catalog-api
cargo run -p bookings-api
cargo run -p telemetry-api
```

### Portal SaaS (`portal/`)

Consulta [`portal/README.md`](portal/README.md) para instrucciones completas sobre el **Design System Kropy**, branding dinámico y feature toggles (`SettingsView` / `GET/PATCH /api/settings`), telemetría y despliegue en K3s + ArgoCD + Cloudflare Pages. En resumen:

```bash
# Terminal 1 — Portal BFF (puerto 4000)
cd portal/bff && npm install && npm run dev

# Terminal 2 — Portal Web React/Vite (puerto 5173)
cd portal/web && npm install && npm run dev
```

### Documentación Técnica

- [`docs/hosting-k3s-argocd.md`](docs/hosting-k3s-argocd.md): Guía completa de hosting en **K3s con ArgoCD** (GitOps multi-stage empezando por `qa`, `ikeda-monolith` hoy vs. microservicios mañana, PostgreSQL RLS, Upstash QStash y catálogo completo de variables de entorno).
- [`docs/monolith-lite-and-custom-builds.md`](docs/monolith-lite-and-custom-builds.md): Builds personalizados Lite/Full/Custom del monolito modular.
- [`docs/platform-documentation.html`](docs/platform-documentation.html): Documentación técnica interactiva de la plataforma (abrir en navegador).

---

## 🛠️ Comandos de Calidad y Validación

Desde la raíz del workspace:

```bash
# 1. Formato estricto
cargo fmt --all -- --check

# 2. Linter Clippy sin advertencias (producción y con dev-auth)
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --workspace --all-targets --features ikeda-core/dev-auth -- -D warnings

# 3. Suite de tests del workspace
cargo test --workspace
cargo test -p ikeda-core --features dev-auth
```

Para validar el portal TypeScript:

```bash
cd portal/bff && npx tsc --noEmit
cd portal/web && npx tsc --noEmit && npm run build
```

---

## 🔄 CI/CD Modular (GitHub Actions)

Los workflows en `.github/workflows/` operan de forma independiente con filtros `paths:`:

1. **[`ci.yml`](.github/workflows/ci.yml):** Quality Gate en `pull_request` hacia `main` y `workflow_dispatch` (`cargo fmt`, `cargo clippy -D warnings`, `cargo test --workspace --lib`, BFF y Web).
2. **[`ikeda-monolith-dockerhub.yml`](.github/workflows/ikeda-monolith-dockerhub.yml) y [`portal-bff-dockerhub.yml`](.github/workflows/portal-bff-dockerhub.yml):** Construyen imágenes multi-arquitectura (`cargo-chef` / Node 22 Alpine) y las publican en Docker Hub para despliegue continuo en K3s + ArgoCD vía `ikedadev-infra` ([`docs/hosting-k3s-argocd.md`](docs/hosting-k3s-argocd.md)). El frontend `portal/web` se despliega en Cloudflare Pages.
3. **[`platform-billing-cron.yml`](.github/workflows/platform-billing-cron.yml):** Evalúa suscripciones SaaS vencidas (`process-due`) y dispara recordatorios de próximo vencimiento (`notify-expiring`).
4. **[`sdk-ts.yml`](.github/workflows/sdk-ts.yml) y [`demo-site-ci.yml`](.github/workflows/demo-site-ci.yml):** Validación y publicación del SDK oficial `@ikedadev/sdk` y verificación del sitio de ejemplo Astro SSG.

---

## 🌐 Generación de Tipos TypeScript desde OpenAPI

```bash
npx openapi-typescript http://localhost:8080/openapi.json -o src/api/events.d.ts
npx openapi-typescript http://localhost:8081/openapi.json -o src/api/crm.d.ts
npx openapi-typescript http://localhost:8082/openapi.json -o src/api/identity.d.ts
npx openapi-typescript http://localhost:8083/openapi.json -o src/api/catalog.d.ts
npx openapi-typescript http://localhost:8084/openapi.json -o src/api/bookings.d.ts
npx openapi-typescript http://localhost:8085/openapi.json -o src/api/telemetry.d.ts
```
