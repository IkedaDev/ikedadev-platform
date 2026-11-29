# Reglas de Seguridad, RLS y RBAC (Invariantes P0)

## 1. Aislamiento Multi-Tenant en PostgreSQL (P0)
- Toda tabla tenant-scoped (incluyendo `tenant_users`, `api_keys` y `refresh_tokens`) **debe** declarar en migraciones SQL:
  - `tenant_id UUID NOT NULL REFERENCES tenants(id)` (o `UUID NOT NULL` en DBs de dominio)
  - `ALTER TABLE <tabla> ENABLE ROW LEVEL SECURITY;`
  - `ALTER TABLE <tabla> FORCE ROW LEVEL SECURITY;`
  - Política con `USING` y `WITH CHECK` sobre `NULLIF(current_setting('app.current_tenant', true), '')::uuid`.
- El usuario de aplicación en runtime es `ikeda_app` con `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`. Jamás conectes los microservicios ni `ikeda-monolith` como `postgres`.
- Cada transacción de repositorio debe ejecutar `SELECT set_config('app.current_tenant', $1, true)` (`is_local = true`).
- Funciones pre-RLS (`authenticate_api_key`, `auth_find_login_candidates`, `auth_resolve_refresh_token`) deben ser `SECURITY DEFINER`, `SET search_path = public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO ikeda_app` (o `api_key_reader`), devolver el mínimo estricto y filtrar `tenants.status = 'ACTIVE' AND tenants.deleted_at IS NULL`.

## 2. Auth Nativo (`services/identity-api`)
- **Argon2id no bloqueante:** Todas las operaciones de hash/verify corren en `tokio::task::spawn_blocking` con salt aleatorio por contraseña, semáforo de concurrencia acotado y tope de longitud (`8..=128` caracteres).
- **RS256 + Rotación sin downtime (`kid`):** Llave privada cargada desde `JWT_PRIVATE_KEY_PEM` o `JWT_PRIVATE_KEY_FILE` con `JWT_KEY_ID`, más soporte opcional de `JWT_PREVIOUS_PUBLIC_KEY_PEM` + `JWT_PREVIOUS_KEY_ID` en `GET /.well-known/jwks.json`. Las llaves efímeras (`JWT_DEV_EPHEMERAL_KEY=true`) están **prohibidas en producción** (`APP_ENV=production|prod`).
- **Refresh Tokens con detección de robo:** Opacos de 32 bytes (`OsRng`), almacenados únicamente como SHA-256 hex en `refresh_tokens` (RLS). Cada refresh rota atómicamente (`SELECT ... FOR UPDATE`). Si se reusa un token ya revocado/reemplazado, se revoca inmediatamente toda su `family_id` y se devuelve `401`.
- **Anti-enumeración y Rate Limiting:** Login aplica rate limiting por IP y email (`429` + `Retry-After`), ejecuta verificación Argon2 dummy cuando el email no existe y devuelve exactamente el mismo `401` genérico. Para emails presentes en múltiples tenants activos, `409 TENANT_SELECTION_REQUIRED` solo se retorna **después** de validar la contraseña.
- **Preservación de `IdentityProviderPort`:** Toda operación de identidad pasa por `IdentityProviderPort` (`NativeIdentityProvider`) y emite JWTs estándar (`sub`, `tenant_id`, `scope`, `roles`, `iss=ikeda-identity`).

## 3. Credenciales y Sesiones en `portal/bff`
- **Cero `TENANT_API_KEY` estática en runtime del BFF:** las rutas de usuario reenvían exclusivamente `Authorization: Bearer <jwt>` extraído de la sesión (`ikeda_bff_session`, cookie `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS). `ServiceHttpClient` elimina cualquier `x-api-key` inyectado y jamás envía `X-Api-Key` y `Authorization` a la vez.
- **`PLATFORM_ADMIN_API_KEY` restringida:** solo se usa en `portal/bff/src/routes/settings.ts` y únicamente cuando `ctx.authMethod === 'session'` (nunca en requests Bearer directos).
- `GET /api/settings` debe permanecer accesible para `staff` (requerido por `ThemeProvider` para branding y `tenant.features`); solo `PATCH /api/settings` exige `tenant:admin` o `platform:admin`.
- `sessionStore` debe mantenerse detrás de la interfaz `SessionStore` (memoria acotada `MAX_SESSIONS=10_000`, lista para Redis/Upstash).
- Pre-validación ligera en BFF: usa `portal/bff/src/auth/permissions.ts` leyendo `ctx.roles` desde memoria sin roundtrips extra.

## 4. Controles Específicos de `content-api`, `media-api` y Calidad Rust
- **Cero `.unwrap()`, `.expect()`, `todo!()` o `panic!()`** fuera de `#[cfg(test)]`.
- **`content-api`:** Sanitización obligatoria con `ammonia::Builder::empty()`, anti-SSRF (`validate_webhook_target_url`) en Deploy Hooks, preview tokens HS256 (TTL 30 min).
- **`media-api`:** Whitelist MIME estricta (`image/webp`, `image/jpeg`, `image/png`, `image/avif`). **Prohibido SVG**, HTML o ejecutables. Keys generadas en backend, cuotas verificadas, contexto `branding` exclusivo de `tenant:admin` / `platform:admin`.

## 5. RBAC Estricto en Frontend (`portal/web`)
- Fuente única: `portal/web/src/auth/permissions.ts` (`usePermissions()`, `can()`, `canAccessSection()`).
- Ocultar en Sidebar/Topbar y bloquear navegación directa a módulos desactivados en `tenant.features` o sin permiso (`IdentityView` y `SettingsView` ocultos y bloqueados para `staff`).
- Ocultar botones de mutación y `emptyAction` cuando el rol no tiene permiso de escritura.
- En `ContentView`, `staff` sin `content:publish` solo edita borradores `DRAFT` y nunca ve acciones de publicar, archivar, eliminar ni Deploy Hooks.
