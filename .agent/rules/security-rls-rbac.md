# Reglas de Seguridad, RLS y RBAC (Invariantes P0)

## 1. Aislamiento Multi-Tenant en PostgreSQL (P0)
- Toda tabla tenant-scoped (incluyendo `tenant_users`, `api_keys` y `refresh_tokens`) **debe** declarar en migraciones SQL:
  - `tenant_id UUID NOT NULL REFERENCES tenants(id)` (o `UUID NOT NULL` en DBs de dominio)
  - `ALTER TABLE <tabla> ENABLE ROW LEVEL SECURITY;`
  - `ALTER TABLE <tabla> FORCE ROW LEVEL SECURITY;`
  - Política con `USING` y `WITH CHECK` sobre `NULLIF(current_setting('app.current_tenant', true), '')::uuid`.
- El usuario de aplicación en runtime es `ikeda_app` con `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`. Jamás conectes los microservicios ni `ikeda-monolith` como `postgres`.
- Cada transacción de repositorio debe ejecutar `SELECT set_config('app.current_tenant', $1, true)` (`is_local = true`).
- Funciones pre-RLS (`authenticate_api_key`, `auth_find_login_candidates`, `auth_resolve_refresh_token`, `resolve_public_calendar`, `resolve_billing_webhook_context`, `ingest_unresolved_gateway_webhook_event`, `update_unresolved_gateway_webhook_status`, `list_all_platform_subscriptions`) deben ser `SECURITY DEFINER`, `SET search_path = public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO ikeda_app` (o `api_key_reader`), devolver el mínimo estricto y filtrar `tenants.status = 'ACTIVE' AND tenants.deleted_at IS NULL` cuando aplique.
- **Regla de oro para futuras migraciones SQL (`SECURITY DEFINER`):** Aunque `ALTER DEFAULT PRIVILEGES` cubre tablas y secuencias nuevas para `ikeda_app`, toda nueva función `SECURITY DEFINER` con `REVOKE ALL FROM PUBLIC` DEBE incluir su propio bloque idempotente en la migración `.sql`:
  `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app') THEN GRANT EXECUTE ON FUNCTION public.<fn>(...) TO ikeda_app; END IF; END $$;` (y el equivalente para `api_key_reader` cuando aplique).

## 2. Auth Nativo (`services/identity-api`)
- **Argon2id no bloqueante:** Todas las operaciones de hash/verify corren en `tokio::task::spawn_blocking` con salt aleatorio por contraseña, semáforo de concurrencia acotado y tope de longitud (`8..=128` caracteres).
- **RS256 + Rotación sin downtime (`kid`):** Llave privada cargada desde `JWT_PRIVATE_KEY_PEM` o `JWT_PRIVATE_KEY_FILE` con `JWT_KEY_ID`, más soporte opcional de `JWT_PREVIOUS_PUBLIC_KEY_PEM` + `JWT_PREVIOUS_KEY_ID` en `GET /.well-known/jwks.json`. Las llaves efímeras (`JWT_DEV_EPHEMERAL_KEY=true`) están **prohibidas en producción** (`APP_ENV=production|prod`).
- **Refresh Tokens con detección de robo:** Opacos de 32 bytes (`OsRng`), almacenados únicamente como SHA-256 hex en `refresh_tokens` (RLS). Cada refresh rota atómicamente (`SELECT ... FOR UPDATE`). Si se reusa un token ya revocado/reemplazado, se revoca inmediatamente toda su `family_id` y se devuelve `401`.
- **Anti-enumeración y Rate Limiting:** Login aplica rate limiting por IP y email (`429` + `Retry-After`), ejecuta verificación Argon2 dummy cuando el email no existe y devuelve exactamente el mismo `401` genérico. Para emails presentes en múltiples tenants activos, `409 TENANT_SELECTION_REQUIRED` solo se retorna **después** de validar la contraseña.
- **Preservación de `IdentityProviderPort`:** Toda operación de identidad pasa por `IdentityProviderPort` (`NativeIdentityProvider`) y emite JWTs estándar (`sub`, `tenant_id`, `scope`, `roles`, `features`, `iss=ikeda-identity`). El claim `features` contiene las claves de módulos comerciales activos del tenant (ej. `blog`, `site_sections`, `gallery`, `crm`, `catalog`, `events`, `bookings`, `media`, `billing`, `telemetry`).

## 3. Credenciales y Sesiones en `portal/bff`
- **Cero `TENANT_API_KEY` estática en runtime del BFF:** las rutas de usuario reenvían exclusivamente `Authorization: Bearer <jwt>` extraído de la sesión (`ikeda_bff_session`, cookie `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS). `ServiceHttpClient` elimina cualquier `x-api-key` inyectado y jamás envía `X-Api-Key` y `Authorization` a la vez.
- **`PLATFORM_ADMIN_API_KEY` restringida:** solo se usa en `portal/bff/src/routes/settings.ts` y únicamente cuando `ctx.authMethod === 'session'` (nunca en requests Bearer directos).
- `GET /api/settings` debe permanecer accesible para `staff` (requerido por `ThemeProvider` para branding y `tenant.features`); solo `PATCH /api/settings` exige `tenant:admin` o `platform:admin`.
- `sessionStore` debe mantenerse detrás de la interfaz `SessionStore` (memoria acotada `MAX_SESSIONS=10_000`, lista para Redis/Upstash).
- Pre-validación ligera en BFF: usa `portal/bff/src/auth/permissions.ts` leyendo `ctx.roles` desde memoria sin roundtrips extra.
- **Modo "Ver como..." (Vista previa en Solo Lectura — P0):**
  - El estado `viewAs` (`{ userId, email, fullName, roles, startedAt }`) reside exclusivamente en `BffSession` (`sessionStore.ts`); nunca se aceptan roles ni flags desde el navegador.
  - `POST /auth/view-as` valida contra la identidad real (`session.user`), verifica `GET /v1/users` (RLS del tenant activo), rechaza `viewAs` encadenado (`409`), auto-preview (`422`), usuarios inactivos (`422`), `platform:admin`/`*` (`403`), `staff` (`403`) y `tenant:admin` → `tenant:admin` (`403`).
  - `enforceReadOnlyViewAs` bloquea en `/api/*` todo `POST`/`PUT`/`PATCH`/`DELETE` con `403 READ_ONLY_VIEW_AS` (sin llamar al upstream), permitiendo solo la allowlist explícita de `POST` de búsqueda (`/api/clients/search`, `/api/items/search`, `/api/notifications/deliveries/search`, normalizando barras finales) bajo los `roles` efectivos del objetivo.
  - `refreshSessionTokens` revalida `canViewAsTarget` y el `tenant_id` activo; `switchSessionTenant` limpia `viewAs` atómicamente; inicio y salida emiten auditoría `AUDIT` (`auth.view_as.started` / `auth.view_as.stopped`) en `telemetry-api` con `actorId` del admin real.

## 4. Controles Específicos de `content-api`, `media-api` y Calidad Rust
- **Cero `.unwrap()`, `.expect()`, `todo!()` o `panic!()`** fuera de `#[cfg(test)]`.
- **Enforcement global de módulos comerciales (`403 MODULE_DISABLED`):**
  - Todos los servicios de dominio (`crm`, `catalog`, `events`, `bookings`, `media`, `billing`, `notifications`, `offers`, `telemetry`, y `content` con `blog`/`site_sections`/`gallery`) montan `ikeda_core::tenant::require_feature_layer(&state, "<modulo>")` sobre `/v1/*` (sin doble validación: cachea `TenantContext` en `req.extensions()`), y `portal/bff` aplica `requireFeature("<modulo>")` por prefijo (`/api/clients*`, `/api/categories*`, `/api/items*`, `/api/catalog/*`, `/api/calendars*`, `/api/events*`, `/api/bookings*`, `/api/media*`, `/api/billing*`, `/api/notifications*`, `/api/offers*`, `/api/telemetry*`, y granulares en `/api/content/*`) preservando `upstreamCode: "MODULE_DISABLED"` en `UpstreamApiError`.
  - Al cambiar `features` o `status` en `identity-api` (`PATCH /v1/tenants/{id}`), se invalida `api_key_validator.invalidate_tenant(id)` (inmediato en `ikeda-monolith`) y se agendan `tenant_webhooks` (RLS sobre `tenant_id` objetivo, solo `DEBOUNCED` `>= 70s` o `MANUAL` para superar el TTL de 60s de caché en despliegues distribuidos).
- **`content-api` (1 API : N Módulos Comerciales y Defensa en 3 Capas):**
  - Módulos comerciales independientes: `blog` (`/v1/articles/*`, `/v1/categories/*`, `/v1/tags/*`), `site_sections` (`/v1/sections/*`) y `gallery` (`/v1/galleries/*`, opt-in default `false`), más Deploy Hooks (`/v1/webhooks/*`) que requieren `blog`, `site_sections` o `gallery` y validan que los eventos `article.*`/`section.*`/`gallery.*` correspondan a módulos activos.
  - Enforcement en 3 capas: (1) UI oculta/bloquea rutas en `portal/web`, (2) BFF aplica `requireFeature` / `requireAnyFeature` (`403 MODULE_DISABLED`), (3) Rust aplica `ctx.require_feature("blog")` / `ctx.require_feature("site_sections")` / `ctx.require_feature("gallery")` / `ctx.require_any_feature(&["blog", "site_sections", "gallery"])` devolviendo `403 Forbidden` con `code: "MODULE_DISABLED"` tanto para JWT como para `X-Api-Key` (vía `authenticate_api_key` que retorna `tenant_features JSONB`).
  - Sub-scopes granulares: `content:blog:read|write|publish`, `content:sections:read|write|publish`, `content:gallery:read|write|publish`, `content:webhooks:read|write` (con retrocompatibilidad para `content:read|write|publish`, siempre subordinados al módulo comercial activo). En Blog, crear y eliminar etiquetas (`/v1/tags`) exige `content:blog:publish` / `content:publish` / `tenant:admin` (en Rust, BFF y UI), mientras `staff` con `content:blog:write` puede leerlas (`GET /v1/tags`) y asignarlas a borradores `DRAFT`.
  - Sanitización obligatoria con `ammonia::Builder::empty()`, anti-SSRF (`validate_webhook_target_url`) en Deploy Hooks, preview tokens HS256 (TTL 30 min).
- **`media-api`:** Arquitectura guiada por políticas (`MediaPolicy` por `AssetKind` + `MediaVisibility`, hoy `IMAGE` / `PUBLIC` activos): whitelist MIME estricta (`image/webp`, `image/jpeg`, `image/png`, `image/avif`), **prohibido SVG**, HTML o ejecutables. Keys generadas en backend, verificación real en `POST /v1/media/confirm` (`HEAD` tamaño/cuota real + `GET Range: bytes=0-4095` magic bytes vía `infer` + limpieza inmediata en storage/DB ante rechazo `413`/`422`), contexto `branding` exclusivo de `tenant:admin` / `platform:admin`, y pre-procesamiento/limpieza EXIF + compresión WebP en cliente vía `portal/web/src/utils/mediaProcessor.ts` antes de `presign`.

## 5. RBAC Estricto en Frontend (`portal/web`)
- Fuente única: `portal/web/src/auth/permissions.ts` (`usePermissions()`, `can()`, `canAccessSection()`).
- Ocultar en Sidebar/Topbar y bloquear navegación directa a módulos desactivados en `tenant.features` o sin permiso (`IdentityView` y `SettingsView` ocultos y bloqueados para `staff`).
- Ocultar botones de mutación y `emptyAction` cuando el rol no tiene permiso de escritura.
- En `ContentView`, `staff` sin `content:publish` solo edita borradores `DRAFT` y nunca ve acciones de publicar, archivar, eliminar ni Deploy Hooks.
