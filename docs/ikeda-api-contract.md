# IkedaDev Platform — API Contract (AI Agent Reference)

> Contrato verificado directamente desde el código Rust (`crates/ikeda-core`, `services/*-api`, `services/ikeda-monolith`). Sin llamadas entre microservicios Rust; toda orquestación vive en el BFF/consumidor externo. Convención DTO: `campo` = obligatorio, `campo?` = opcional, `campo??` = doble opción (omitir = sin cambio, `null` = limpiar). Fechas en ISO-8601 UTC; montos monetarios en enteros (`i64`, unidad mínima).

---

## 1. Routing y Entornos

| Servicio | Puerto Local | Prefijo Monolito (`ikeda-monolith:8080`) | Feature Monolito | Límite Body |
| :--- | :---: | :--- | :--- | :---: |
| `events-api` | `8080` | `/events` | `lite` (`events`) | `256 KiB` |
| `crm-api` | `8081` | `/crm` | `lite` (`crm`) | `256 KiB` (`2 MiB` `/v1/clients/bulk`) |
| `identity-api` | `8082` | `/identity` | `lite` (`identity`) | `256 KiB` |
| `catalog-api` | `8083` | `/catalog` | `lite` (`catalog`) | `256 KiB` (`512 KiB` `/v1/items/batch`, `2 MiB` `/v1/items/bulk`) |
| `bookings-api` | `8084` | `/bookings` | `lite` (`bookings`) | `256 KiB` |
| `telemetry-api` | `8085` | `/telemetry` | `full` (`telemetry`) | `256 KiB` (`512 KiB` `/v1/events/batch`) |
| `content-api` | `8086` | `/content` | `lite` (`content`) | `1 MiB` |
| `media-api` | `8087` | `/media` | `lite` (`media`) | `256 KiB` (PUT local: `max_file + 64 KiB`) |
| `billing-api` | `8088` | `/billing` | `lite` (`billing`) | `512 KiB` |
| `notifications-api` | `8089` | `/notifications` | `lite` (`notifications`) | `256 KiB` |
| `offers-api` | `8090` | `/offers` | `lite` (`offers`) | `256 KiB` |
| `inventory-api` | `8091` | `/inventory` | `lite` (`inventory`) | `256 KiB` (`512 KiB` `/v1/stock/batch`) |

- **Monolito (`ikeda-monolith`):** `default = ["lite"]` (11 módulos incluyendo `billing`, `notifications`, `offers` e `inventory`, sin `telemetry`); `full = ["lite", "telemetry"]` (todos los 12 módulos). Expone `GET /health` (`ApiResponse<{status,service,version,modules}>`) y `GET /ready` (`200|503`, `{success, data: {status:"ready"|"degraded", service, modules, databases}}`).
- **Rutas públicas por servicio:** `GET /health` (`ApiResponse<{status,service,version}>`), `GET /ready` (en `inventory-api` y `ikeda-monolith`), `GET /openapi.json`, `GET /swagger-ui`. En monolito se prefijan (ej. `/crm/v1/clients`).
- **Enforcement global de módulos comerciales (`403 MODULE_DISABLED`):** Todos los endpoints protegidos `/v1/*` de los 11 servicios de dominio (`crm`, `catalog`, `events`, `bookings`, `media`, `billing`, `notifications`, `offers`, `inventory`, `telemetry`, y `content` dividido en `blog` / `site_sections` / `gallery`) verifican mediante `ikeda-core` (`require_feature_layer`) que el módulo comercial esté activo en `tenants.config.features` (tanto para JWT como para `X-Api-Key`). Si el módulo está desactivado, devuelven `403 Forbidden` con `{ "success": false, "code": "MODULE_DISABLED", "message": "..." }`.
  - **Guía para consumidores SSG/SSR (Astro, Next.js, BFFs externos):** Ante `403` con `code: "MODULE_DISABLED"`, el consumidor **debe omitir silenciosamente la sección/módulo del sitio** (en lugar de abortar el build), de modo que el Deploy Hook disparado al desactivar un módulo reconstruya el sitio limpiamente sin esa funcionalidad.

---

## 2. Autenticación, Headers y Scopes

### 2.1 Headers HTTP
- `Authorization: Bearer <jwt>` — JWT RS256 emitido por `identity-api` (validado vía JWKS). Extrae `sub` (`user_id`), `tenant_id`, `scope` (espacios) + `roles[]` y `features[]` (claves de módulos comerciales activos del tenant, ej. `["blog", "site_sections", "crm", ...]`).
- `X-Api-Key: <raw_key>` — API Key M2M (SHA-256, caché 60s). `user_id = null`. `authenticate_api_key($1)` retorna `(tenant_id, scopes, tenant_features)` para poblar `enabled_features` de forma stateless.
- **Conflicto:** Enviar `Authorization` y `X-Api-Key` juntos responde `400 Bad Request`. Sin credenciales válidas -> `401 Unauthorized`. *(Headers `X-Tenant-Id`/`X-User-Id`/`X-Scopes` solo existen con feature `dev-auth`, apagada en producción).*
- `Idempotency-Key: <string>` — Opcional en `POST /v1/bookings` (máx 255 chars, TTL 24h) y `POST /v1/events` (fallback para `external_resource_id`).
- `X-Request-Id: <string>` — Propagado y devuelto en respuesta (o UUID v4 autogenerado). En `telemetry-api` actúa como fallback de `request_id`.

### 2.2 Auth Nativo (`identity-api`)
| Método y Ruta | Auth | Request Body | Response (`200`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/auth/login` | Pública | `{ email, password, tenant_slug? }` | `ApiResponse<AuthTokenResponse>` |
| `POST /v1/auth/refresh` | Pública | `{ refresh_token }` | `ApiResponse<AuthTokenResponse>` |
| `POST /v1/auth/logout` | Pública | `{ refresh_token }` | `ApiResponse<()>` (idempotente) |
| `GET /.well-known/jwks.json` | Pública | — (`Cache-Control: public, max-age=300`) | RFC 7517 `JwkSet` crudo (sin `ApiResponse`) |
| `POST /v1/auth/change-password` | JWT (`user_id` req) | `{ current_password, new_password (8..128), current_refresh_token? }` | `ApiResponse<()>` |
| `POST /v1/auth/switch-tenant` | JWT + `platform:admin` | `{ target_tenant_id: Uuid }` | `ApiResponse<SwitchTenantTokenResponse>` |
| `POST /v1/auth/password-reset/request` | `platform:admin` (server-to-server) | `{ email, tenant_slug? }` | `ApiResponse<PasswordResetRequestResponse>` |
| `POST /v1/auth/reset-password` | Pública (rate-limited) | `{ token, new_password (8..128) }` | `ApiResponse<()>` |

- **`AuthTokenResponse`:** `{ access_token, refresh_token, token_type, expires_in, refresh_expires_in, user: { id, tenant_id, email, full_name, roles[], features[], must_change_password } }`.
- **`SwitchTenantTokenResponse`:** `{ access_token, token_type:"Bearer", expires_in, tenant_id, tenant_slug, tenant_name }`.
- **`PasswordResetRequestResponse`:** `{ tokens: [{ tenant_id, tenant_slug, tenant_name, email, full_name, reset_token, expires_in_secs }] }` (solo cuentas activas en tenants `ACTIVE`; invalida tokens previos sin usar del usuario; nunca exponer a clientes públicos).
- **Errores Auth especiales:**
  - `401`: `{ success:false, message:"Invalid email or password"|"Invalid or expired refresh token"|"Invalid or expired password reset token", data:null }`.
  - `409 TENANT_SELECTION_REQUIRED`: `{ success:false, message:"...", data:{ code:"TENANT_SELECTION_REQUIRED", tenants:[{ slug, name }] } }`.
  - `429`: header `Retry-After: <secs>`, `data: { retry_after_secs }`.

### 2.3 Catálogo Completo de Scopes (`GET /v1/api-keys/scopes`)
El catálogo oficial en `services/identity-api/src/domain/scopes.rs` define **45 scopes granulares** (más 3 legacy de compatibilidad). Wildcard `*` y roles `platform:admin`/`tenant:admin` están **prohibidos** en API Keys (`403`).

| API | Feature | Scope | Permiso Efectivo |
| :--- | :--- | :--- | :--- |
| `content` | `blog` | `content:blog:read` | Leer artículos, categorías, tags, revisiones y generar preview tokens. |
| `content` | `blog` | `content:blog:write` | Crear/editar borradores (`DRAFT`) y gestionar categorías/tags. |
| `content` | `blog` | `content:blog:publish` | Publicar/programar/archivar, editar publicados, restaurar revisiones, eliminar. |
| `content` | `sections` | `content:sections:read` | Leer secciones (`DRAFT` y `PUBLISHED`) de Mi Sitio Web. |
| `content` | `sections` | `content:sections:write` | Editar solo `content` de secciones en estado `DRAFT`. |
| `content` | `sections` | `content:sections:publish` | Crear secciones, editar estructura no bloqueada, publicar/despublicar, eliminar. |
| `content` | `gallery` | `content:gallery:read` | Leer galerías e ítems de galería (`DRAFT` y `PUBLISHED`). |
| `content` | `gallery` | `content:gallery:write` | Crear/editar galerías en borrador (`DRAFT`) y gestionar sus ítems. |
| `content` | `gallery` | `content:gallery:publish` | Publicar/despublicar galerías, editar galerías publicadas y eliminar. |
| `content` | `webhooks` | `content:webhooks:read` | Listar deploy hooks SSG (`publish_webhooks`). |
| `content` | `webhooks` | `content:webhooks:write` | Crear, editar, probar y eliminar deploy hooks SSG. |
| `media` | `general` | `media:read` | Listar/buscar archivos multimedia y consultar cuota. |
| `media` | `general` | `media:write` | Presign/confirm y editar metadatos fuera del contexto `branding`. |
| `media` | `general` | `media:delete` | Soft delete, restore y purga permanente (fuera de `branding`). |
| `crm` | `general` | `crm:read` | Consultar/buscar clientes, custom fields y tags CRM. |
| `crm` | `general` | `crm:write` | Crear, editar y eliminar clientes. |
| `catalog` | `general` | `catalog:read` | Leer categorías, ítems, variantes y batch. |
| `catalog` | `general` | `catalog:write` | Crear, editar y eliminar categorías, ítems y variantes. |
| `catalog` | `webhooks` | `catalog:webhooks:read` | Listar deploy hooks SSG del catálogo (`catalog_webhooks`). |
| `catalog` | `webhooks` | `catalog:webhooks:write` | Crear, editar, probar, publicar cambios pendientes y eliminar deploy hooks del catálogo. |
| `events` | `general` | `events:read` | Leer calendarios, eventos y disponibilidad. |
| `events` | `general` | `events:write` | Crear, editar y eliminar calendarios, eventos y excepciones. |
| `bookings` | `general` | `bookings:read` | Consultar y buscar reservas. |
| `bookings` | `general` | `bookings:write` | Crear, actualizar, transicionar estado y eliminar reservas. |
| `telemetry` | `general` | `telemetry:read` | Buscar eventos, consultar timeline de cliente y métricas. |
| `telemetry` | `general` | `telemetry:write` | Ingestar eventos `TRACKING`/`AUDIT` (individual y batch). |
| `billing` | `general` | `billing:read` | Consultar facturas, planes, suscripciones y estado de pasarelas. |
| `billing` | `general` | `billing:write` | Emitir facturas de clientes, iniciar cobros, gestionar planes y suscripciones. |
| `billing` | `general` | `billing:refund` | Procesar reembolsos totales o parciales sobre cobros pagados. |
| `billing` | `general` | `billing:gateways:write` | Configurar credenciales y webhooks de pasarelas de pago. |
| `notifications` | `general` | `notifications:read` | Consultar configuración de correo, plantillas y bitácora de entregas. |
| `notifications` | `general` | `notifications:send` | Enviar correos electrónicos a destinatarios o clientes del negocio. |
| `notifications` | `config` | `notifications:config:write` | Configurar proveedor de correo (Resend, Postmark, SMTP) y administrar plantillas. |
| `offers` | `general` | `offers:read` | Consultar promociones activas, buscar ofertas, evaluar descuentos y ver historial de canjes. |
| `offers` | `general` | `offers:redeem` | Canjear promociones/cupones con idempotencia y revertir canjes en caso de cancelación. |
| `offers` | `general` | `offers:write` | Crear, editar y eliminar promociones, cupones y horarios Happy Hour del negocio. |
| `offers` | `webhooks` | `offers:webhooks:read` | Listar deploy hooks SSG de ofertas (`offers_webhooks`). |
| `offers` | `webhooks` | `offers:webhooks:write` | Crear, editar, probar, publicar cambios pendientes y eliminar deploy hooks de ofertas. |
| `inventory` | `general` | `inventory:read` | Consultar niveles de stock, disponibilidad batch, resumen KPI, bodegas, reservas y Kardex (`features.inventory`, opt-in). |
| `inventory` | `general` | `inventory:write` | Registrar entradas/salidas operativas (`IN`/`OUT`) y gestionar reservas de stock (`create`, `commit`, `release`). |
| `inventory` | `general` | `inventory:manage` | Ajustes manuales (`ADJUSTMENT`), transferencias entre bodegas (`TRANSFER`), `reorder_point`/`allow_backorder` y CRUD de bodegas (solo `tenant:admin`/`platform:admin` o API Keys M2M; excluido de roles granulares de colaboradores). |
| `identity` | `general` | `identity:read` | Leer usuarios, API Keys y catálogo de scopes del tenant. |
| `identity` | `general` | `identity:write` | Crear/revocar API Keys y crear/eliminar usuarios del tenant (sin escalar admin). |
| `identity` | `customer_auth` | `customer_auth:read` | Leer configuración B2C, proveedores OAuth (redactados) y cuentas de clientes finales (`features.customer_auth`). |
| `identity` | `customer_auth` | `customer_auth:write` | Administrar configuración B2C, proveedores OAuth, cuentas de clientes, vínculos CRM, revocación de sesiones y emisión server-to-server de OTP/reset/verificación (`features.customer_auth`). |

- **Legacy compatibles** (aceptados al crear API Keys/roles, omitidos de `GET /v1/api-keys/scopes`): `content:read` (equivale a leer blog+sections+webhooks), `content:write` (blog+sections write; **NO** otorga `webhooks:write`), `content:publish` (publicar blog+sections y escribir webhooks).
- **Roles de usuario base:** `platform:admin`, `tenant:admin` (acceso total al tenant); `tenant:member` y `staff` **NO** otorgan lectura ni escritura implícita en ningún servicio — toda operación en `crm`, `catalog`, `events`, `bookings`, `telemetry`, `content`, `media`, `billing`, `notifications`, `offers`, `inventory` e `identity` exige scopes explícitos asignados al usuario o API Key.

---

## 3. Convenciones Globales (`ikeda-core`)

### 3.1 Envelopes JSON y Errores
```json
// ApiResponse<T> (message y data se omiten si son None)
{ "success": true, "message": "opcional", "data": {}, "timestamp": "2026-12-04T12:00:00Z" }

// PaginatedApiResponse<T>
{
  "success": true, "data": [],
  "pagination": { "page": 1, "limit": 20, "total_items": 42, "total_pages": 3, "has_next_page": true, "has_prev_page": false },
  "timestamp": "2026-12-04T12:00:00Z"
}

// AppError (400, 401, 403, 404, 409, 429, 500 -> data: null; code opcional, ej. "MODULE_DISABLED")
{ "success": false, "message": "Detalle", "data": null, "timestamp": "2026-12-04T12:00:00Z" }

// AppError::ModuleDisabled (403 Forbidden cuando el módulo comercial está desactivado en el tenant)
{ "success": false, "code": "MODULE_DISABLED", "message": "Module 'blog' is disabled for this tenant", "data": null, "timestamp": "2026-12-04T12:00:00Z" }

// AppError 422 Unprocessable Entity (data = array de errores de validación)
{ "success": false, "message": "Validation failed", "data": [{ "field": "email", "message": "invalid", "code": "invalid_format" }], "timestamp": "..." }
```
- **Códigos HTTP:** `400` BadRequest (campo Criteria inválido, conflicto de headers), `401` Unauthorized, `403` Forbidden (permiso insuficiente o `code: "MODULE_DISABLED"` cuando un módulo comercial está inactivo en `tenants.config.features`), `404` NotFound, `409` Conflict (duplicado, transición de estado inválida, idempotency hash distinto), `413` Payload Too Large (enforced por `DefaultBodyLimit` de Axum, respuesta plain-text del framework), `422` UnprocessableEntity, `429` TooManyRequests, `500` Internal (mensaje sanitizado).

### 3.2 Motor `Criteria` (Búsqueda Dinámica)
Claves JSON en `camelCase` para `Criteria` (`filter`, `orderBy`, `pagination`):
```json
{
  "filter": {
    "and": [
      { "field": "status", "operator": "eq", "value": "PUBLISHED" },
      { "or": [
        { "field": "metadata.channel", "operator": "in", "value": ["web", "app"] },
        { "field": "title", "operator": "contains", "value": "guía" }
      ]}
    ]
  },
  "orderBy": [{ "field": "created_at", "direction": "desc" }],
  "pagination": { "page": 1, "limit": 20 }
}
```
- **Operadores (`FilterOperator`):** `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `startsWith`, `endsWith`, `in`, `notIn`, `isNull`, `isNotNull` (`value` omisible en unarios). En columnas `TextArray` (ej. `clients.tags`): `contains`/`eq` usan `@>`, `in`/`notIn` usan `&&`.
- **JSONB `metadata`:** Sintaxis `"metadata.<key>"` (1 nivel, `[a-zA-Z0-9_-]`, máx 64 chars -> `metadata->>'<key>'` texto). En `telemetry-api` también `properties.<k1>...` y `context.<k1>...` (máx 5 niveles).
- **Límites:** profundidad máx `10`, condiciones máx `50`, valores en `in`/`notIn` máx `100`, `orderBy` máx `5`, `limit` `1..=100` (default `20`), `page >= 1` (default `1`), `offset <= 1_000_000`.

### 3.3 Caché HTTP (`ETag` / `If-None-Match` / `Cache-Control`) en `content-api`
Solo **3 endpoints** implementan `ETag` (SHA-256 truncado a 24 hex entre comillas) + `If-None-Match` (match exacto tras `.trim()` -> `304 Not Modified` con ambos headers):
1. `GET /v1/articles/by-slug/{slug}`: `PUBLISHED` -> `Cache-Control: public, max-age=60, stale-while-revalidate=300`; otro estado -> `private, no-cache`.
2. `GET /v1/sections?status=PUBLISHED`: **solo** cuando `status=PUBLISHED` -> `public, max-age=60, stale-while-revalidate=300` (sin headers de caché para `DRAFT` o sin filtro).
3. `GET /v1/sections/by-key/{key}`: siempre `PUBLISHED` (`404` si `DRAFT`) -> `public, max-age=60, stale-while-revalidate=300`.

---

## 4. Referencia de Endpoints (Los 12 Servicios)

### 4.1 `identity-api` (`:8082` | `/identity`)
> **Nota:** Para metadatos completos del tenant se consulta `GET /v1/tenants/{id}` (permitido si `ctx.tenant_id == id` o `platform:admin`). Para chequeo sanitizado de disponibilidad del sitio en builds SSG (incluso cuando el tenant está `SUSPENDED`), usar `GET /v1/tenants/me/status` con `X-Api-Key`.

| Método y Ruta | Scope / Rol Requerido | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /v1/tenants` | `platform:admin` | Query: `search?, status?(ACTIVE\|SUSPENDED\|INACTIVE), created_after?, page?, limit?` | `200` `Paginated<Tenant>` |
| `POST /v1/tenants` | `platform:admin` | `{ slug, name, config?: {} }` | `201` `Api<Tenant>` |
| `GET /v1/tenants/me/status` | `X-Api-Key` válida (tenant `ACTIVE` o `SUSPENDED`, no borrado) | — (sin notas internas ni cruce multi-tenant) | `200` `Api<TenantSiteStatus>` (`401` si key inválida/revocada/expirada) |
| `GET /v1/tenants/by-slug/{slug}/branding` | Pública (pre-auth, `SECURITY DEFINER`, solo `ACTIVE` y `deleted_at IS NULL`) | Path: `slug` (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`) | `200` `Api<PublicTenantBranding>` (`{ displayName, logoUrl (solo https://), primaryColor, accentColor, themeMode }`); `404` genérico anti-enumeración si no existe, está eliminado, no está `ACTIVE` o slug inválido |
| `GET /v1/tenants/{id}` | `platform:admin` \| propio `tenant_id` | — | `200` `Api<Tenant>` |
| `PATCH /v1/tenants/{id}` | `platform:admin` \| `tenant:admin` propio* | `{ slug?, name?, status?, add_suspension_reason?, remove_suspension_reason?, suspension_reasons?, config? }` | `200` `Api<Tenant>` |
| `DELETE /v1/tenants/{id}` | `platform:admin` (no propio) | — | `200` `Api<()>` |
| `GET /v1/tenants/{id}/users` | `platform:admin` | — | `200` `Api<TenantUser[]>` |
| `POST /v1/tenants/{id}/users` | `platform:admin` | `CreateTenantUserCommand` | `201` `Api<CreatedTenantUser>` |
| `DELETE /v1/tenants/{id}/users/{uid}` | `platform:admin` (no self) | — | `200` `Api<()>` |
| `GET /v1/tenants/{id}/api-keys` | `platform:admin` | — | `200` `Api<ApiKeySummary[]>` |
| `POST /v1/tenants/{id}/api-keys` | `platform:admin` | `CreateApiKeyCommand` | `201` `Api<CreatedApiKey>` |
| `DELETE /v1/tenants/{id}/api-keys/{kid}` | `platform:admin` | — | `200` `Api<()>` |
| `GET /v1/tenants/{id}/deployment` | `platform:admin` | — (RLS sobre `tenant_id` objetivo) | `200` `Api<TenantDeployment>` (`404` si no existe) |
| `PUT /v1/tenants/{id}/deployment` | `platform:admin` | `UpsertTenantDeploymentCommand` (`template_id`, `worker_name`, `default_domain`, `deployment_mode?`, `site_tier?`, `runtime_mode?`, `site_theme?`, `custom_domain?`, `provisioning_status?`, `metadata?`; rechaza subdominios reservados → `400`, colisión de worker/dominio → `409`) | `200` `Api<TenantDeployment>` |
| `PATCH /v1/tenants/{id}/deployment` | `platform:admin` | `PatchTenantDeploymentCommand` (actualización parcial con soporte `null` para limpiar `custom_domain`, `last_error`, etc.; `409` en colisión) | `200` `Api<TenantDeployment>` |
| `DELETE /v1/tenants/{id}/deployment` | `platform:admin` | — (soft delete + `DEPROVISIONED`) | `204` vacío |
| `GET /v1/tenants/{id}/webhooks` | `platform:admin` | — | `200` `Api<TenantWebhook[]>` |
| `POST /v1/tenants/{id}/webhooks` | `platform:admin` | `{ name, target_url (anti-SSRF), events?: ["tenant.features.updated"], is_active?: true, trigger_mode?: "DEBOUNCED", cooldown_seconds?: 90 }` | `201` `Api<TenantWebhook>` |
| `PATCH /v1/tenants/{id}/webhooks/{wid}` | `platform:admin` | `{ name?, target_url?, events?, is_active?, trigger_mode?, cooldown_seconds? }` | `200` `Api<TenantWebhook>` |
| `DELETE /v1/tenants/{id}/webhooks/{wid}` | `platform:admin` | — (soft delete) | `204` vacío |
| `POST /v1/tenants/{id}/webhooks/{wid}/test` | `platform:admin` | — (dispara `event: "webhook.test"`) | `200` `Api<WebhookTestResult>` |
| `POST /v1/tenants/{id}/webhooks/flush` | `platform:admin` | — (claim atómico y disparo de pendientes del tenant) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/tenants/{id}/webhooks/{wid}/flush` | `platform:admin` | — (claim atómico de un webhook del tenant) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/internal/qstash/flush-webhooks` | Firma `Upstash-Signature` | `{ tenant_id, webhook_id }` | `200` `Api<WebhookFlushSummary>` |
| `GET /v1/api-keys/scopes` | `identity:read\|write` \| admin | — | `200` `Api<ApiKeyScopeCatalog>` |
| `GET /v1/api-keys` | `identity:read\|write` \| admin | — | `200` `Api<ApiKeySummary[]>` |
| `POST /v1/api-keys` | `identity:write` \| admin | `CreateApiKeyCommand` | `201` `Api<CreatedApiKey>` |
| `DELETE /v1/api-keys/{id}` | `identity:write` \| admin | — | `200` `Api<()>` |
| `GET /v1/users` | `identity:read\|write` \| admin | — | `200` `Api<TenantUser[]>` |
| `POST /v1/users` | `identity:write` \| admin | `CreateTenantUserCommand` | `201` `Api<CreatedTenantUser>` |
| `DELETE /v1/users/{id}` | `identity:write` \| admin (no self/plat) | — | `200` `Api<()>` |
| `PATCH /v1/users/{id}/roles` | `tenant:admin` \| `platform:admin` | `{ roles: string[] }` (1..=64) | `200` `Api<TenantUser>` |
| `GET /v1/customer-auth/{tenant_slug}/public-config` | Pública (`features.customer_auth`) | — | `200` `Api<CustomerAuthPublicConfig>` |
| `POST /v1/customer-auth/{tenant_slug}/register` | Pública (`features.customer_auth`) | `{ email, password (8..128), full_name?, metadata? }` | `201` `Api<CustomerAuthTokenResponse>` (`403 SELF_REGISTRATION_DISABLED`) |
| `POST /v1/customer-auth/{tenant_slug}/login` | Pública (`features.customer_auth`) | `{ email, password }` | `200` `Api<CustomerAuthTokenResponse>` (`403 EMAIL_NOT_VERIFIED`) |
| `POST /v1/customer-auth/{tenant_slug}/otp/request` | Server-to-server `X-Api-Key` (`customer_auth:write`) | `{ email }` | `200` `Api<CustomerAuthCodeRequestResponse>` |
| `POST /v1/customer-auth/{tenant_slug}/otp/verify` | Pública (`features.customer_auth`) | `{ email, code }` | `200` `Api<CustomerAuthTokenResponse>` (`429` al exceder `max_attempts`) |
| `POST /v1/customer-auth/{tenant_slug}/password/forgot` | Server-to-server `X-Api-Key` (`customer_auth:write`) | `{ email }` | `200` `Api<CustomerAuthCodeRequestResponse>` |
| `POST /v1/customer-auth/{tenant_slug}/password/reset` | Pública (`features.customer_auth`) | `{ email, token, new_password (8..128) }` | `200` `Api<()>` |
| `POST /v1/customer-auth/{tenant_slug}/email/verification/request` | Server-to-server `X-Api-Key` (`customer_auth:write`) | `{ email }` (emite código numérico de 6 dígitos, TTL 15 min, invalida código previo, rate limit por tenant+email) | `200` `Api<CustomerAuthCodeRequestResponse>` (`429` rate limit) |
| `POST /v1/customer-auth/{tenant_slug}/email/verify` | Pública (`features.customer_auth`) | `{ email, code }` (`code` exacto `/^\d{6}$/`, acotado por cuenta, `max_attempts = 5`) | `200` `Api<()>` (`401` genérico anti-enumeración, `429` rate limit) |
| `POST /v1/customer-auth/{tenant_slug}/oauth/{provider}/start` | Pública (`features.customer_auth`) | `{ redirect_uri }` (validado contra `allowed_redirect_origins`) | `200` `Api<CustomerOAuthStartResponse>` |
| `POST /v1/customer-auth/{tenant_slug}/oauth/{provider}/exchange` | Pública (`features.customer_auth`) | `{ code, state }` (PKCE + estado atómico de 1 uso) | `200` `Api<CustomerAuthTokenResponse>` (`409 ACCOUNT_LINK_REQUIRED`, `403 SELF_REGISTRATION_DISABLED`, `422 OAUTH_EMAIL_REQUIRED`) |
| `POST /v1/customer-auth/refresh` | Pública (`features.customer_auth`) | `{ refresh_token }` (rotación + revocación de familia ante reuso) | `200` `Api<CustomerAuthTokenResponse>` |
| `POST /v1/customer-auth/logout` | Pública | `{ refresh_token }` | `200` `Api<()>` |
| `GET /v1/customer-auth/me` | `CustomerContext` (`actor_type: "customer"`) | — | `200` `Api<CustomerAccountView>` |
| `PATCH /v1/customer-auth/me` | `CustomerContext` (`actor_type: "customer"`) | `{ full_name?, avatar_url?, metadata? }` | `200` `Api<CustomerAccountView>` |
| `DELETE /v1/customer-auth/me` | `CustomerContext` (`actor_type: "customer"`) | — (soft-delete + revoca sesiones) | `200` `Api<()>` |
| `GET /v1/customer-auth/admin/config` | `customer_auth:read\|write` \| admin (`features.customer_auth`) | — | `200` `Api<CustomerAuthConfig>` |
| `PUT /v1/customer-auth/admin/config` | `customer_auth:write` \| admin (`features.customer_auth`) | `UpsertCustomerAuthConfigCommand` | `200` `Api<CustomerAuthConfig>` |
| `GET /v1/customer-auth/admin/providers` | `customer_auth:read\|write` \| admin (`features.customer_auth`) | — (secretos redactados: solo `has_client_secret`) | `200` `Api<CustomerOAuthProviderAdminView[]>` |
| `PUT /v1/customer-auth/admin/providers/{provider}` | `customer_auth:write` \| admin (`features.customer_auth`) | `{ is_enabled, client_id, client_secret?, scopes?, extra_config? }` | `200` `Api<CustomerOAuthProviderAdminView>` |
| `DELETE /v1/customer-auth/admin/providers/{provider}` | `customer_auth:write` \| admin (`features.customer_auth`) | — | `200` `Api<()>` |
| `GET /v1/customer-auth/admin/accounts` | `customer_auth:read\|write` \| admin (`features.customer_auth`) | Query: `q?, is_active?, crm_client_id?, page?, limit?` | `200` `Paginated<CustomerAccountView>` |
| `POST /v1/customer-auth/admin/accounts` | `customer_auth:write` \| admin (`features.customer_auth`) | `{ email, full_name?, crm_client_id?, mark_email_verified?: bool (default true), issue_activation_token?: bool (default false) }` | `201` `Api<{ account: CustomerAccountView, activation?: { token, expires_at } }>` (`409` `CUSTOMER_ACCOUNT_ALREADY_EXISTS` / `CRM_CLIENT_ALREADY_LINKED`) |
| `POST /v1/customer-auth/admin/accounts/{id}/activation-token` | `customer_auth:write` \| admin (`features.customer_auth`) | — (requiere cuenta activa; invalida `RESET_PASSWORD` previos, TTL 24h) | `200` `Api<{ token, expires_at, email, full_name? }>` |
| `PATCH /v1/customer-auth/admin/accounts/{id}` | `customer_auth:write` \| admin (`features.customer_auth`) | `{ is_active?, crm_client_id?: Uuid\|null, full_name?, metadata? }` | `200` `Api<CustomerAccountView>` |
| `POST /v1/customer-auth/admin/accounts/{id}/revoke-sessions` | `customer_auth:write` \| admin (`features.customer_auth`) | — | `200` `Api<{ revoked_sessions: u64 }>` |
| `DELETE /v1/customer-auth/admin/accounts/{id}` | `customer_auth:write` \| admin (`features.customer_auth`) | — (soft-delete + revoca sesiones) | `200` `Api<()>` |

- `*PATCH /v1/tenants/{id}` como `tenant:admin`: solo permite enviar `config` (objeto JSON sin clave `"features"`, hace merge preservando `features`; `slug/name/status/add_suspension_reason/remove_suspension_reason/suspension_reasons` deben omitirse).
- **Suspensión extensible multi-razón (`suspension_reasons`):** Soporta razones independientes en `UPPER_SNAKE_CASE` (`BILLING`, `ADMIN`, `MAINTENANCE`, `ABUSE`, o códigos futuros). Agregar una razón (`add_suspension_reason`) pasa `ACTIVE` → `SUSPENDED`; quitarla (`remove_suspension_reason`) solo vuelve a `ACTIVE` cuando `suspension_reasons` queda vacío (`[]`). Un `status: "SUSPENDED"` manual sin razones agrega `"ADMIN"` por defecto; `status: "ACTIVE"` manual limpia todas las razones (override de `platform:admin`). Cuando `platform:admin` cambia realmente `config.features`, `status` o `suspension_reasons` (operaciones idempotentes *no-op* se omiten), `identity-api` invalida la caché de API Keys del tenant objetivo y dispara de forma no bloqueante los `tenant_webhooks` suscritos a `tenant.features.updated` / `tenant.status.updated`.
- **JWT y `/auth/me`:** Los tokens RS256 emitidos por `identity-api` incluyen el claim `actor_type` (`"tenant_user"` para B2B, `"customer"` para B2C; ausencia tratada como `"tenant_user"` por retrocompatibilidad) y `suspension_reasons: string[]` (junto a `tenant_status`) en tokens B2B. `TenantContext` en `ikeda-core` rechaza por defecto (`403`) cualquier JWT con `actor_type == "customer"`, mientras que `CustomerContext` acepta exclusivamente `actor_type == "customer"` (con rol único `customer:self` y `crm_client_id?`). El módulo comercial `features.customer_auth` es estrictamente opt-in (`default: false`).
- **Eventos y reglas de `tenant_webhooks`:** Eventos válidos: `tenant.features.updated` (default), `tenant.status.updated`. Solo admite `trigger_mode`: `"DEBOUNCED"` (`cooldown_seconds` `70..=3600`, default `90` para superar el TTL de 60s de `CachedApiKeyValidator`) o `"MANUAL"` (`IMMEDIATE` rechazado con `400`).
- **DTOs:**
  - `CreateTenantUserCommand`: `{ email, full_name, initial_password? (alias temporary_password), roles?: string[], must_change_password? }`.
  - `CreateApiKeyCommand`: `{ name, scopes: string[] (1..=64), expires_at?: DateTime }`.
  - `Tenant`: `{ id, slug, name, status, suspension_reasons[], config, created_at, updated_at, deleted_at }`.
  - `TenantSiteStatus`: `{ status: "ACTIVE"|"SUSPENDED", reasons: string[], primary_reason: string|null }` (prioridad `ABUSE` > `ADMIN` > `MAINTENANCE` > `BILLING` > custom; cuando `status == "ACTIVE"`, siempre `reasons: []` y `primary_reason: null`).
  - `TenantUser`: `{ id, tenant_id, email, full_name, roles[], is_active, must_change_password, last_login_at?, created_at, updated_at, deleted_at }`. `CreatedTenantUser` añade `generated_password?` (aplanado).
  - `ApiKeySummary`: `{ id, tenant_id, name, key_prefix, scopes[], is_active, expires_at, last_used_at, created_at, revoked_at }`. `CreatedApiKey`: `{ key: ApiKeySummary, raw_key }`.
  - `ApiKeyScopeCatalog`: `{ groups: [{ api, label, feature_flag?, features: [{ id, label, scopes: ScopeDef[] }] }], scopes: ScopeDef[] }` donde `ScopeDef = { scope, api, feature, action, description }`.

---

### 4.2 `crm-api` (`:8081` | `/crm`)
Scopes: `crm_read` = `crm:read|write|tenant:admin|platform:admin`; `crm_write` = `crm:write|tenant:admin|platform:admin`; `admin` = `tenant:admin|platform:admin`.

| Método y Ruta | Scope | Request | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/clients` | `crm_write` | `CreateClientCommand` | `201` `Api<Client>` |
| `POST /v1/clients/search` | `crm_read` | `Criteria` | `200` `Paginated<Client>` |
| `POST /v1/clients/bulk` | `crm_write` | `{ duplicate_mode?: "SKIP"\|"UPSERT", items: BulkClientInput[] (1..=200) }` | `200` `Api<BulkImportResult>` (`422` si fuera de rango) |
| `GET /v1/clients/{id}` | `crm_read` | — | `200` `Api<Client>` |
| `PATCH /v1/clients/{id}` | `crm_write` | `UpdateClientCommand` | `200` `Api<Client>` |
| `DELETE /v1/clients/{id}` | `crm_write` | — | `200` `Api<()>` |
| `GET /v1/custom-fields` | `crm_read` | — | `200` `Api<ClientCustomField[]>` |
| `POST /v1/custom-fields` | `admin` | `{ label, key?, field_type, options?, placeholder?, is_required?, sort_order? }` | `201` `Api<ClientCustomField>` |
| `PATCH /v1/custom-fields/{id}` | `admin` | `{ label?, field_type?, options?, placeholder?, is_required?, sort_order? }` | `200` `Api<ClientCustomField>` |
| `DELETE /v1/custom-fields/{id}` | `admin` | — | `200` `Api<()>` |
| `GET /v1/tags` | `crm_read` | — | `200` `Api<ClientTag[]>` |
| `POST /v1/tags` | `admin` | `{ name (1..40), tone?: "blue"\|"green"\|"amber"\|"red"\|"gray" }` | `201` `Api<ClientTag>` |
| `PATCH /v1/tags/{id}` | `admin` | `{ name?, tone? }` | `200` `Api<ClientTag>` |
| `DELETE /v1/tags/{id}` | `admin` | — | `200` `Api<()>` |

- **DTOs:**
  - `CreateClientCommand`: `{ full_name, email?, phone?, tax_id?, address?, notes?, external_user_id?, is_active?: true, tags?: string[] (<=30), metadata?: {} }`. `UpdateClientCommand`: todos opcionales.
  - `Client`: `{ id, tenant_id, full_name, email, phone, tax_id, address, notes, external_user_id, is_active, tags[], metadata, created_at, updated_at, deleted_at }`.
  - `BulkImportResult`: `{ created, updated, skipped, failed, errors: [{ row, field?, message }] }` (*partial success*; ignora `tenant_id` en payload, deduplica solo por `email`/`tax_id` dentro del tenant autenticado, preserva `metadata` histórica en `UPSERT`).
  - `CustomFieldType`: `"text" | "number" | "date" | "boolean" | "select"`.
- **Criteria (`clients`):** `id`, `full_name`, `email`, `phone`, `tax_id`, `address`, `notes`, `external_user_id`, `is_active`, `tags` (`TextArray`), `created_at`, `updated_at`, `metadata.<key>`. Orden default: `created_at DESC`.

---

### 4.3 `catalog-api` (`:8083` | `/catalog`)
Scopes: `cat_read` = `catalog:read|write|tenant:admin|platform:admin`; `cat_write` = `catalog:write|tenant:admin|platform:admin`; `cat_wh_read` = `catalog:webhooks:read|write|tenant:admin|platform:admin`; `cat_wh_write` = `catalog:webhooks:write|tenant:admin|platform:admin`.

| Método y Ruta | Scope | Request | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/categories` | `cat_write` | `{ name, slug, parent_id?, description?, display_order?: 0, is_active?: true }` | `201` `Api<Category>` |
| `GET /v1/categories` | `cat_read` | — | `200` `Api<Category[]>` |
| `PATCH /v1/categories/{id}` | `cat_write` | `{ parent_id?, name?, slug?, description?, display_order?, is_active? }` | `200` `Api<Category>` |
| `DELETE /v1/categories/{id}` | `cat_write` | — | `200` `Api<Value>` |
| `POST /v1/items` | `cat_write` | `CreateCatalogItemCommand` | `201` `Api<CatalogItem>` |
| `POST /v1/items/search` | `cat_read` | `Criteria` | `200` `Paginated<CatalogItem>` |
| `POST /v1/items/batch` | `cat_read` | `{ ids: Uuid[] }` (máx `100`) | `200` `Api<CatalogItem[]>` |
| `POST /v1/items/bulk` | `cat_write` | `{ duplicate_mode?: "SKIP"\|"UPSERT", items: BulkCatalogItemInput[] (1..=200) }` | `200` `Api<BulkImportResult>` (`422` si fuera de rango) |
| `GET /v1/items/{id}` | `cat_read` | — | `200` `Api<CatalogItem>` |
| `PATCH /v1/items/{id}` | `cat_write` | `UpdateCatalogItemCommand` | `200` `Api<CatalogItem>` |
| `DELETE /v1/items/{id}` | `cat_write` | — | `200` `Api<Value>` |
| `GET /v1/items/{id}/variants` | `cat_read` | — | `200` `Api<CatalogItemVariant[]>` (ordenadas por `display_order ASC, created_at ASC`) |
| `POST /v1/items/{id}/variants` | `cat_write` | `{ name, sku?, price_override?, duration_override?, attributes?: Record<string,string>, image_url? (https, <=2048), display_order?: 0, is_active?: true }` | `201` `Api<CatalogItemVariant>` |
| `PATCH /v1/items/{id}/variants/{vid}` | `cat_write` | `{ name?, sku??, price_override??, duration_override??, attributes?, image_url??, display_order?, is_active? }` (`null` limpia campos limpiables) | `200` `Api<CatalogItemVariant>` |
| `DELETE /v1/items/{id}/variants/{vid}` | `cat_write` | — | `200` `Api<Value>` |
| `GET /v1/webhooks` | `cat_wh_read` | — | `200` `Api<CatalogWebhook[]>` |
| `POST /v1/webhooks` | `cat_wh_write` | `{ name, target_url (anti-SSRF), events?: string[], is_active?: true, trigger_mode?: "DEBOUNCED", cooldown_seconds?: 300 }` | `201` `Api<CatalogWebhook>` |
| `PATCH /v1/webhooks/{id}` | `cat_wh_write` | `{ name?, target_url?, events?, is_active?, trigger_mode?, cooldown_seconds? }` | `200` `Api<CatalogWebhook>` |
| `DELETE /v1/webhooks/{id}` | `cat_wh_write` | — (soft delete) | `204` vacío |
| `POST /v1/webhooks/{id}/test` | `cat_wh_write` | — (dispara `event: "webhook.test"`) | `200` `Api<WebhookTestResult>` |
| `POST /v1/webhooks/flush` | `cat_wh_write` | — (claim atómico y disparo de todos los pendientes) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/webhooks/{id}/flush` | `cat_wh_write` | — (claim atómico de un webhook; no-op si ya limpio) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/internal/qstash/flush-webhooks` | Firma `Upstash-Signature` | `{ tenant_id, webhook_id }` | `200` `Api<WebhookFlushSummary>` |

- **Eventos válidos de Deploy Hooks (`catalog_webhooks`):** `catalog.item.changed`, `catalog.category.changed`, `catalog.variant.changed` (todos por defecto). Modos: `DEBOUNCED` (default, `cooldown_seconds` `30..=3600`, default `300`; implementa *sliding debounce* diferido en el callback con techo anti-*starvation* `GREATEST(cooldown, LEAST(cooldown * 3, 1800))`, umbral anti-rebote `<= 5s` y protección anti-amplificación ante reintentos QStash), `MANUAL`, `IMMEDIATE`. Campos de estado en respuesta: `trigger_mode`, `cooldown_seconds`, `pending_since`, `pending_changes_count`, `last_triggered_at`, `last_status_code`.

- **`ItemDetails`** (etiquetado `item_type`):
  - `"SERVICE"`: `{ item_type: "SERVICE", duration_minutes (>0), buffer_minutes?: 0 }`
  - `"PRODUCT"`: `{ item_type: "PRODUCT", unit_of_measure?, track_inventory?: false }`
  - `"BUNDLE"`: `{ item_type: "BUNDLE", items?: [{ item_id: Uuid, quantity (>0) }] }`
- **DTOs:**
  - `CatalogOptionAxis`: `{ key ([a-z0-9_-], 1..=40), label (1..=60), values: string[] (1..=50 únicos, 1..=80 chars) }`.
  - `CatalogItemVariant`: `{ id, tenant_id, item_id, name, sku?, price_override?, duration_override?, attributes: Record<string,string> (<=10 claves [a-z0-9_-]), image_url?, display_order, is_active, created_at, updated_at, deleted_at? }`.
  - `CreateCatalogItemCommand`: `{ name, base_price (>=0), ...ItemDetails (aplanado), category_id?, sku?, description?, image_url? (https, <=2048), gallery_urls?: string[] (<=8), currency?: "CLP", tax_rate_bps?: 0, tax_included?: true, is_active?: true, metadata?: {}, option_schema?: CatalogOptionAxis[] (<=5) }`.
  - `UpdateCatalogItemCommand`: todos opcionales; `image_url??` (`null`/`""` limpia); `option_schema?: CatalogOptionAxis[]`; **`details?: ItemDetails` va ANIDADO (no aplanado)** en `PATCH`.
  - `CatalogItem`: `{ id, tenant_id, category_id, sku, name, description, image_url, gallery_urls[], base_price, currency, tax_rate_bps, tax_included, ...ItemDetails (aplanado), is_active, metadata, option_schema: CatalogOptionAxis[], variants: CatalogItemVariant[], created_at, updated_at, deleted_at }`.
- **Criteria (`items`):** `id`, `category_id`, `item_type`, `sku`, `name`, `description`, `base_price`, `currency`, `tax_rate_bps`, `tax_included`, `duration_minutes`, `is_active`, `created_at`, `updated_at`, `metadata.<key>`, `variant_attributes.<key>` (subquery `EXISTS` parametrizada sobre variantes activas no borradas; solo en `filter`, no en `orderBy`). Orden default: `created_at DESC`.

---

### 4.4 `events-api` (`:8080` | `/events`)
Scopes: `ev_read` = `events:read|write|tenant:admin|platform:admin`; `ev_write` = `events:write|tenant:admin|platform:admin`.

| Método y Ruta | Scope | Request / Query / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/calendars` | `tenant:admin` \| `platform:admin` | `{ name, timezone?: "UTC", allow_overlaps?: true, is_public?: false, owner_user_id?: UUID \| null, is_web_default?: false, public_label?: string \| null, contact_phone?: string \| null, display_order?: 0, working_hours?: Value }` | `201` `Api<Calendar>` (`422` si `contact_phone`/`public_label` inválido) |
| `GET /v1/calendars` | `ev_read` | — | `200` `Api<Calendar[]>` |
| `GET /v1/calendar-settings` | `ev_read` | — (RLS en `calendar_settings`, default `"GENERAL"`) | `200` `Api<CalendarSettings>` (`{ whatsapp_mode: "GENERAL" \| "PER_CALENDAR" }`) |
| `PATCH /v1/calendar-settings` | `tenant:admin` \| `platform:admin` | `{ whatsapp_mode: "GENERAL" \| "PER_CALENDAR" }` | `200` `Api<CalendarSettings>` (`403` para `staff`) |
| `GET /v1/public/calendars` | `ev_read` (API Key read-only o JWT del tenant; requiere feature `events`) | Header `If-None-Match?` | `200` `Api<PublicCalendarsResponse>` (`{ whatsapp_mode, calendars: PublicWebCalendar[] }`, cero PII / sin `owner_user_id`, `ETag` sobre `whatsapp_mode` + calendarios + `Cache-Control`) \| `304 Not Modified` |
| `GET /v1/calendars/{id}` | `ev_read` | — | `200` `Api<Calendar>` |
| `PATCH /v1/calendars/{id}` | `tenant:admin` \| `platform:admin` | `{ name?, timezone?, allow_overlaps?, is_public?, owner_user_id? (null limpia), is_web_default? (swap atómico por colaborador), public_label? (null limpia), contact_phone? (null limpia), display_order?, working_hours? (null limpia) }` | `200` `Api<Calendar>` (`422` si `contact_phone`/`public_label` inválido) |
| `DELETE /v1/calendars/{id}` | `tenant:admin` \| `platform:admin` | — | `200` `Api<Value>` |
| `GET /v1/calendars/{id}/availability` | `ev_read` | Query: `starts_at, ends_at, slot_duration_minutes?: 30` | `200` `Api<AvailabilityResult>` |
| `GET /v1/public/calendars/{id}/schedule` | Pública (opt-in `is_public=true`) | Query: `from (YYYY-MM-DD), to (YYYY-MM-DD, máx 31 días), slot_duration_minutes?: 30 (5..=480)` | `200` `Api<PublicCalendarSchedule>` (`404` si privado/inexistente, `422` rango inválido) |
| `POST /v1/events` | `ev_write` | Body `CreateEventCommand`; Header `Idempotency-Key?` | `201` `Api<Event>` |
| `GET /v1/events` | `ev_read` | Query: `calendar_id, starts_at, ends_at` | `200` `Api<EventInstance[]>` |
| `POST /v1/events/search` | `ev_read` | `{ calendar_id, starts_at, ends_at, criteria?: Criteria }` | `200` `Api<EventInstance[]>` |
| `GET /v1/events/{id}` | `ev_read` | — | `200` `Api<Event>` |
| `PATCH /v1/events/{id}` | `ev_write` | `{ title?, description?, starts_at?, ends_at?, status?, metadata? }` | `200` `Api<Event>` |
| `DELETE /v1/events/{id}` | `ev_write` | — | `200` `Api<Value>` |
| `POST /v1/events/{id}/exceptions` | `ev_write` | `{ original_starts_at, is_cancelled, rescheduled_starts_at?, rescheduled_ends_at? }` | `201` `Api<EventException>` |

- **DTOs y Reglas:**
  - `EventStatus`: `"CONFIRMED" | "TENTATIVE" | "CANCELLED"`. `TimeRange`: `{ starts_at, ends_at }` (no aplanado en respuestas).
  - `CreateEventCommand`: `{ calendar_id, title, starts_at, ends_at, description?, timezone?, rrule? (RFC 5545), status?: "CONFIRMED", external_resource_id?, metadata?: {} }`.
  - `Event`: `{ id, tenant_id, calendar_id, title, description, time_range: TimeRange, timezone, rrule, status, external_resource_id, metadata, created_at, updated_at, deleted_at }`.
  - `EventInstance`: `{ event_id, calendar_id, title, time_range: TimeRange, status, is_recurring, is_exception }`.
  - `AvailabilityResult`: `{ calendar_id, query_range: TimeRange, available_slots: TimeRange[], busy_slots: TimeRange[] }`.
  - `PublicCalendarSchedule` (cero PII, `Cache-Control: public, max-age=30, stale-while-revalidate=60`): `{ timezone, working_hours, busy_blocks: TimeRange[], available_slots: TimeRange[] }`. Jamás expone `tenant_id`, `name`, `title`, `description`, `attendees`, `metadata` ni `external_resource_id`.
  - `working_hours`: objeto por día (`mon..sun` o `monday..sunday`) con `{ start:"HH:MM", end:"HH:MM" }` o array de bloques.
- **Criteria (`events`):** `id`, `calendar_id`, `title`, `description`, `starts_at`, `ends_at`, `timezone`, `status`, `external_resource_id`, `created_at`, `updated_at`, `metadata.<key>`. Orden default: `starts_at ASC`.

---

### 4.5 `bookings-api` (`:8084` | `/bookings`)
Scopes: `bk_read` = `bookings:read|write|tenant:admin|platform:admin`; `bk_write` = `bookings:write|tenant:admin|platform:admin`.

| Método y Ruta | Scope | Request / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/bookings` | `bk_write` | `CreateBookingCommand` + Header `Idempotency-Key?` | `201` `Api<Booking>` (o replay) |
| `POST /v1/bookings/search` | `bk_read` | `Criteria` | `200` `Paginated<Booking>` |
| `GET /v1/bookings/{id}` | `bk_read` | — | `200` `Api<Booking>` |
| `PATCH /v1/bookings/{id}` | `bk_write` | `UpdateBookingCommand` (`409` si terminal) | `200` `Api<Booking>` |
| `PATCH /v1/bookings/{id}/status` | `bk_write` | `{ status, cancellation_reason?, metadata? }` | `200` `Api<Booking>` |
| `DELETE /v1/bookings/{id}` | `bk_write` | — (soft delete) | `204` vacío |

- **Máquina de Estados (`BookingStatus`):** `PENDING`, `SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `NO_SHOW`.
  - Creación: default `SCHEDULED` (solo `PENDING` o `SCHEDULED` -> si no `422`).
  - Transiciones válidas: `PENDING -> SCHEDULED|CANCELLED`; `SCHEDULED -> IN_PROGRESS|COMPLETED|CANCELLED|NO_SHOW`; `IN_PROGRESS -> COMPLETED|CANCELLED|NO_SHOW`. `COMPLETED`/`CANCELLED`/`NO_SHOW` son terminales (`409`).
- **Idempotencia (`Idempotency-Key`):** Lock transaccional por `(tenant_id, key)`, TTL 24h, SHA-256 del body. Mismo hash -> replay `201` con mismo `Booking`; hash distinto -> `409 Conflict`.
- **Metadata JSONB:** `PATCH /v1/bookings/{id}` **reemplaza** `metadata`; `PATCH /v1/bookings/{id}/status` hace **shallow-merge** de claves top-level si ambos son objetos.
- **DTOs:**
  - `CreateBookingCommand`: `{ client_id, starts_at, ends_at, items: BookingItemInput[] (non-empty), calendar_id?, event_id?, timezone?: "UTC", status?: "SCHEDULED", currency?: "CLP", notes?, metadata?: {} }`.
  - `BookingItemInput`: `{ catalog_item_id, name_snapshot, unit_price_snapshot (>=0), variant_id?, sku_snapshot?, quantity?: 1, tax_rate_bps?: 0, tax_included?: true, duration_minutes_snapshot?: 0, buffer_minutes_snapshot?: 0, metadata?: {} }`.
  - `UpdateBookingCommand`: `{ calendar_id?, event_id?, starts_at?, ends_at?, timezone?, notes?, metadata?, items? }` (si `items` presente, reemplaza líneas y recalcula totales).
  - `Booking`: `{ id, tenant_id, booking_code ("BK-YYYYMMDD-xxxxxxxx"), client_id, calendar_id?, event_id?, starts_at, ends_at, timezone, status, subtotal, tax_total, total_price, total_duration_minutes, currency, notes?, cancellation_reason?, cancelled_at?, completed_at?, metadata, created_by?, updated_by?, items: BookingItem[], created_at, updated_at, deleted_at? }`.
- **Criteria (`bookings`):** `id`, `booking_code`, `client_id`, `calendar_id`, `event_id`, `starts_at`, `ends_at`, `timezone`, `status`, `subtotal`, `tax_total`, `total_price`, `total_duration_minutes`, `currency`, `created_at`, `updated_at`, `metadata.<key>`. Orden default: `starts_at DESC`.

---

### 4.6 `content-api` (`:8086` | `/content`)
**Patrón 1 API : N Módulos Comerciales:** Antes de validar scopes RBAC, todos los endpoints (excepto `/v1/articles/preview` y callbacks QStash) verifican `TenantContext::require_feature(...)` devolviendo `403 Forbidden` con `code: "MODULE_DISABLED"` si el módulo está apagado (incluso para `tenant:admin` o `X-Api-Key`):
- **Blog** (`/v1/articles/*`, `/v1/categories/*`, `/v1/tags/*`) exige `features.blog`.
- **Mi Sitio Web** (`/v1/sections/*`) exige `features.site_sections`.
- **Galería** (`/v1/galleries/*`) exige `features.gallery` (opt-in, default `false`).
- **Deploy Hooks** (`/v1/webhooks/*`) exige `blog`, `site_sections` o `gallery`, y valida en `POST`/`PATCH` que no se suscriban eventos `article.*` sin `blog`, `section.*` sin `site_sections` ni `gallery.*` sin `gallery`.

Jerarquía RBAC: `admin` (`tenant:admin|platform:admin`) o `content:publish` habilitan todo dentro de módulos activos. Blog: `blog:publish -> blog:write (+ content:write) -> blog:read (+ content:read)`. Sections: `sections:publish -> sections:write (+ content:write) -> sections:read (+ content:read)`. Gallery: `gallery:publish -> gallery:write (+ content:write) -> gallery:read (+ content:read)`. Webhooks: `webhooks:write (+ content:publish) -> webhooks:read (+ content:read)`.

#### A. Blog (Artículos, Revisiones, Preview, Taxonomía)
| Método y Ruta | Scope | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/articles` | `blog:write` | `CreateArticleCommand` (crea en `DRAFT`, sanitiza HTML) | `201` `Api<Article>` |
| `POST /v1/articles/search` | `blog:read` | `Criteria` | `200` `Paginated<Article>` |
| `GET /v1/articles/preview?token=` | Pública (HS256) | Query: `token` (TTL 30m) | `200` `Api<Article>` |
| `GET /v1/articles/by-slug/{slug}` | `blog:read` | Header `If-None-Match?` | `200` `Api<Article>` \| `304` (ETag) |
| `GET /v1/articles/{id}` | `blog:read` | — | `200` `Api<Article>` |
| `PATCH /v1/articles/{id}` | `blog:write` (`publish` si != `DRAFT`) | `UpdateArticleCommand` | `200` `Api<Article>` |
| `DELETE /v1/articles/{id}` | `blog:publish` | — (soft delete; webhook si `PUBLISHED`) | `204` vacío |
| `PATCH /v1/articles/{id}/status` | `blog:publish` | `{ status: ArticleStatus, scheduled_for? }` | `200` `Api<Article>` |
| `GET /v1/articles/{id}/revisions` | `blog:read` | — (máx 20 retenidas) | `200` `Api<ArticleRevision[]>` |
| `POST /v1/articles/{id}/revisions/{rid}/restore` | `blog:publish` | — | `200` `Api<Article>` |
| `POST /v1/articles/{id}/preview-token` | `blog:read` | — | `200` `Api<{token,expires_at,preview_path}>` |
| `POST /v1/internal/qstash/publish` | `Upstash-Signature` | `ScheduledPublishPayload` | `200` `Api<Article>` |
| `GET /v1/categories` / `POST` / `PATCH /{id}` / `DELETE /{id}` | `blog:read` / `blog:write` | `Create`: `{ name, slug?, description?, display_order?: 0 }`; `PATCH`: `{ name?, slug?, description??, display_order? }` | `200`/`201`/`204` `ContentCategory` |
| `GET /v1/tags` / `POST` / `DELETE /{id}` | `blog:read` / `blog:publish` *(POST/DELETE exigen `content:blog:publish`, `content:publish` o `tenant:admin`)* | `Create`: `{ name, slug? }` | `200`/`201`/`204` `ContentTag` (`403` si `staff`, `409` slug duplicado) |

- `ArticleStatus`: `"DRAFT" | "SCHEDULED" | "PUBLISHED" | "ARCHIVED"` (`PUBLISHED`/`ARCHIVED` no pasan a `SCHEDULED`).
- `CreateArticleCommand`: `{ title, category_id?, slug?, excerpt?, content_json?, content_html?, cover_image_url?, author_name_snapshot?, seo?: ArticleSeo, metadata?: {}, tag_ids?: Uuid[] }`. `UpdateArticleCommand`: todos opcionales (`category_id??`, `excerpt??`, `cover_image_url??`). `ArticleSeo`: `{ meta_title?, meta_description?, canonical_url?, og_image_url?, noindex?: false }`.
- `Article`: `{ id, tenant_id, category_id, category?, tags[], slug, title, excerpt, content_json, content_html, cover_image_url, status, published_at, scheduled_for, author_id, author_name_snapshot, word_count, reading_time_minutes, seo, metadata, created_at, updated_at, deleted_at }`.
- **Criteria (`articles`):** `id`, `category_id`, `slug`, `title`, `status`, `published_at`, `scheduled_for`, `author_id`, `word_count`, `reading_time_minutes`, `created_at`, `updated_at`, `metadata.<key>`. Orden default: `updated_at DESC`.

#### B. Mi Sitio Web (`site_sections`)
| Método y Ruta | Scope / Reglas | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /v1/sections` | `sections:read` | Query `status?: DRAFT\|PUBLISHED`; `If-None-Match?` | `200` `Api<SiteSection[]>` \| `304` (solo `PUBLISHED`) |
| `POST /v1/sections` | `sections:publish` (`platform:admin` si `is_structure_locked:true`) | `CreateSectionCommand` (crea en `DRAFT`) | `201` `Api<SiteSection>` |
| `GET /v1/sections/export` | `platform:admin` (estricto) + `features.site_sections` | Query `include_content?: bool` (default `true`) | `200` `Api<SiteSectionBlueprint>` (`schema_version: 1`, `template?`, `exported_at`, `sections[]`, `settings?`) |
| `POST /v1/sections/import` | `platform:admin` (estricto) + `features.site_sections` | `ImportSectionsCommand` (`schema_version: 1`, `template?`, `mode?: CREATE_ONLY\|SYNC_SCHEMA`, `include_content?: bool`, `overwrite_existing_content?: bool` [default `false`], `skip_webhooks?: bool` [default `false`; si `true`, omite el despacho automático de Deploy Hooks para orquestación determinista], `sections[]` máx. 50, `settings?: SiteSettingsBlueprint`; `422` si versión/duplicados/esquema/URLs inválidos; hace merge seguro de defaults sin pisar valores previos del cliente salvo `overwrite_existing_content: true`) | `200` `Api<ImportSectionsResult>` (`{ created, updated, skipped, section_keys }`) |
| `GET /v1/sections/by-key/{key}` | `sections:read` | Header `If-None-Match?` (solo `PUBLISHED`, `404` si `DRAFT`) | `200` `Api<SiteSection>` \| `304` (ETag) |
| `GET /v1/sections/{id}` | `sections:read` | — | `200` `Api<SiteSection>` |
| `PATCH /v1/sections/{id}` | `sections:write`* | `UpdateSectionCommand` | `200` `Api<SiteSection>` |
| `PATCH /v1/sections/{id}/status` | `sections:publish`* | `{ status: "DRAFT" \| "PUBLISHED" }` | `200` `Api<SiteSection>` |
| `DELETE /v1/sections/{id}` | `sections:publish` (`403` si locked sin `platform:admin`) | — (soft delete) | `204` vacío |
| `GET /v1/site-settings` | `sections:read` + `features.site_sections` | Header `If-None-Match?` (si el tenant no tiene registro devuelve estado vacío `template_id: null`, `settings_schema: []`, `values: {}`) | `200` `Api<SiteSettings>` (`ETag`, `Cache-Control`) \| `304` |
| `PUT /v1/site-settings/schema` | `platform:admin` (estricto) + `features.site_sections` | `PutSiteSettingsSchemaCommand` (`template_id`, `schema_version?`, `settings_schema[]`: tipos `color\|select\|boolean\|text\|textarea\|number\|image\|url`; metadatos opcionales `group`, `default`, `placeholder`, `help_text`, `options`, `min`, `max`, `max_length` [1..=5000 en `text`/`textarea`], `media_context` [`branding\|content\|general` en `image`, default `branding`]; longitudes validadas en caracteres Unicode `chars().count()`; hace merge seguro de `default` sin pisar valores existentes) | `200` `Api<SiteSettings>` (`422` si esquema inválido) |
| `PATCH /v1/site-settings` | `sections:publish` (`tenant:admin` / `platform:admin` / `content:sections:publish`) + `features.site_sections` | `PatchSiteSettingsCommand` (`{ values: Record<string, unknown> }`: merge parcial sobre valores actuales; rechaza claves desconocidas, color no hex, opción fuera de `select`, rango `min`/`max`, `max_length` en caracteres Unicode [default `500` para `text`, `2000` para `textarea`], URLs no `https://` o esquemas peligrosos salvo `ALLOW_INSECURE_HTTP_URLS=true`; permite limpiar `image`/`url`/`text`/`textarea` con `null` o `""` → `null`; dispara Deploy Hooks `section.updated`) | `200` `Api<SiteSettings>` (`422` si validación falla) |

- `*Reglas estrictas de lock y borrador:`
  - Sin `sections:publish`, `PATCH` solo puede modificar `content` de una sección en `DRAFT` (`403` en otro caso).
  - Si `is_structure_locked == true` y no eres `platform:admin`: `403` al cambiar `fields_schema`, `section_key`, despublicar (`-> DRAFT`) o eliminar; solo `platform:admin` puede alternar `is_structure_locked`.
  - Publicar (`PUBLISHED`) o editar una sección `PUBLISHED` valida campos `required: true` de `fields_schema` (`400` si faltan) y dispara webhook `section.published`/`section.updated`.
- **`SectionFieldDefinition`:** `{ key, label, type: "text"|"textarea"|"richtext"|"image"|"url"|"email"|"phone"|"boolean"|"number"|"repeater", required?: false, placeholder?, help_text?, fields?: SectionFieldDefinition[] (solo repeater, prof. 1) }`.
- **`CreateSectionCommand`:** `{ section_key, title, description?, display_order?: 0, fields_schema?: SectionFieldDefinition[], content?: {}, is_structure_locked?: false }`. `UpdateSectionCommand`: todos opcionales (`description??`).
- **`SiteSection`:** `{ id, tenant_id, section_key, title, description, display_order, fields_schema[], content, status, is_structure_locked, published_at, updated_by, created_at, updated_at, deleted_at }`.

#### C. Galería (`galleries` & `gallery_items`)
| Método y Ruta | Scope / Reglas | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /v1/galleries` | `gallery:read` | Query `status?: DRAFT\|PUBLISHED`, `category?`, `tag?`, `featured?: bool`, `year?: YYYY`, `include_items?: bool`; `If-None-Match?` | `200` `Api<Gallery[]>` \| `304` (solo `PUBLISHED`) |
| `GET /v1/galleries/by-slug/{slug}` | `gallery:read` | Header `If-None-Match?` (solo `PUBLISHED`, `404` si `DRAFT`) | `200` `Api<Gallery>` \| `304` (ETag) |
| `GET /v1/galleries/{id}` | `gallery:read` | — (incluye `items[]` ordenados) | `200` `Api<Gallery>` |
| `POST /v1/galleries` | `gallery:write` | `CreateGalleryCommand` (crea en `DRAFT`; `event_date`, `category`, `tags` <= 20, `location`, `credit`, `is_featured`, `seo`) | `201` `Api<Gallery>` |
| `PATCH /v1/galleries/{id}` | `gallery:write` (`publish` si `PUBLISHED`) | `UpdateGalleryCommand` (`description??`, `cover_image_url??`, `event_date??`, `category??`, `tags?`, `location??`, `credit??`, `is_featured?`, `seo?`) | `200` `Api<Gallery>` |
| `PATCH /v1/galleries/{id}/status` | `gallery:publish` | `{ status: "DRAFT" \| "PUBLISHED" }` (dispara `gallery.published`/`gallery.unpublished`) | `200` `Api<Gallery>` |
| `DELETE /v1/galleries/{id}` | `gallery:publish` | — (soft delete; dispara `gallery.unpublished` si `PUBLISHED`) | `204` vacío |
| `POST /v1/galleries/{id}/items` | `gallery:write` (`publish` si `PUBLISHED`) | `CreateGalleryItemCommand` (`image_url` HTTPS <= 2048 chars; auto-portada si `cover_image_url IS NULL`) | `201` `Api<GalleryItem>` |
| `POST /v1/galleries/{id}/items/batch` | `gallery:write` (`publish` si `PUBLISHED`) | `{ items: CreateGalleryItemCommand[] }` (1..=50 ítems en 1 tx RLS; auto-portada; dispara 1 solo `gallery.updated` si `PUBLISHED`) | `201` `Api<GalleryItem[]>` |
| `PATCH /v1/galleries/{id}/items/{item_id}` | `gallery:write` (`publish` si `PUBLISHED`) | `UpdateGalleryItemCommand` (`title??`, `caption??`, `alt_text??`, `metadata?` con `credit?`/`location?`) | `200` `Api<GalleryItem>` |
| `PATCH /v1/galleries/{id}/items/reorder` | `gallery:write` (`publish` si `PUBLISHED`) | `{ item_ids: Uuid[] }` (1..=200, sin duplicados, todos de esa galería; `422` si no) | `200` `Api<GalleryItem[]>` |
| `DELETE /v1/galleries/{id}/items/{item_id}` | `gallery:write` (`publish` si `PUBLISHED`) | — (soft delete del ítem) | `204` vacío |

- **`Gallery`:** `{ id, tenant_id, slug, title, description, cover_image_url, status: "DRAFT"|"PUBLISHED", display_order, event_date: YYYY-MM-DD|null, category, tags[], location, credit, is_featured, seo: ArticleSeo, metadata, published_at, updated_by, created_at, updated_at, deleted_at, items_count, items?: GalleryItem[] }`.
- **`GalleryItem`:** `{ id, tenant_id, gallery_id, title, caption, image_url, alt_text, display_order, metadata: { credit?, location?, ... }, created_at, updated_at, deleted_at }`.
- **Auto-portada inteligente:** al agregar ítems vía `POST /items` o `POST /items/batch`, si `galleries.cover_image_url` es `NULL`, se asigna automáticamente la `image_url` del primer ítem dentro de la misma transacción RLS sin sobreescribir portadas ya definidas.
- **Webhooks:** mutar/agregar (unitario o batch)/reordenar/eliminar ítems en una galería `PUBLISHED` dispara un único `gallery.updated`; cambios en `DRAFT` nunca disparan Deploy Hooks.

#### D. Deploy Hooks (`publish_webhooks`)
| Método y Ruta | Scope | Request | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /v1/webhooks` | `webhooks:read` | — | `200` `Api<PublishWebhook[]>` |
| `POST /v1/webhooks` | `webhooks:write` | `{ name, target_url (anti-SSRF), events?: string[], is_active?: true, trigger_mode?: "DEBOUNCED", cooldown_seconds?: 300 }` | `201` `Api<PublishWebhook>` |
| `PATCH /v1/webhooks/{id}` | `webhooks:write` | `{ name?, target_url?, events?, is_active?, trigger_mode?, cooldown_seconds? }` | `200` `Api<PublishWebhook>` |
| `DELETE /v1/webhooks/{id}` | `webhooks:write` | — (soft delete) | `204` vacío |
| `POST /v1/webhooks/{id}/test` | `webhooks:write` | — (dispara `event: "webhook.test"`) | `200` `Api<WebhookTestResult>` |
| `POST /v1/webhooks/flush` | `webhooks:write` | — (claim atómico y disparo de todos los pendientes) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/webhooks/{id}/flush` | `webhooks:write` | — (claim atómico de un webhook; no-op si ya limpio) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/internal/qstash/flush-webhooks` | Firma `Upstash-Signature` | `{ tenant_id, webhook_id }` | `200` `Api<WebhookFlushSummary>` |

- **Eventos válidos:** `article.published`, `article.updated`, `article.unpublished`, `section.published`, `section.updated`, `section.unpublished`, `gallery.published`, `gallery.updated`, `gallery.unpublished` (defaults filtrados según los módulos activos del tenant).
- **Modos híbridos (`WebhookTriggerMode`):** `DEBOUNCED` (default para nuevos registros; `cooldown_seconds` `30..=3600`, default `300`; implementa *sliding debounce* diferido en el callback con techo anti-*starvation* `GREATEST(cooldown, LEAST(cooldown * 3, 1800))`, umbral anti-rebote `<= 5s` y protección anti-amplificación ante reintentos QStash; registros previos preservan `IMMEDIATE`), `MANUAL`, `IMMEDIATE`. Respuesta incluye `trigger_mode`, `cooldown_seconds`, `pending_since`, `pending_changes_count`, `last_triggered_at`, `last_status_code`. `WebhookFlushSummary = { flushed_count, results: [{ webhook_id, status_code, ok, flushed_changes }] }`.

---

### 4.7 `media-api` (`:8087` | `/media`)
Jerarquía RBAC: `admin` (`tenant:admin|platform:admin`) -> `media:delete` -> `media:write` -> `media:read`.
- **Regla de contexto `branding`:** Lectura requiere solo `media:read`. **Presign, Confirm, Update (contexto actual o destino), Delete y Restore sobre `context == "branding"` exigen `tenant:admin` o `platform:admin`** (`403` incluso con `media:write` o `media:delete`).
- **Políticas por `AssetKind` (`MediaPolicy`, SIN SVG):** Cada contexto mapea a los `AssetKind` permitidos (hoy todos aceptan únicamente `IMAGE`: `image/webp`, `image/jpeg`, `image/png`, `image/avif`; `image/svg+xml` estrictamente bloqueado; `400` si no coincide MIME/extensión). `visibility` acepta `"PUBLIC"` por defecto (`"PRIVATE"` retorna `422` mientras no exista bucket privado configurado).
- **Verificación binaria real en `POST /v1/media/confirm`:** Para activos en estado `PENDING`, `media-api` ejecuta `HEAD` en storage (R2 SigV4 / disco local) para obtener el `Content-Length` real, valida límite por archivo y cuota real excluyendo el propio `asset_id` (`413 Payload Too Large` si excede), lee como máximo los primeros `4096` bytes (`GET` con `Range: bytes=0-4095`) y valida magic bytes (`webp`, `jpeg`, `png`, `avif` incluyendo contenedor ISOBMFF `ftypavif`/`ftypavis`). Ante rechazo, elimina inmediatamente el objeto en storage y el registro `PENDING` (`413`/`422`); en éxito, persiste el `size_bytes` real verificado y marca `READY`.
- **Cuotas y Errores:** Default `500 MiB` por tenant y `5 MiB` por archivo. Exceder cuota o tamaño máximo en `presign` retorna **`422`** (`size_bytes <= 0` -> `400`); exceder tamaño/cuota real en `confirm` o `DefaultBodyLimit` en HTTP retorna **`413`**.

| Método y Ruta | Scope / Regla | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/media/presign` | `media:write` (+ admin si `branding`) | `{ file_name, mime_type, size_bytes, context?: "general", visibility?: "PUBLIC" }` | `200` `Api<PresignedUpload>` |
| `POST /v1/media/confirm` | `media:write` (+ admin si `branding`) | `{ asset_id, alt_text? (<=255), width?, height?, metadata? (<=16KiB) }` | `200` `Api<MediaAsset>` (`413` cuota/tamaño real, `422` ausente/spoofing) |
| `GET /v1/media` | `media:read` | Query: `context?, page?: 1, page_size?: 24 (1..=100)` | `200` `Paginated<MediaAsset>` |
| `POST /v1/media/search` | `media:read` | `Criteria` | `200` `Paginated<MediaAsset>` |
| `GET /v1/media/quota` | `media:read` | — | `200` `Api<TenantQuotaUsage>` |
| `GET /v1/media/{id}` | `media:read` | — | `200` `Api<MediaAsset>` |
| `PATCH /v1/media/{id}` | `media:write` (+ admin si `branding`) | `{ alt_text??, context?, metadata? }` | `200` `Api<MediaAsset>` |
| `DELETE /v1/media/{id}` | `media:delete` (+ admin si `branding`) | Query: `permanent?: false` (`true` borra objeto + DB) | `204` vacío |
| `POST /v1/media/{id}/restore` | `media:delete` (+ admin si `branding`) | — | `200` `Api<MediaAsset>` |
| `PUT /v1/media/local/{tid}/{ctx}/{file}` | Dev local (`ALLOW_LOCAL_MEDIA_STORAGE=true`, firma HMAC `?exp=&sig=`) | Bytes crudos | `200` vacío |
| `GET /v1/media/local/{tid}/{ctx}/{file}` | Dev local (pública) | — (`Cache-Control: public, max-age=3600`) | `200` bytes imagen |

- **Enums y DTOs:** `MediaContext`: `"general"|"branding"|"catalog"|"content"|"avatars"`. `AssetKind`: `"IMAGE"|"DOCUMENT"|"AUDIO"|"VIDEO"`. `MediaVisibility`: `"PUBLIC"|"PRIVATE"`. `MediaStatus`: `"PENDING"|"READY"`.
  - `PresignedUpload`: `{ asset_id, storage_provider, context, asset_kind, visibility, storage_key, upload_url, public_url, expires_in_secs }`.
  - `MediaAsset`: `{ id, tenant_id, storage_provider, context, asset_kind, visibility, status, file_name, storage_key, public_url, mime_type, size_bytes, width, height, alt_text, metadata, uploaded_by, created_at, updated_at, deleted_at }`.
  - `TenantQuotaUsage`: `{ used_bytes, max_bytes, available_bytes, max_file_size_bytes, asset_count, usage_percent }`.
- **Criteria (`media_assets`):** `id`, `context`, `asset_kind`, `visibility`, `status`, `storage_provider`, `file_name`, `mime_type`, `size_bytes`, `alt_text`, `uploaded_by`, `created_at`, `updated_at`, `metadata.<key>`. Orden default: `created_at DESC`.

---

### 4.8 `telemetry-api` (`:8085` | `/telemetry`)
Append-only (sin `PATCH`/`DELETE`). Scopes estrictos: `tel_write` = `telemetry:write|tenant:admin|platform:admin`; `tel_read` = `telemetry:read|tenant:admin|platform:admin` (`telemetry:write` y `tenant:member` **NO** otorgan lectura).

| Método y Ruta | Scope | Request / Query | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/events` | `tel_write` | `IngestEventCommand` (Header `X-Request-Id?` fallback) | `201` `Api<TelemetryEvent>` |
| `POST /v1/events/batch` | `tel_write` | `{ events: IngestEventCommand[] }` (1..=100, transacción única) | `201` `Api<{ accepted: number }>` |
| `POST /v1/events/search` | `tel_read` | `Criteria` | `200` `Paginated<TelemetryEvent>` |
| `GET /v1/clients/{client_id}/timeline` | `tel_read` | Query: `page?: 1, limit?: 20 (1..=100), kind?: TRACKING\|AUDIT` | `200` `Paginated<TelemetryEvent>` |
| `POST /v1/metrics/summary` | `tel_read` | `{ from: DateTime, to: DateTime, kind?, source?, top_limit?: 20 (1..=100) }` | `200` `Api<EventMetrics>` |

- **DTOs:**
  - `EventKind`: `"TRACKING" | "AUDIT"`.
  - `IngestEventCommand`: `{ kind, event_name (<=120, lowercase "ns.action"), source?: "web" (<=50), client_id?, actor_id? (fallback JWT user_id), anonymous_id? (<=128), session_id? (<=128), resource_type? (<=64), resource_id?, request_id? (<=128, fallback X-Request-Id), properties?: {}, context?: {}, occurred_at?: now }`.
  - `TelemetryEvent`: `{ id, tenant_id, kind, event_name, source, client_id, actor_id, anonymous_id, session_id, resource_type, resource_id, request_id, properties, context, occurred_at, received_at }`.
  - `EventMetrics`: `{ from, to, total_events, unique_clients, unique_sessions, by_event_name: [{ event_name, count }] }`.
- **Criteria (`telemetry_events`):** `id`, `kind`, `event_name`, `source`, `client_id`, `actor_id`, `anonymous_id`, `session_id`, `resource_type`, `resource_id`, `request_id`, `occurred_at`, `received_at`, `properties.<k1>...` y `context.<k1>...` (máx 5 niveles). Orden default: `occurred_at DESC, received_at DESC`.

---

### 4.9 `billing-api` (`:8088` | `/billing`)
Servicio multi-moneda (`CLP`, `USD`, `ARS`, etc., unidad mínima `BIGINT` + `minor_unit_decimals` vía `ikeda_core::money`) y multi-pasarela (`PaymentGatewayPort`: `MERCADOPAGO`, `MANUAL`, listo para `TRANSBANK`, `KHIPU`, `PAYPAL`, `STRIPE`). Protegido por `require_feature_layer("billing")` en `/v1/*` excepto `POST /v1/webhooks/gateways/{provider}` (validación HMAC-SHA256 + deduplicación `(provider, provider_event_id)`). Scopes: `billing:read`, `billing:write`, `billing:refund`, `billing:gateways:write`; mutaciones de `platform_subscriptions` restringidas estrictamente a `platform:admin`.

| Método y Ruta | Scope | Request / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `POST /v1/gateways` | `billing:gateways:write` / `tenant:admin` | `CreateGatewayCommand` (secretos jamás devueltos; `is_default` atómico bajo RLS y monedas normalizadas vía `ikeda_core::money`) | `201` `Api<PaymentGatewayPublicView>` |
| `GET /v1/gateways` | `billing:read` | — | `200` `Api<PaymentGatewayPublicView[]>` |
| `PATCH /v1/gateways/{id}` | `billing:gateways:write` / `tenant:admin` | `UpdateGatewayCommand` (rotación segura preservando secretos no enviados) | `200` `Api<PaymentGatewayPublicView>` |
| `DELETE /v1/gateways/{id}` | `billing:gateways:write` / `tenant:admin` | — | `204` vacío |
| `GET/POST /v1/platform/gateways` · `PATCH/DELETE /v1/platform/gateways/{id}` | `platform:admin` | Gestión de pasarelas del tenant colector de plataforma (`CreateGatewayCommand` / `UpdateGatewayCommand`, exento de `features.billing`) | `200`/`201`/`204` `Api<PaymentGatewayPublicView>` |
| `POST /v1/plans` · `GET /v1/plans` | `billing:write` / `billing:read` | `CreatePlanCommand` | `201`/`200` `Api<SubscriptionPlan>` |
| `PATCH /v1/plans/{id}` · `DELETE /v1/plans/{id}` | `billing:write` | `UpdatePlanCommand` | `200`/`204` |
| `POST /v1/subscriptions` | `billing:write` | `CreateSubscriptionCommand` (`discount_amount_snapshot?`, `applied_offer_id?`, `Idempotency-Key?`) | `201` `Api<Subscription>` |
| `GET /v1/subscriptions/{id}` · `POST /v1/subscriptions/search` | `billing:read` | `Criteria` | `200` `Api` / `Paginated<Subscription>` |
| `POST /v1/subscriptions/{id}/pause\|resume\|cancel` | `billing:write` | `CancelSubscriptionCommand` (en `cancel`) | `200` `Api<Subscription>` |
| `POST /v1/subscriptions/process-due` | `billing:write` | `{ as_of? }` (`ACTIVE` -> `PAST_DUE` -> `EXPIRED`, emite `notifications[]` para BFF -> futura `email-api`) | `200` `Api<ProcessDueResult>` |
| `GET /v1/subscriptions/expiring-soon?within_days=7` | `billing:read` | `within_days` (`1..=90`, default `7`) | `200` `Api<SubscriptionLifecycleEvent[]>` |
| `GET /v1/platform-subscription` | `tenant:admin` / `platform:admin` (exento de `features.billing`) | — | `200` `Api<PlatformSubscription>` (incluye `billing_mode: INVOICE\|AUTO_RECURRING` y `external_subscription_status`) |
| `GET /v1/platform-subscription/invoices` · `GET /v1/platform-subscription/gateways` | `tenant:admin` / `platform:admin` (exento de `features.billing`) | Facturas SaaS propias del tenant y pasarelas online disponibles (excluye `MANUAL`, incluye `supports_auto_recurring`) | `200` `Api<Invoice[]>` / `Api<PlatformCheckoutGatewayOption[]>` |
| `POST /v1/platform-subscription/checkout` | `tenant:admin` / `platform:admin` (exento de `features.billing`) | `SelfServicePlatformCheckoutCommand` (`Idempotency-Key?`); estrictamente acotado a `ctx.tenant_id`, rechaza `MANUAL` (`422`) para impedir auto-activación sin webhook verificado | `201` `Api<PlatformSubscriptionCheckoutResult>` |
| `POST /v1/platform-subscription/recurring` | `tenant:admin` / `platform:admin` (exento de `features.billing`) | `SelfServicePlatformRecurringCommand` (`provider?`, `environment?`, `payer_email?`, `back_url?`, `Idempotency-Key?` con replay y `409` ante payload distinto); exige pasarela online con `supports_auto_recurring=true` y devuelve `checkout_url` de autorización | `201` `Api<PlatformRecurringSetupResult>` |
| `DELETE /v1/platform-subscription/recurring` | `tenant:admin` / `platform:admin` (exento de `features.billing`) | Cancela el débito automático en la pasarela y retorna el plan a `billing_mode: INVOICE` conservando intactos los días ya pagados del periodo vigente | `200` `Api<PlatformSubscription>` |
| `GET /v1/platform-subscriptions` · `GET /v1/platform-subscriptions/invoices` | `platform:admin` | Vista consolidada global de suscripciones SaaS (vía función `SECURITY DEFINER` `list_all_platform_subscriptions()`) y facturas SaaS del colector (`?platform_subscription_id=&limit=`) | `200` `Api<PlatformSubscription[]>` / `Api<Invoice[]>` |
| `GET /v1/platform-subscriptions/tenant/{tenant_id}` | `platform:admin` | — | `200` `Api<PlatformSubscription>` |
| `GET /v1/platform-subscriptions/gateways` | `platform:admin` | — | `200` `Api<PlatformCheckoutGatewayOption[]>` (pasarelas dinámicas activas y registradas en `PaymentGatewayRegistry` con `supports_auto_recurring` + `MANUAL`) |
| `POST /v1/platform-subscriptions` · `PATCH /v1/platform-subscriptions/{id}` | `platform:admin` | `CreatePlatformSubscriptionCommand` / `UpdatePlatformSubscriptionCommand` (dispara webhooks firmados `platform.subscription.*` al cambiar estado) | `201`/`200` `Api<PlatformSubscription>` |
| `POST /v1/platform-subscriptions/process-due` | `platform:admin` | `ProcessDuePlatformSubscriptionsCommand` (`{ grace_period_days?: 3 }` `0..=30`); idempotente y no destructivo: pasa `ACTIVE`/`TRIALING` vencidos -> `PAST_DUE` (o `SUSPENDED` si `grace_period_days == 0`) y `PAST_DUE` con gracia vencida -> `SUSPENDED`, omitiendo siempre el tenant colector/llamante y disparando webhooks firmados (`X-Ikeda-Signature`) hacia `platform_billing_webhooks` y `BILLING_OUTBOUND_WEBHOOK_URL` | `200` `Api<ProcessDuePlatformSubscriptionsResult>` |
| `POST /v1/platform-subscriptions/{id}/checkout` | `platform:admin` | `CreatePlatformSubscriptionCheckoutCommand` (`target_tenant_id?`, `provider?`, `environment?`, `payer_email?`, `payment_method_type?`, `discount_amount_snapshot?`, `applied_offer_id?`, `Idempotency-Key?`); genera `Invoice` inmutable + `PaymentTransaction` (`checkout_url` en pasarelas externas o liquidación inmediata en `MANUAL` que activa/extiende `current_period_end` sin perder días vigentes, limpia `grace_period_ends_at` y dispara `platform.subscription.reactivated` con `site_action: "activate"` si venía suspendida/en mora) | `201` `Api<PlatformSubscriptionCheckoutResult>` |
| `POST /v1/platform-subscriptions/{id}/recurring` | `platform:admin` | `SetupPlatformRecurringCommand` (`target_tenant_id?`, `provider?`, `environment?`, `payer_email?`, `back_url?`, `Idempotency-Key?` con replay y `409` ante payload distinto); inicia la suscripción recurrente en la pasarela online compatible (`supports_auto_recurring=true`) y devuelve `checkout_url` de autorización | `201` `Api<PlatformRecurringSetupResult>` |
| `DELETE /v1/platform-subscriptions/{id}/recurring` | `platform:admin` | Query opcional `?target_tenant_id=<uuid>`; cancela el débito automático en la pasarela y retorna la suscripción a `billing_mode: INVOICE` sin perder los días pagados | `200` `Api<PlatformSubscription>` |
| `GET/POST /v1/platform/tenants/{tenant_id}/billing-webhooks` | `platform:admin` | `CreatePlatformBillingWebhookCommand` (anti-SSRF + firma HMAC-SHA256 `X-Ikeda-Signature`, secreto redactado) | `200`/`201` `Api<PlatformBillingWebhookPublicView>` |
| `PATCH/DELETE /v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}` | `platform:admin` | `UpdatePlatformBillingWebhookCommand` | `200`/`204` |
| `POST /v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}/test` | `platform:admin` | Envía payload de prueba firmado (`X-Ikeda-Event`, `X-Ikeda-Timestamp`, `X-Ikeda-Signature`) | `200` `Api<PlatformBillingWebhookTestResult>` |
| `GET /v1/billing/summary` | `billing:read` | Query opcional `?month=YYYY-MM` (`422` si es inválido; default mes UTC actual); agrega KPIs financieros multi-moneda excluyendo estrictamente facturas SaaS (`platform_subscription_id IS NULL`): `collected_in_period`, `pending_amount`, `overdue_amount` (saldo pendiente real vencido), conteos por estado (`OPEN`/`PARTIALLY_PAID`/`PAID`/vencidas) y suscripciones activas/en mora | `200` `Api<BillingSummary>` |
| `POST /v1/invoices` | `billing:write` | `CreateInvoiceCommand` (`booking_id?`, `items[].discount_amount_snapshot?`, `items[].applied_offer_id?`, `Idempotency-Key?`) | `201` `Api<Invoice>` |
| `GET /v1/invoices/{id}` · `POST /v1/invoices/search` | `billing:read` | `Criteria` (soporta `booking_id`, `status: PARTIALLY_PAID`, etc.) | `200` `Api` / `Paginated<Invoice>` |
| `GET /v1/invoices/{id}/payments` | `billing:read` | Lista cronológica de transacciones/abonos (`PaymentTransaction[]`, con `payment_source` y `reference`) asociados a la factura | `200` `Api<PaymentTransaction[]>` |
| `POST /v1/invoices/{id}/void` | `billing:write` | Anula facturas `DRAFT`/`OPEN` sin abonos (`409` si `amount_paid > 0` o estado `PARTIALLY_PAID`/`PAID`) | `200` `Api<Invoice>` |
| `POST /v1/invoices/{id}/checkout` | `billing:write` | `CreateCheckoutCommand` (`amount?` para abonos parciales `1..=amount_due`, `payment_source?: GATEWAY\|MANUAL\|VOUCHER\|GIFTCARD\|CREDIT`, `reference?`, `payment_method_type?`, `Idempotency-Key?`); serializado con `SELECT ... FOR UPDATE`, soporta `OPEN -> PARTIALLY_PAID -> PAID` y mantiene `metadata.checkout_url`/`checkout_amount` sincronizados (se limpian al liquidar un pago) | `201` `Api<PaymentTransaction>` |
| `POST /v1/payments/{id}/refund` | `billing:refund` | `RefundPaymentCommand` (`Idempotency-Key?`); recalcula `amount_refunded` sumando reembolsos aprobados de todas las transacciones de la factura | `201` `Api<PaymentRefund>` |
| `POST /v1/webhooks/gateways/{provider}` | Pública (HMAC `x-signature` + `x-request-id`) | Payload crudo del proveedor + query opcionales `?tenant_id=<uuid>&invoice_id=<uuid>`; verifica primero firma HMAC y deduplica `(provider, provider_event_id)` de forma idempotente, luego valida correspondencia estricta del identificador externo contra `invoices`/`platform_subscriptions` antes de mutar estado: soporta pagos únicos (`payment`), estado de suscripciones recurrentes (`subscription_preapproval`: `authorized` activa `AUTO_RECURRING` y reactiva si venía suspendida; `paused`/`cancelled` pasa a `PAST_DUE` o revierte a `INVOICE` de forma no destructiva) y cobros recurrentes autorizados (`subscription_authorized_payment`: `APPROVED` crea factura inmutable `PAID` + `payment_transaction` `APPROVED` en el tenant colector y extiende `current_period_end` desde `max(current_period_end, paid_at)`; `REJECTED`/`CANCELED` pasa a `PAST_DUE` con ventana de gracia) | `200` `Api<WebhookAckResponse>` |


---

### 4.10 `notifications-api` (`:8089` | `/notifications`)
Servicio 100% agnóstico de notificaciones (v1: canal `EMAIL` detrás de `EmailProviderPort` con adaptadores intercambiables `RESEND`, `POSTMARK` y `SMTP` con `ALLOW_INSECURE_SMTP=false` por defecto), cifrado AES-256-GCM en reposo de credenciales (`credentials_encrypted` + `credentials_hint` redactado, jamás expuesto en respuestas ni logs), plantillas reutilizables con interpolación `{{variable}}` escapada contra XSS, idempotencia (`Idempotency-Key`) y aislamiento estricto PostgreSQL RLS (`ikeda_app` `NOBYPASSRLS`) en todas las tablas (`email_provider_configs`, `email_templates`, `email_deliveries`, `notification_idempotency_keys`).

- **Rutas de Tenant (`/v1/email/*`, `/v1/templates/*`, `/v1/deliveries/*`):** protegidas por `require_feature_layer("notifications")` (`403 MODULE_DISABLED`) y scopes `notifications:read`, `notifications:send`, `notifications:config:write` (o `tenant:admin` / `platform:admin`).
- **Rutas de Plataforma (`/v1/platform/email/*`, `/v1/platform/deliveries/*`):** exentas de `features.notifications`, restringidas estrictamente a `platform:admin` y aisladas por RLS sobre `ctx.tenant_id` (con fallback opcional a variables de entorno `PLATFORM_EMAIL_PROVIDER`, `PLATFORM_EMAIL_FROM`, `RESEND_API_KEY` / `POSTMARK_SERVER_TOKEN` / `SMTP_*`).
- **Orquestación en `portal/bff`:** `NotificationsApiSubscriptionHook` conecta `SubscriptionNotificationHook` a `POST /v1/platform/email/send` de forma 100% no bloqueante con `Idempotency-Key` determinístico por suscripción/día para avisos de próximo vencimiento (`POST /api/platform/billing/notify-expiring`), mora (`PAST_DUE`) y suspensión (`SUSPENDED`).

| Método y Ruta | Scope | Request / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /health` | Pública | — | `200` `Api<HealthStatus>` |
| `GET /v1/email/config` | `notifications:read` | — | `200` `Api<EmailProviderConfigPublicView \| null>` |
| `PUT /v1/email/config` | `notifications:config:write` / `tenant:admin` | `UpsertEmailProviderConfigCommand` (cifra credenciales AES-256-GCM; preserva secreto previo si no se reenvía para el mismo proveedor; rechaza `SMTP` `NONE` salvo `ALLOW_INSECURE_SMTP=true`) | `200` `Api<EmailProviderConfigPublicView>` |
| `DELETE /v1/email/config` | `notifications:config:write` / `tenant:admin` | — | `204` vacío |
| `POST /v1/email/send` | `notifications:send` | `SendEmailCommand` + `Idempotency-Key?` (`to`, `cc?`, `bcc?`, `reply_to?`, `subject`+`html`/`text` o `template_key`+`variables`, `metadata?`) | `201` `Api<EmailDelivery>` |
| `POST /v1/email/test` | `notifications:config:write` / `tenant:admin` | `{ to }` | `201` `Api<EmailDelivery>` |
| `GET /v1/templates` | `notifications:read` | — | `200` `Api<ResolvedEmailTemplate[]>` (catálogo resuelto 2 niveles: 5 plantillas del sistema `auth.customer.welcome`, `auth.customer.verify_email`, `auth.customer.login_otp`, `auth.customer.reset_password`, `billing.receipt` con `is_system`, `is_customized`, `required_variables`, `optional_variables`, `sample_variables`, `channel`, `editor_mode`, `design_json` + plantillas propias del tenant) |
| `PUT /v1/templates/{template_key}` | `notifications:write` / `notifications:config:write` / `tenant:admin` | `UpsertEmailTemplateCommand` (`name?`, `subject`, `html_body`, `text_body?`, `editor_mode?`, `design_json?`, `is_active?`, `metadata?`; sanitiza `html_body` con `ammonia` preservando `href="{{var}}"`, valida `required_variables` tras sanitizar y rechaza `422` si faltan o si `template_key` es `"preview"`) | `200` `Api<ResolvedEmailTemplate>` |
| `DELETE /v1/templates/{template_key}` | `notifications:write` / `notifications:config:write` / `tenant:admin` | — (restaura a defecto de plataforma si es plantilla del sistema; soft-delete si es plantilla propia) | `204` vacío |
| `POST /v1/templates/preview` | `notifications:read` | `PreviewEmailTemplateCommand` (`template_key?`, `subject?`, `html_body?`, `text_body?`, `variables?`; sanitiza y renderiza en Rust sin enviar correo) | `200` `Api<TemplatePreviewResult>` (`{ subject, body_html, body_text }`) |
| `POST /v1/deliveries/search` · `GET /v1/deliveries/{id}` | `notifications:read` | `Criteria` (`id`, `provider`, `status`, `from_email`, `to_emails`, `subject`, `template_key`, `idempotency_key`, `created_at`, `sent_at`, `metadata.<key>`) | `200` `Paginated<EmailDelivery>` / `Api<EmailDelivery>` |
| `GET/PUT/DELETE /v1/platform/email/config` | `platform:admin` (RLS `ctx.tenant_id`, exento de `features.notifications`) | `UpsertEmailProviderConfigCommand` (secretos cifrados y redactados) | `200`/`204` `Api<EmailProviderConfigPublicView \| null>` |
| `POST /v1/platform/email/send` · `POST /v1/platform/email/test` | `platform:admin` (RLS `ctx.tenant_id`) | `SendEmailCommand` (`target_tenant_id?`, `Idempotency-Key?`) / `{ to }` | `201` `Api<EmailDelivery>` |
| `POST /v1/platform/deliveries/search` | `platform:admin` (RLS `ctx.tenant_id`) | `Criteria` (soporta `target_tenant_id`, `status`, `provider`, `created_at`, `metadata.<key>`) | `200` `Paginated<EmailDelivery>` |


---

### 4.11 `offers-api` (`:8090` | `/offers`)
Microservicio multi-tenant 100% desacoplado de **Promociones y Cupones** con soporte v1 para **Happy Hour / horarios por día** (`conditions_version = 1`, `conditions JSONB` validado con `deny_unknown_fields` y tope `8 KiB`, conversión DST-safe `UTC -> chrono_tz::Tz`, intervalos semiabiertos `[start, end)` permitiendo `"24:00"` como `end` y sin solapamiento por día), distribución entera determinista por línea (Hamilton, `i128` sin floats), alcance por UUID opaco (`ALL` | `CATEGORY` | `ITEM` | `VARIANT`), política de acumulación (`is_stackable`: máximo 1 promoción + 1 cupón si ambos son acumulables), bloqueo transaccional deadlock-free (`SELECT ... FOR UPDATE ORDER BY id ASC`) y PostgreSQL RLS (`offers_db`, rol `ikeda_app` `NOBYPASSRLS`).

- **Feature Flag Comercial:** `require_feature_layer("offers")` en todas las rutas `/v1/offers/*` y `/v1/webhooks*` (`403 MODULE_DISABLED`, módulo opt-in `false` por defecto). El callback interno `POST /v1/internal/qstash/flush-webhooks` queda fuera del feature layer y se autentica exclusivamente mediante firma `Upstash-Signature`.
- **Scopes RBAC:** `offers:read` (lectura, búsqueda, simulación y `/active`), `offers:redeem` (canje y reversión), `offers:write` (CRUD, implica `redeem` y `read`), `offers:webhooks:read` (listar Deploy Hooks de ofertas), `offers:webhooks:write` (CRUD, test y flush de Deploy Hooks; ni `offers:write` ni `offers:redeem` otorgan acceso a Deploy Hooks).
- **Deploy Hooks selectivos (`offer_webhooks`):** Modos híbridos `IMMEDIATE` | `DEBOUNCED` (sliding debounce con Upstash QStash o timer en memoria) | `MANUAL`, anti-SSRF (`validate_webhook_target_url`) y eventos `offer.created`, `offer.updated`, `offer.deleted`. Solo se disparan o marcan pendientes cuando la mutación involucra una **promoción pública** (`offer_type = PROMOTION` y `is_public = true` antes o después del cambio); los cupones (`COUPON`) y promociones privadas jamás disparan despliegues.
- **Seguridad `max_redemptions_per_client`:** si una oferta define tope por cliente y la solicitud no envía `client_id`, la oferta NO es elegible (`coupon_status = CLIENT_REQUIRED` en `/evaluate`, `422` en `/redeem`).
- **Seguridad `schedule_at` en `/redeem`:** `starts_at`/`ends_at`/`is_active` se evalúan siempre contra `Utc::now()` del servidor; `schedule_at` opcional (para reservas futuras pagadas hoy) solo se acepta en la ventana `[server_now - 5m, server_now + 365d]` (`422` fuera de rango).
- **Protección anti-desfase de precio en `/redeem`:** `expected_discount_total?` y `expected_final_total?` (`>= 0`, opcionales y 100% retrocompatibles). Se validan dentro de la transacción `FOR UPDATE` inmediatamente tras re-evaluar y antes de consumir cupo; si difieren (ej. promoción expiró o fue borrada segundos antes del pago), se aborta la transacción y se responde `409 Conflict` con `code: "OFFER_PRICE_CHANGED"` y `data: { expected_discount_total, actual_discount_total, expected_final_total, actual_final_total, subtotal, currency }`.

| Método y Ruta | Scope | Request / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /health` | Pública | — | `200` `Api<HealthStatus>` |
| `POST /v1/offers` | `offers:write` | `CreateOfferCommand` (`offer_type`: `PROMOTION`\|`COUPON`, `code?` normalizado mayúsculas, `discount_type`: `PERCENTAGE_BPS` `1..=10000` con `max_discount_amount?` \| `FIXED_AMOUNT`, `currency`, `starts_at`, `ends_at?`, `min_subtotal_amount`, `max_redemptions?`, `max_redemptions_per_client?`, `conditions: { schedule?: { timezone, windows: [{ days: [1..=7], start, end }] } }`, `priority`, `is_stackable`, `is_public` [siempre `false` en `COUPON`], `is_active`, `targets[]`) | `201` `Api<Offer>` |
| `GET /v1/offers/{id}` | `offers:read` | — | `200` `Api<Offer>` |
| `PATCH /v1/offers/{id}` | `offers:write` | `UpdateOfferCommand` (campos nullable con doble-opción; `targets?` reemplaza alcances si se envía) | `200` `Api<Offer>` |
| `DELETE /v1/offers/{id}` | `offers:write` | Soft delete (`deleted_at = NOW(), is_active = false`) | `204` vacío |
| `POST /v1/offers/search` | `offers:read` | `Criteria` (`id`, `offer_type`, `code`, `name`, `discount_type`, `discount_value`, `currency`, `starts_at`, `ends_at`, `priority`, `is_stackable`, `is_public`, `is_active`, `created_at`, `updated_at`, `metadata.<key>`) | `200` `Paginated<Offer>` |
| `GET /v1/offers/active` | `offers:read` | Header opcional `If-None-Match`; devuelve únicamente promociones automáticas públicas vigentes (`PROMOTION` + `is_public = true` + `is_active = true`) con `conditions.schedule`, `ETag` SHA-256 y `Cache-Control: private, max-age=60` (jamás expone cupones privados ni contadores) | `200` `Api<PublicActiveOffer[]>` / `304 Not Modified` |
| `POST /v1/offers/evaluate` | `offers:read` | `{ lines: [{ item_id, variant_id?, category_id?, unit_price, quantity, currency }], coupon_code?, client_id?, at?, schedule_at? }` (valida moneda única; cotización pura sin escrituras; devuelve `discount_amount` y `applied_offer_id` por línea listos para `billing-api` + `coupon_status`) | `200` `Api<OfferEvaluationResult>` |
| `POST /v1/offers/redeem` | `offers:redeem` | Header obligatorio `Idempotency-Key` (`1..=255` chars; replay idempotente si `request_hash` coincide, `409 Conflict` si difiere); `{ lines, coupon_code?, client_id?, reference_type: INVOICE\|BOOKING\|SUBSCRIPTION\|ORDER, reference_id?, schedule_at?, expected_discount_total?, expected_final_total?, metadata? }` (`409 OFFER_PRICE_CHANGED` si cambia el descuento/total antes del pago) | `200` `Api<{ replayed, redemptions: OfferRedemption[] }>` |
| `POST /v1/offers/redemptions/{id}/reverse` | `offers:redeem` | Marca el canje como `REVERSED` (`reversed_at = NOW()`) liberando cupo sin borrar historial (`409` si ya fue revertido) | `200` `Api<OfferRedemption>` |
| `GET /v1/offers/{id}/redemptions` | `offers:read` | Query `?page=1&limit=20` | `200` `Paginated<OfferRedemption>` |
| `GET /v1/webhooks` | `offers:webhooks:read` | Lista los Deploy Hooks SSG configurados para promociones públicas del tenant | `200` `Api<OfferWebhook[]>` |
| `POST /v1/webhooks` | `offers:webhooks:write` | `{ name, target_url (https público anti-SSRF), events?: [offer.created\|offer.updated\|offer.deleted], is_active?, trigger_mode?: IMMEDIATE\|DEBOUNCED\|MANUAL, cooldown_seconds?: 30..=3600 }` | `201` `Api<OfferWebhook>` |
| `PATCH /v1/webhooks/{id}` | `offers:webhooks:write` | Actualización parcial de `name`, `target_url`, `events`, `is_active`, `trigger_mode`, `cooldown_seconds` | `200` `Api<OfferWebhook>` |
| `DELETE /v1/webhooks/{id}` | `offers:webhooks:write` | Soft delete del Deploy Hook | `204` vacío |
| `POST /v1/webhooks/{id}/test` | `offers:webhooks:write` | Envía payload de prueba `webhook.test` (`service: "offers"`) y registra `last_status_code` | `200` `Api<WebhookTestResult>` |
| `POST /v1/webhooks/flush` | `offers:webhooks:write` | Publica atómicamente todos los Deploy Hooks con cambios pendientes (`FOR UPDATE`) | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/webhooks/{id}/flush` | `offers:webhooks:write` | Publica atómicamente un Deploy Hook específico si tiene cambios pendientes | `200` `Api<WebhookFlushSummary>` |
| `POST /v1/internal/qstash/flush-webhooks` | `Upstash-Signature` | Callback interno firmado por Upstash QStash (fuera de `require_feature_layer`); evalúa sliding debounce y dispara o difiere | `200` `Api<WebhookFlushSummary>` |

---

### 4.12 Inventory API (`:8091` · `/inventory` · `inventory_db` · Feature `inventory`, opt-in `default: false`)

Microservicio de control de inventario multi-bodega 100% agnóstico del catálogo (referencia `catalog_item_id` y `variant_id` como UUIDs opacos). Toda mutación usa enteros exactos `BIGINT`, `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` (`ORDER BY id ASC` en transferencias para evitar *deadlocks*), expiración perezosa atómica de reservas vencidas (`expires_at <= NOW()`), Kardex estrictamente *append-only* (trigger SQL `BEFORE UPDATE OR DELETE`) e idempotencia obligatoria mediante header `Idempotency-Key`.

| Método y Ruta | Scope | Request / Headers | Response (`2xx`) |
| :--- | :--- | :--- | :--- |
| `GET /health` · `GET /ready` | Pública | Probes liveness y readiness (`SELECT 1` con timeout 2s; fuera de `require_feature_layer`) | `200` `Api<HealthStatus>` (`503` si DB degradada) |
| `GET /v1/warehouses` | `inventory:read` | Lista las bodegas activas/inactivas (no eliminadas) del tenant | `200` `Api<Warehouse[]>` |
| `POST /v1/warehouses` | `inventory:manage` | `{ name, code (A-Z0-9_-), is_default?, is_active?, metadata? }` | `201` `Api<Warehouse>` |
| `PATCH /v1/warehouses/{id}` | `inventory:manage` | Actualización parcial de `name`, `code`, `is_default`, `is_active`, `metadata` | `200` `Api<Warehouse>` |
| `DELETE /v1/warehouses/{id}` | `inventory:manage` | Soft delete (`409 Conflict` si posee stock no nulo o reservas activas) | `204` vacío |
| `GET /v1/stock` | `inventory:read` | Query `?warehouse_id=&catalog_item_id=&variant_id=&low_stock_only=&out_of_stock_only=&page=1&limit=20` | `200` `Paginated<StockLevel>` |
| `POST /v1/stock/search` | `inventory:read` | `Criteria` (`id`, `warehouse_id`, `catalog_item_id`, `variant_id`, `on_hand`, `reserved`, `reorder_point`, `allow_backorder`, `updated_at`) + filtros opcionales `warehouse_id`, `catalog_item_id`, `variant_id`, `low_stock_only`, `out_of_stock_only` | `200` `Paginated<StockLevel>` |
| `POST /v1/stock/batch` | `inventory:read` | `{ warehouse_id?, items: [{ catalog_item_id, variant_id? }] }` (1..=200 ítems); consulta de disponibilidad en vivo para tiendas Astro/BFF | `200` `Api<StockBatchItemResult[]>` |
| `GET /v1/stock/summary` | `inventory:read` | Query opcional `?warehouse_id=`; KPIs `{ tracked_items, low_stock_count, out_of_stock_count, total_reserved_units }` | `200` `Api<StockSummary>` |
| `PATCH /v1/stock/{id}/settings` | `inventory:manage` | `{ reorder_point? (>=0), allow_backorder? }` (`409` al desactivar `allow_backorder` si `on_hand < reserved`) | `200` `Api<StockLevel>` |
| `POST /v1/movements` | `inventory:write` (`IN`/`OUT`) · `inventory:manage` (`ADJUSTMENT`) | Header obligatorio `Idempotency-Key` (`1..=255`); `{ warehouse_id, catalog_item_id, variant_id?, movement_type: IN\|OUT\|ADJUSTMENT, quantity, reason?, reference_type?, reference_id? }` (`409` si saldo insuficiente o si `Idempotency-Key` se reutiliza con payload distinto) | `201` (o `200` replay) `Api<StockMovement>` |
| `POST /v1/movements/transfer` | `inventory:manage` | Header obligatorio `Idempotency-Key` (`1..=250`, claves internas `<key>:out`/`<key>:in` con replay idempotente); `{ from_warehouse_id, to_warehouse_id, catalog_item_id, variant_id?, quantity (>0), reason?, reference_type?, reference_id? }` (`409` si saldo insuficiente o si `Idempotency-Key` se reutiliza con payload distinto) | `201` (o `200` replay) `Api<TransferMovementsResult>` |
| `GET /v1/movements` | `inventory:read` | Query `?warehouse_id=&catalog_item_id=&variant_id=&movement_type=&page=1&limit=20` | `200` `Paginated<StockMovement>` |
| `POST /v1/movements/search` | `inventory:read` | `Criteria` sobre `stock_movements` | `200` `Paginated<StockMovement>` |
| `GET /v1/reservations` | `inventory:read` | Query `?warehouse_id=&catalog_item_id=&variant_id=&status=ACTIVE\|COMMITTED\|RELEASED\|EXPIRED&page=1&limit=20` | `200` `Paginated<StockReservation>` |
| `POST /v1/reservations` | `inventory:write` | Header obligatorio `Idempotency-Key` (`1..=255`); `{ warehouse_id, catalog_item_id, variant_id?, quantity (>0), ttl_seconds? (default 900, max 30d), expires_at?, reference_type?, reference_id? }` (`409` si saldo insuficiente o si `Idempotency-Key` se reutiliza con payload distinto) | `201` (o `200` replay) `Api<StockReservation>` |
| `POST /v1/reservations/{id}/commit` | `inventory:write` | Confirma reserva `ACTIVE` no vencida descontando `on_hand` y `reserved` y registrando `COMMIT` (`409` si expiró o ya fue procesada) | `200` `Api<StockReservation>` |
| `POST /v1/reservations/{id}/release` | `inventory:write` | Body opcional `{ reason? }`; libera reserva `ACTIVE` restaurando `available` y registrando `RELEASE` | `200` `Api<StockReservation>` |
| `POST /v1/reservations/expire` | `inventory:write` | Limpieza explícita de reservas `ACTIVE` vencidas del tenant | `200` `Api<ExpireReservationsResult>` |
