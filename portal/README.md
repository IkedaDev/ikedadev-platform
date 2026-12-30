# IkedaDev SaaS Portal (`portal/bff` + `portal/web`)

Portal administrativo multi-tenant promovido como aplicación de primera clase dentro de `ikedadev-platform`. Integra de punta a punta los **12 microservicios en Rust** (`events-api`, `crm-api`, `identity-api`, `catalog-api`, `bookings-api`, `telemetry-api`, `content-api`, `media-api`, `billing-api`, `notifications-api`, `offers-api` e `inventory-api`) — o su versión **Monolito Modular Lite (`ikeda-monolith`)** — con **Auth Nativo** (Argon2id + RS256 JWKS + Refresh Tokens con rotación en `identity-api`), **Design System Kropy** con personalización dinámica por tenant (`tenants.config`), editor visual **TipTap** para Blog/CMS, Biblioteca de Medios transversal (`media-api`), facturación multi-moneda (`billing-api`), inventario multi-bodega (`inventory-api`), trazabilidad `X-Request-Id` y telemetría/auditoría en tiempo real.

---

## Arquitectura del Portal SaaS

```text
Browser (portal/web — React 19 + TypeScript + Vite :5173)
        │  Cookie HttpOnly `ikeda_bff_session` (nunca expone JWTs ni API keys al navegador)
        │  ThemeProvider (Kropy Design System + variables CSS dinámicas por tenant)
        │  Tracker batch de eventos TRACKING (`page.viewed` -> POST /api/telemetry/track)
        ▼
Portal BFF (portal/bff — Hono + Zod + Node 22 :4000)
        │  1) Auth Nativo contra `identity-api` (`POST /v1/auth/login`, `/refresh`, `/logout`)
        │  2) Auto-refresh de access_token + propagación de `Authorization: Bearer <JWT>` y `X-Request-Id`
        │  3) Configuración y branding por tenant (`GET/PATCH /api/settings`, `GET /api/branding/:slug`)
        │  4) Emisión asíncrona (fire-and-forget) de eventos `AUDIT` hacia `telemetry-api`
        ├──► events-api    (:8080)  Valida RS256 JWKS + claim `tenant_id` (RLS)
        ├──► crm-api       (:8081)  Valida RS256 JWKS + claim `tenant_id` (RLS)
        ├──► identity-api  (:8082)  Auth Nativo (Argon2id + RS256 JWKS) + usuarios + `tenants.config`
        ├──► catalog-api   (:8083)  Valida RS256 JWKS + claim `tenant_id` (RLS)
        ├──► bookings-api  (:8084)  Reservas multi-servicio (snapshots + estados + idempotencia)
        ├──► telemetry-api (:8085)  Eventos append-only (`TRACKING` / `AUDIT`), timeline y métricas (RLS)
        ├──► content-api   (:8086)  Headless CMS (Blog TipTap + Secciones Dinámicas `site_sections` + Galería `gallery`, SSR+SSG, Deploy Hooks, RLS)
        ├──► media-api         (:8087)  Biblioteca de Medios transversal (Cloudflare R2/BYOS, cuotas, RLS)
        ├──► billing-api       (:8088)  Cobros multi-moneda, planes, suscripciones, plataforma SaaS y webhooks firmados de suspensión (RLS)
        ├──► notifications-api (:8089)  Notificaciones por correo (Resend/Postmark/SMTP), plantillas, idempotencia y secretos AES-256-GCM (RLS)
        ├──► offers-api        (:8090)  Promociones, cupones, horarios Happy Hour, evaluación de descuentos, canjes y Deploy Hooks (RLS)
        └──► inventory-api     (:8091)  Stock multi-bodega exacto (BIGINT), Kardex inmutable, reservas TTL y disponibilidad batch (RLS)
```

---

## Design System Kropy y Branding Dinámico por Tenant

El portal adopta el **Kropy Design System** como estética base por defecto:

- **Tipografía:** `Plus Jakarta Sans` (pesos 300 a 800, cargada en `portal/web/index.html`).
- **Paleta Light por defecto:** `--color-primary: #059669` (Emerald 600), `--color-primary-hover: #047857`, `--color-primary-soft: #ecfdf5`, `--color-accent: #0f172a`, `--color-bg: #ffffff`, `--color-surface: #ffffff`, `--color-border: #e2e8f0`.
- **Paleta Dark por defecto (`.dark` en `<html>`):** `--color-primary: #10b981` (Emerald 500), `--color-primary-hover: #059669`, `--color-primary-soft: rgba(16, 185, 129, 0.12)`, `--color-accent: #262626`, `--color-bg: #0a0a0a`, `--color-surface: #171717`, `--color-border: #262626`.
- **Geometría y superficies:** `--radius-card: 24px`, `--radius-panel: 16px`, `--radius-input: 12px`, `--radius-pill: 9999px` y cabecera glassmorphic (`--surface-glass`).

### Personalización en Vivo (`SettingsView` / `/api/settings`)

Cada tenant almacena su configuración en la columna JSONB `tenants.config` de `identity_db` (gestionada por `identity-api`):

- **Branding:** `displayName`, `logoUrl`, `primaryColor` (`#RRGGBB`), `accentColor`, `themeMode` (`light` | `dark` | `system`).
- **Regionalización:** `currency` (`CLP`, `USD`, `EUR`, `MXN`, `ARS`, `COP`, `PEN`), `timezone` y `language` (`es`, `en`).
- **Feature Toggles de Módulos Comerciales (`features`):** `crm`, `catalog`, `inventory` (opt-in, default `false`), `events`, `bookings`, `billing`, `notifications`, `offers`, `customer_auth` (opt-in, default `false`), `telemetry`, `blog`, `site_sections`, `gallery` (opt-in, default `false`), `media` (editables únicamente por `platform:admin`, con fallback retrocompatible desde el flag legacy `content` solo para `blog`/`site_sections`). Bajo el patrón **1 API técnica : N módulos comerciales**, **Blog** (`features.blog`), **Mi Sitio Web** (`features.site_sections`) y **Galería** (`features.gallery`) operan como módulos independientes sobre `content-api` (con acceso compartido al panel de **Deploy Hooks** filtrado por eventos activos). Desactivar un módulo oculta su navegación en `portal/web`, bloquea el acceso en el BFF (`requireFeature` → `403 MODULE_DISABLED`) y en Rust (`ctx.require_feature` → `403 MODULE_DISABLED`) sin borrar datos en DB. Al guardar cambios de `features` desde `PATCH /api/settings`, el BFF refresca inmediatamente el JWT de la sesión activa.

### Endpoints de Configuración y Branding en `portal/bff`

| Método y Ruta | Autenticación | Descripción |
| :--- | :---: | :--- |
| `GET /api/settings` | Sesión autenticada | Devuelve la configuración efectiva del tenant autenticado (fusionada con defaults de Kropy), metadatos del tenant y `canEditSettings`. |
| `PATCH /api/settings` | `tenant:admin` / `platform:admin` | Actualiza `tenants.config` del tenant de la sesión en `identity-api` y registra un evento `AUDIT`. |
| `GET /api/branding/:slug` | Pública (pre-login) | Devuelve el branding público seguro (`displayName`, `logoUrl`, `primaryColor`, `accentColor`, `themeMode`) para personalizar `LoginView` cuando se accede con `?tenant=<slug>` o subdominio. |

### Cobros, Suscripciones y Webhook de Suspensión (`billing-api` + `SubscriptionNotificationHook`)

- **Rutas del negocio (`/api/billing/*`, protegidas por `requireFeature('billing')`):**
  - `GET/POST /api/billing/plans`, `PATCH/DELETE /api/billing/plans/:id`: planes recurrentes multi-moneda (`CLP`, `USD`, `ARS`, etc.).
  - `GET/POST /api/billing/subscriptions`, `GET /api/billing/subscriptions/expiring-soon`, `POST /api/billing/subscriptions/:id/pause|resume|cancel`, `POST /api/billing/subscriptions/process-due`: suscripciones de clientes y evaluación de vencimientos.
  - `GET/POST /api/billing/invoices`, `POST /api/billing/invoices/:id/void`, `POST /api/billing/invoices/:id/checkout` (`Idempotency-Key`, Mercado Pago o registro manual), `POST /api/billing/payments/:id/refund` (`billing:refund`).
- **Rutas exclusivas de plataforma (`platform:admin` only — `403 Forbidden` para `tenant:admin` y `staff`):**
  - `GET/POST /api/platform/tenants/:id/subscription` y `PATCH /api/platform/tenants/:id/subscription/:subId`: gestión de suscripción SaaS del negocio (`TRIALING`, `ACTIVE`, `PAST_DUE`, `SUSPENDED`, `CANCELED`) y ventana de gracia.
  - `GET/POST /api/platform/tenants/:id/billing-webhooks`, `PATCH/DELETE .../billing-webhooks/:webhookId`, `POST .../billing-webhooks/:webhookId/test`: webhooks firmados con HMAC-SHA256 (`X-Ikeda-Signature`, `X-Ikeda-Timestamp`, `X-Ikeda-Event`) completamente separados de los Deploy Hooks de contenido/catálogo para pausar o reactivar la web del tenant de forma no destructiva (`site_action: "suspend" | "warn" | "activate"`).
- **Integración de notificaciones vía `notifications-api` (`portal/bff/src/notifications/subscriptionNotifications.ts`):**
  - El puerto `SubscriptionNotificationHook` recibe de forma asíncrona y **no bloqueante** eventos de `expiring_soon`, `PAST_DUE`, `SUSPENDED`, `EXPIRED`, `CANCELED` y `reactivated`, enviándolos a través de `notifications-api` (`NOTIFICATIONS_API_URL`) con idempotencia sin acoplar `billing-api`.

### Orquestador de Aprovisionamiento de Sitios Web (Cloudflare Workers Builds)

Exclusivo de `platform:admin` (`/api/platform/site-catalog` y `/api/platform/tenants/:id/deployment*`), integrado en la pestaña **Sitio Web / Despliegue** de `PlatformTenantDetailView`:

- **Variables de entorno server-side en `portal/bff` (opcionales; si faltan, responde `503 PROVISIONING_NOT_CONFIGURED` sin afectar arranque ni tests):**
  - `KROPY_CATALOG_SOURCE`: directorio local o URL HTTPS allowlisted (`raw.githubusercontent.com` / `api.github.com`) apuntando a `blueprints/` (`catalog.manifest.json` y `<template_id>.blueprint.json`).
  - `KROPY_TENANTS_GITHUB_TOKEN` (opcional): token GitHub para leer repositorios privados e inyectar `GITHUB_TOKEN` en builds de Cloudflare.
  - `CLOUDFLARE_API_TOKEN`: **debe ser un User-owned API Token** (no Account-owned; requerimiento de la API `/builds/*` de Cloudflare) con permisos `Workers Builds Configuration: Edit`, `Workers Scripts: Edit`, `Workers Routes: Edit` y `DNS: Edit`.
  - `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_REPO_CONNECTION_UUID`, `CLOUDFLARE_BUILD_TOKEN_UUID`, `CLOUDFLARE_DEFAULT_DOMAIN_BASE` (default `ikedadev.com`), `CLOUDFLARE_GIT_BRANCH` (default `main`) e `IKEDA_PUBLIC_API_URL`.
- **Seguridad P0:** API Key M2M estrictamente de solo lectura para el tenant objetivo (jamás guardada en DB ni devuelta al frontend), Runtime Secrets inyectados solo en `hybrid-worker`, Watch Paths sin `pnpm-lock.yaml`, Custom Domains sin `override_existing_origin: true`, y `POST /v1/auth/switch-tenant` efímero para operar en `content-api` sin mutar `BffSession`.

---

## Autenticación Nativa (`identity-api`) y `PLATFORM_ADMIN_API_KEY`

La autenticación es 100% nativa en `services/identity-api` (sin Keycloak):

- **Emisor lógico:** `JWT_ISSUER=ikeda-identity` (`GET /.well-known/jwks.json`).
- **Hashing y tokens:** Argon2id en `spawn_blocking`, JWT RS256 (15 min) con rotación de `kid` y claim `features` con los módulos activos del tenant, y refresh tokens opacos (SHA-256 en `refresh_tokens` con RLS y detección de robo por `family_id`).
- **Sesión BFF:** `portal/bff` guarda la sesión en `SessionStore` (memoria acotada `MAX_SESSIONS=10_000`, lista para Redis) con cookie `ikeda_bff_session` (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS).
- **Modo "Ver como..." (Vista previa en Solo Lectura):**
  - Disponible en **Equipo y Accesos** (`IdentityView`) para `platform:admin` (sobre `tenant:admin` o `tenant:member` del negocio activo) y `tenant:admin` (solo sobre `tenant:member` de su negocio).
  - Endpoints BFF: `POST /auth/view-as` (valida usuario activo del tenant real vía `GET /v1/users` con RLS, prohíbe auto-preview, `platform:admin`, `staff`, y `viewAs` encadenado `409`) y `DELETE /auth/view-as` (restaura el contexto real).
  - Durante la vista previa, el BFF expone los roles efectivos del usuario objetivo para simular fielmente menús, vistas y permisos, bloquea cualquier mutación (`POST`/`PUT`/`PATCH`/`DELETE`) en `/api/*` con `403 READ_ONLY_VIEW_AS` (excepto la allowlist de búsqueda `/api/clients/search`, `/api/items/search` y `/api/notifications/deliveries/search`), limpia el estado en `switch-tenant` / `logout` y registra eventos `AUDIT` (`auth.view_as.started` / `auth.view_as.stopped`) en `telemetry-api` con el `actor_id` del administrador real.
- **Usuarios demo pre-cargados** (asociados a `demo-tenant`, UUID `11111111-1111-4111-8111-111111111111`):
  - **Admin (`tenant:admin`, `platform:admin`):** `admin@demo.ikedadev.com` / `Admin123!`
  - **Staff (`tenant:member`):** `staff@demo.ikedadev.com` / `Staff123!`

### Nota sobre `PLATFORM_ADMIN_API_KEY` (Opcional)

El BFF **no utiliza ninguna `TENANT_API_KEY` estática** para tráfico de negocio: todas las llamadas a los 11 microservicios reenvían estrictamente el JWT RS256 del usuario autenticado (`Authorization: Bearer <access_token>`).

La variable de entorno opcional **`PLATFORM_ADMIN_API_KEY`** se utiliza únicamente para flujos internos autorizados de plataforma (por ejemplo, cron de recordatorios `/internal/cron/notify-expiring` y resolución controlada de branding/webhooks) y jamás se expone en tráfico de usuario estándar. El BFF impone siempre el `tenantId` extraído de la sesión autenticada, por lo que ningún tenant puede leer o modificar la configuración de otro.

---

## Librería de Componentes UI (`portal/web/src/ui/`)

Todas las vistas del portal (`DashboardView`, `ClientsView`, `CatalogView`, `InventoryView`, `BookingsView`, `ContentView`, `SiteSectionsView`, `MediaView`, `BillingView`, `MyPlanView`, `PlatformTenantsView`, `PlatformBillingView`, `TelemetryView`, `IdentityView`, `SettingsView` y `LoginView`) están construidas sobre un sistema de componentes reutilizables en `portal/web/src/ui/` y `portal/web/src/components/` con estilos puros en `src/styles/tokens.css` y `src/styles/ui.css`:

- **`DataTable<T>`:** tabla genérica con búsqueda integrada, ordenamiento, paginación unificada, filas `<Skeleton />` durante carga, `<EmptyState />` cuando no hay resultados y transformación automática a tarjetas apiladas en pantallas `<768px`.
- **`DrawerProvider` (`useDrawer()`):** panel lateral deslizante (`sm` | `md` | `lg`) con backdrop difuminado, cabecera/pie fijos, cierre con `Escape`/clic exterior y advertencia de cambios sin guardar.
- **`ModalProvider` (`useModal()`):** pila de modales con `z-index` incremental y helper asíncrono `confirm({ title, message, variant })` para confirmaciones destructivas.
- **`ToastProvider` (`useToast()`):** notificaciones apiladas arriba a la derecha con autocierre configurable e integración global con `bffClient.ts` para errores de red, `403`, `409 Conflict` y `422`.
- **`Skeleton`, `StatCard`, `StatusBadge`, `Button`, `Input` / `Select` / `Textarea`, `EmptyState`:** primitivas visuales consistentes con el Design System Kropy.
- **`ThemeProvider` + `AppLayout` / `Topbar` / `Sidebar`:** inyección reactiva de variables CSS por tenant, conmutador de tema claro/oscuro y menú lateral responsivo filtrado según `features.*`.

---

## Observabilidad, Auditoría y Telemetría

- **Correlación `X-Request-Id` de extremo a extremo:** El BFF reutiliza el `X-Request-Id` entrante o genera un UUID nuevo, lo reenvía en todas las llamadas hacia los 11 microservicios Rust y lo devuelve en la respuesta HTTP para correlacionar trazas en logs y eventos.
- **Auditoría asíncrona (`AUDIT` fire-and-forget):** Al crear o actualizar clientes (`client.created`, `client.updated`), ítems del catálogo (`catalog.created`, `catalog.updated`), reservas (`booking.created`, `booking.updated`, `booking.cancelled`) o ajustes del negocio, el BFF registra eventos `AUDIT` en `telemetry-api` (`TELEMETRY_API_URL`) de forma asíncrona sin bloquear la operación principal.
- **Endpoints BFF `/api/telemetry/*`:**
  - `POST /api/telemetry/track`: recibe lotes de eventos `TRACKING` desde el frontend y los envía a `POST /v1/events/batch`.
  - `GET /api/telemetry/events`: consulta eventos paginados mediante `POST /v1/events/search` (filtros `kind`, `event_name`, `source`).
  - `GET /api/telemetry/metrics`: obtiene el resumen de métricas mediante `POST /v1/metrics/summary` (`from`, `to`, `kind`, `source`; últimos 7 días por defecto).
- **Tracker batch en el Frontend (`portal/web/src/api/tracker.ts`):** Encola eventos `TRACKING` (como `page.viewed` al navegar entre vistas) y los envía en lote a `POST /api/telemetry/track`, ignorando errores de red de forma silenciosa.
- **Vista "Actividad / Telemetría" (`TelemetryView`):** Muestra KPIs en `<StatCard />`, desglose por `event_name` y línea de tiempo en `<DataTable />` con filtro `ALL` / `TRACKING` / `AUDIT`.

---

## Desarrollo Local

### 1. Levantar la plataforma (Modo Lite o Microservicios)

Desde la raíz del monorepo (`ikedadev-platform/`):

```bash
# Opción A — Modo Lite (Monolito Modular < 1 GB RAM: Postgres 17 + ikeda-monolith + portal-bff)
docker compose -f docker-compose.lite.yml up -d --build

# Opción B — Stack Microservicios completo: PostgreSQL 17 + 11 microservicios Rust
docker compose --profile full up -d --build

# Opcional: sumar observabilidad local (Loki :3100 + Promtail + Grafana :3000)
docker compose --profile full --profile observability up -d --build
```

Verifica los endpoints:
- JWKS Nativo (Microservicios): `http://localhost:8082/.well-known/jwks.json` (o `http://localhost:8080/identity/.well-known/jwks.json` en modo Lite)
- Microservicios Rust: `http://localhost:8080/health` .. `8090/health` (o `http://localhost:8080/ready` en modo Lite)

### 2. Configurar e instalar `portal/bff` y `portal/web`

```bash
# BFF
cd portal/bff
cp .env.example .env
npm install

# Web
cd ../web
cp .env.example .env
npm install
```

### 3. Poblar datos completos de la plataforma (`npm run seed`)

El script `portal/bff/src/seed.ts` es **100% idempotente** y siembra los microservicios (`identity-api`, `crm-api`, `catalog-api`, `events-api`, `bookings-api`, `telemetry-api`) con **2 tenants reales** para validar branding dinámico y aislamiento multi-tenant (PostgreSQL RLS):

```bash
cd portal/bff
npm run seed
```

#### Tenants y credenciales demo generadas por el seed

| Tenant (`slug`) | Negocio y Branding | Cuenta / Contraseña | Rol | Qué incluye |
| :--- | :--- | :--- | :--- | :--- |
| **`demo-tenant`** | **Clínica Kropy Estética** (`#059669` Emerald) | `admin@demo.ikedadev.com` / `Admin123!` | `platform:admin`, `tenant:admin` | 2 calendarios, 3 categorías, 7 ítems (`SERVICE`, `PRODUCT`, `BUNDLE`), 8 clientes, 8 reservas (todos los estados), 18 eventos `TRACKING`/`AUDIT`, 1 API Key y equipo completo |
| **`demo-tenant`** | **Clínica Kropy Estética** | `staff@demo.ikedadev.com` / `Staff123!` | `tenant:member` | Acceso operativo estándar sobre `demo-tenant` |
| **`demo-tenant`** | **Clínica Kropy Estética** | `dra.sofia@demo.ikedadev.com` / `Sofia123!` | `tenant:member` | Profesional provisto vía `identity-api` (Auth Nativo) |
| **`demo-tenant`** | **Clínica Kropy Estética** | `recepcion@demo.ikedadev.com` / `Recepcion123!` | `tenant:member` | Recepción provista vía `identity-api` (Auth Nativo) |
| **`barberia-norte`** | **Barbería Norte Studio** (`#2563EB` Corporate Blue) | `admin@barberianorte.cl` / `Norte123!` | `tenant:admin` | 1 calendario, 2 categorías, 3 ítems, 3 clientes, 2 reservas y 6 eventos (100% aislados por RLS respecto a `demo-tenant`) |

#### Tips para probar branding pre-login y aislamiento multi-tenant (`?tenant=<slug>`)

- **Clínica Kropy Estética:** abre `http://localhost:5173/?tenant=demo-tenant` — `LoginView` cargará el branding esmeralda (`#059669`) vía `GET /api/branding/demo-tenant` antes de iniciar sesión.
- **Barbería Norte Studio:** abre `http://localhost:5173/?tenant=barberia-norte` — `LoginView` cambiará dinámicamente al branding azul corporativo (`#2563EB`) vía `GET /api/branding/barberia-norte`. Al iniciar sesión con `admin@barberianorte.cl` / `Norte123!`, verás únicamente los clientes, catálogo, reservas y telemetría de Barbería Norte (cero fuga de datos desde `demo-tenant`).

### 4. Ejecutar BFF y Web en paralelo

```bash
# Terminal A — Portal BFF (:4000)
cd portal/bff
npm run dev

# Terminal B — Portal Web (:5173)
cd portal/web
npm run dev
```

Abre **http://localhost:5173** e inicia sesión con `admin@demo.ikedadev.com` / `Admin123!`.

### Validación de tipos y build

```bash
cd portal/bff && npx tsc --noEmit
cd portal/web && npx tsc --noEmit && npm run build
```

---

## Despliegue en Producción (K3s + ArgoCD + Docker Hub + Cloudflare Pages)

- **Portal BFF en K3s (`.github/workflows/portal-bff-dockerhub.yml`):**
  - Se dispara automáticamente al modificar `portal/bff/**` en `develop` (`qa`) o `main` (`prod`).
  - Construye la imagen Node 22 Alpine desde `context: portal/bff` (`portal/bff/Dockerfile`) y la publica en Docker Hub para sincronización con ArgoCD.
  - Se comunica por red interna del clúster con `ikeda-monolith-svc` (o microservicios independientes) y expone `POST /webhooks/gateways/:provider` para recibir webhooks firmados de Mercado Pago sin exponer `ikeda-monolith` a internet.
- **Portal Web en Cloudflare Pages (`portal/web`):**
  - **Root directory:** `portal/web`
  - **Build command:** `npm run build`
  - **Build output directory:** `dist`
  - **Environment variable:** `VITE_BFF_URL` apuntando al dominio público del BFF (ej. `https://platform-bff.ikedadev.com`).

Consulta [`docs/hosting-k3s-argocd.md`](../docs/hosting-k3s-argocd.md) para la guía operativa completa de infraestructura K3s + ArgoCD, variables de entorno y el workflow de cron de facturación SaaS (`.github/workflows/platform-billing-cron.yml`).
