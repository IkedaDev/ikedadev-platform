# IkedaDev Platform (`ikedadev-platform`)

Plataforma SaaS multi-tenant white-label con **12 microservicios Rust 100% agnósticos**, un **Monolito Modular opcional (`ikeda-monolith`)** ensamblado vía Cargo Features (`lite` | `full`), un **BFF TypeScript/Hono** con Auth Nativo y sesiones `HttpOnly`, y una **SPA React/Vite** (identidad Kropy).

> **Principio rector:** Cero llamadas HTTP y cero dependencias de Cargo entre microservicios Rust (`services/*-api`). Cada API conoce únicamente su dominio y valida API Keys vía `IDENTITY_DATABASE_URL` (`authenticate_api_key`) y JWTs RS256 vía `JwksJwtValidator`. Toda orquestación multi-servicio vive en `portal/bff`.

---

## Mapa de Arquitectura

| Componente | Ruta | Puerto Local | Prefijo Monolito | Base de Datos | Responsabilidad |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Events API** | `services/events-api` | `8080` | `/events` | `events_db` | Calendarios, recurrencias RFC 5545 (`rrule`), disponibilidad, excepciones, QStash. |
| **CRM API** | `services/crm-api` | `8081` | `/crm` | `crm_db` | Clientes multi-tenant CRUD y búsqueda dinámica `Criteria`. |
| **Identity API** | `services/identity-api` | `8082` | `/identity` | `identity_db` | Tenants (`/v1/tenants`), API Keys M2M (`/v1/api-keys`), usuarios y **Auth Nativo** (Argon2id + RS256 JWKS + Refresh Tokens con rotación). |
| **Catalog API** | `services/catalog-api` | `8083` | `/catalog` | `catalog_db` | Categorías, servicios, productos, variantes y bundles. |
| **Bookings API** | `services/bookings-api` | `8084` | `/bookings` | `bookings_db` | Reservas con snapshots inmutables, máquina de estados e idempotencia. |
| **Telemetry API** | `services/telemetry-api` | `8085` | `/telemetry` | `telemetry_db` | Eventos append-only (`TRACKING`/`AUDIT`), timeline por cliente y métricas. |
| **Content API** | `services/content-api` | `8086` | `/content` | `content_db` | Headless CMS: artículos TipTap + HTML sanitizado (`ammonia`), revisiones, taxonomías, preview HS256, Deploy Hooks SSG (anti-SSRF). |
| **Media API** | `services/media-api` | `8087` | `/media` | `media_db` | Biblioteca transversal: presign/confirm (Cloudflare R2 SigV4 o local dev HMAC), whitelist MIME sin SVG, cuotas por tenant. |
| **Billing API** | `services/billing-api` | `8088` | `/billing` | `billing_db` | Cobros multi-moneda (`ikeda_core::money`), facturas inmutables, suscripciones de clientes y SaaS, pasarelas (Mercado Pago Checkout Pro + Preapproval) cifradas AES-256-GCM (`BILLING_ENCRYPTION_KEY`) y webhooks firmados. |
| **Notifications API** | `services/notifications-api` | `8089` | `/notifications` | `notifications_db` | Notificaciones agnósticas (Email: Resend/Postmark/SMTP), plantillas, idempotencia y secretos cifrados AES-256-GCM (`NOTIFICATIONS_ENCRYPTION_KEY`). |
| **Offers API** | `services/offers-api` | `8090` | `/offers` | `offers_db` | Promociones, cupones, horarios Happy Hour, evaluación de descuentos, canjes con idempotencia y Deploy Hooks SSG. |
| **Inventory API** | `services/inventory-api` | `8091` | `/inventory` | `inventory_db` | Stock multi-bodega exacto (`BIGINT`), bloqueo pesimista `FOR UPDATE`, Kardex inmutable *append-only*, reservas temporales con TTL y consulta batch en vivo. |
| **Modular Monolith** | `services/ikeda-monolith` | `8080` | `/` | Todas las activas | Cáscara delgada que monta módulos vía Cargo features (`lite` / `full`) con validadores compartidos, `--migrate-only` y `MONOLITH_DB_MAX_CONNECTIONS=4`. |
| **Core Crate** | `crates/ikeda-core` | — | — | — | `ApiResponse`, `AppError`, `Criteria`, `money`, `AesGcmSecretCipher`, `db` (`create_pool`/`begin_tenant_tx`), `etag`, `observability`, `TenantContext`, `SqlxApiKeyValidator`, `CachedApiKeyValidator`, `JwksJwtValidator`, `SharedAuth`, `RouterOptions`, `shutdown_signal`. |
| **Portal BFF** | `portal/bff` | `4000` | — | — (`SessionStore`) | Hono BFF: Auth Nativo (`/auth/*`), cookie `ikeda_bff_session`, orquestación, proxy autenticado. |
| **Portal Web** | `portal/web` | `5173` | — | — | SPA React 19 + Vite + TipTap + Design System Kropy (`src/styles/tokens.css`, `ui.css`, `src/ui/`). |
| **TypeScript SDK** | `packages/sdk` | — | — | — | SDK oficial `@ikedadev/sdk` (0 deps de runtime, Node 20+ / Astro SSR-SSG / Workers / Hono), aislado del Cargo Workspace. |

---

## Modo Dual de Despliegue (Un Solo Repositorio)

- **Microservicios independientes (`docker-compose.yml`, K3s):** Cada servicio corre su propio binario (`services/<mod>-api/Dockerfile`) en su puerto dedicado. Los servicios de dominio validan JWTs contra `JWKS_URI=http://identity-api:8082/.well-known/jwks.json` con `JWT_ISSUER=ikeda-identity`.
- **Monolito Modular (`docker-compose.lite.yml`, hardware mínimo < 1 GB RAM):** Un único binario `services/ikeda-monolith` compilado con `--build-arg FEATURES="lite"` (`identity,crm,events,catalog,bookings,content,media,billing,notifications,offers,inventory`, 11 módulos) o `"full"` (`lite,telemetry`, 12 módulos). Expone `/health`, `/ready` y los prefijos `/<modulo>`. Comparte **una sola instancia** de `CachedApiKeyValidator` y **una sola instancia** de `JwksJwtValidator` (en proceso). `portal/bff` apunta sus `*_API_URL` a `http://ikeda-monolith:8080/<modulo>`.

---

## Flujo de Autenticación Nativa y Multi-Tenancy (P0)

1. **Login Nativo (sin Keycloak):** `portal/web` envía `POST /auth/login` al BFF → `portal/bff` llama a `identity-api` `POST /v1/auth/login` (Argon2id en `spawn_blocking`, rate limiting por IP/email, anti-enumeración con `401` idéntico y `409 TENANT_SELECTION_REQUIRED` tras verificar contraseña si el correo existe en varios tenants).
2. **Emisión y Rotación:** `identity-api` (`NativeIdentityProvider` detrás de `IdentityProviderPort`) firma JWT RS256 (`iss=ikeda-identity`, `sub`, `tenant_id`, `scope`, `roles`, `features`, `kid`) con soporte de rotación de llave RSA (`JWT_PREVIOUS_PUBLIC_KEY_PEM`) y publica `GET /.well-known/jwks.json`. El claim `features: Vec<String>` refleja los módulos comerciales activos del tenant desde `tenants.config.features` en `login`, `refresh` y `switch-tenant`. Los refresh tokens opacos (SHA-256 en `refresh_tokens` con RLS) rotan en cada uso con detección de robo por `family_id`.
3. **Sesión BFF y Propagación:** El BFF guarda la sesión detrás de la interfaz `SessionStore` (memoria acotada `MAX_SESSIONS = 10_000`, lista para Redis) y entrega la cookie `ikeda_bff_session` (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS). `requireAuth` auto-refresca el token (< 30s), extrae `roles`, `features` y `tenant_status` del JWT, y `ServiceHttpClient` reenvía **solo** `Authorization: Bearer <jwt>` (jamás `X-Api-Key` en flujos de usuario).
4. **Modo Solo-Facturación (`SUSPENDED`):** Si `tenant_status === 'SUSPENDED'`, `identity-api` permite login/refresh únicamente a `tenant:admin` (manteniendo `authenticate_api_key` estrictamente en `t.status = 'ACTIVE'` para conservar el sitio web apagado) y `portal/bff` restringe el acceso a `/auth/*`, `/api/my-plan/*` y `GET /api/settings`, devolviendo `403 TENANT_SUSPENDED_BILLING_ONLY` en cualquier otra ruta.
5. **Aislamiento PostgreSQL RLS y Módulos Comerciales (1 API : N Módulos):** `TenantContext` valida el JWT RS256 o API Key (SHA-256 vía `authenticate_api_key`, que retorna `tenant_id`, `scopes` y `tenant_features`) y puebla `enabled_features`. Cada transacción ejecuta `SELECT set_config('app.current_tenant', $1, true)` como `ikeda_app` (`NOBYPASSRLS`) sobre tablas con `ENABLE` + `FORCE ROW LEVEL SECURITY`. Todos los 10 servicios de dominio montan `require_feature_layer` / `require_any_feature_layer` de `ikeda-core` (una sola validación por request usando `req.extensions()`, respondiendo `403 MODULE_DISABLED`) y `portal/bff` aplica `requireFeature` por prefijo. El patrón **1 API técnica : N módulos comerciales** desacopla el servicio técnico de los módulos vendibles por separado (ej. `content-api` expone `features.blog`, `features.site_sections` y `features.gallery` [opt-in, default `false`] de forma independiente, con fallback legacy desde `features.content` solo para `blog` y `site_sections`). Además, `identity-api` expone `tenant_webhooks` (`DEBOUNCED` `>= 70s` o `MANUAL`, RLS sobre tenant objetivo) para disparar Deploy Hooks de reconstrucción del sitio cuando cambian `features` o `status`, sin llamadas HTTP entre microservicios Rust.
6. **Excepción única de API Key en BFF:** `PLATFORM_ADMIN_API_KEY` solo existe en `portal/bff/src/routes/settings.ts` cuando `authMethod === 'session'`. No existe `TENANT_API_KEY` en runtime del BFF.

---

## PROHIBICIONES ESTRICTAS (NO ROMPER ARQUITECTURA)

- **PROHIBIDO acoplar microservicios:** Ningún crate en `services/*-api` puede depender de otro crate en `services/*-api` en `Cargo.toml`, ni realizar llamadas HTTP a otro servicio Rust.
- **PROHIBIDO poner lógica en `ikeda-monolith`:** `services/ikeda-monolith` es una cáscara delgada de ensamblaje de routers. Cero lógica de negocio, cero repositorios y cero migraciones propias. Si se borra `ikeda-monolith`, los 12 servicios deben compilar y operar al 100%.
- **PROHIBIDO romper compatibilidad Lite:** Todo nuevo servicio en `services/<nombre>-api` DEBE exponer `src/lib.rs` (`Config`, `build`, `build_with_pool`, `build_router` con `RouterOptions`) + `src/main.rs` delgado, y registrarse como feature opcional en `services/ikeda-monolith`.
- **PROHIBIDO hardcodear rutas raíz** que rompan `Router::nest("/<modulo>", ...)` en el monolito.
- **PROHIBIDO `.unwrap()`, `.expect()`, `todo!()` o `panic!()`** en Rust fuera de `#[cfg(test)]`. Mantener `dev-auth` desactivado por defecto en producción y Dockerfiles.
- **PROHIBIDO crear tablas tenant-scoped sin RLS** (`tenant_id UUID NOT NULL` + `ENABLE` + `FORCE ROW LEVEL SECURITY` + política `USING`/`WITH CHECK` con `ikeda_app` `NOBYPASSRLS`).
- **SINCRONIZACIÓN OBLIGATORIA DEL SDK (`packages/sdk/`):** `packages/sdk/` es el SDK oficial TypeScript (`@ikedadev/sdk`), aislado del Cargo Workspace. Cada vez que cambie un DTO público o ruta de `content-api`, `catalog-api`, `identity-api`, `events-api`, `crm-api`, `bookings-api`, `media-api`, `offers-api`, `inventory-api` o `ikeda-core` (`ApiResponse`, `Criteria`, `AppError`), debe revisarse y actualizarse `packages/sdk/` en el mismo PR para evitar deriva de contratos.

---

## Matriz Resumida de Roles y Scopes

- **Fuente única:** `portal/bff/src/auth/permissions.ts` y `portal/web/src/auth/permissions.ts` (`usePermissions()`, `can()`, `canAccessSection()`).
- **`platform:admin` / `tenant:admin`:** acceso total al tenant, gestión de usuarios/API Keys (`IdentityView`), branding/features (`SettingsView`), `content:publish`, `media:delete` y contexto `branding` en medios.
- **`tenant:member` (`staff`):** opera según scopes granulares asignados; sin acceso a `IdentityView` ni `SettingsView` (`GET /api/settings` sigue accesible para `ThemeProvider`); en `ContentView` solo edita `DRAFT` sin `content:publish`; en `MediaView` sin acceso a `branding` ni borrado sin `media:delete`.

---

## Reglas Detalladas y Validación

- Reglas modulares en `.agent/rules/`: `rust-microservices.md`, `security-rls-rbac.md`, `portal-design-system.md`, `deploy-and-ci.md`.
- Arquitectura Cloudflare (3 cuentas, Workers/Pages, Watch Paths, WAF y flujo del orquestador): `ikedadev-infra/docs/cloudflare-architecture.md`.
- Validación completa obligatoria: ejecuta `/validate` (`.agent/workflows/validate.md`).


- **Sincronización obligatoria de contrato y SDK:** Cada vez que agregues, modifiques o elimines un endpoint, query param, scope RBAC, payload, DTO de respuesta o código de error en cualquier servicio Rust o en `crates/ikeda-core`, **DEBE quedar actualizado en el mismo cambio** el schema OpenAPI (`utoipa`), **`docs/ikeda-api-contract.md`** (fuente de verdad para BFFs externos) y **`packages/sdk/`** (`@ikedadev/sdk`) cuando afecte a módulos expuestos por el SDK.