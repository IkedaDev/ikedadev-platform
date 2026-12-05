# Reglas de Microservicios Rust (`services/` y `crates/ikeda-core`)

## 1. Clean Architecture y Desacoplamiento
- Cada servicio en `services/<nombre>-api` sigue estrictamente las capas:
  - `domain/`: entidades, value objects, reglas de negocio y traits de repositorios/servicios (sin SQLx ni HTTP).
  - `application/`: casos de uso, comandos/DTOs y reglas RBAC (`rbac.rs`).
  - `infrastructure/`: implementaciones PostgreSQL/SQLx, storage (R2/local), `NativeIdentityProvider`, QStash.
  - `presentation/`: handlers Axum, extractores, rutas OpenAPI (`utoipa` + Swagger UI en `/swagger-ui`).
- **Microservicios 100% agnósticos:** Prohibido realizar llamadas HTTP entre los 8 microservicios Rust y prohibido agregar dependencias entre crates de `services/*-api` en `Cargo.toml`. Toda orquestación multi-dominio pertenece a `portal/bff`.

## 2. Reutilización Obligatoria de `crates/ikeda-core`
- Usa siempre las primitivas de `ikeda-core` en lugar de reimplementarlas:
  - **Respuestas:** `ApiResponse<T>`, `PaginatedApiResponse<T>`, `PaginationMeta`.
  - **Errores:** `AppError` (sanitiza mensajes 500 automáticamente mediante `client_message()`).
  - **Consultas dinámicas:** `Criteria` + `ikeda_core::criteria::sqlx_builder` (features `["sqlx"]`), siempre con whitelist explícita de columnas y límites DoS (`MAX_FILTER_DEPTH = 10`, `MAX_TOTAL_CONDITIONS = 50`, `MAX_IN_VALUES = 100`, `MAX_ORDER_BY_FIELDS = 5`).
  - **Observabilidad:** `init_tracing(service_name)`, `request_id_layer()`, `http_trace_layer(service_name)` (JSON plano compatible con Cloud Logging; nunca loggear `Authorization`, `X-Api-Key` ni `Cookie`).
  - **Auth/Tenant y Runtime:** `TenantContext`, `JwksJwtValidator` (RS256), `SqlxApiKeyValidator` + `CachedApiKeyValidator` (SHA-256, TTL 60s), `SharedAuth`, `RouterOptions`, `shared_auth_from_env()`, `shutdown_signal()`.
- La feature `dev-auth` (`ikeda-core/dev-auth`) debe permanecer desactivada por defecto en compilaciones de producción y Dockerfiles.

## 3. Regla de Compatibilidad con Versión Lite (OBLIGATORIA para toda API o Feature nuevo)
Todo servicio nuevo en `services/<nombre>-api` y toda modificación a un servicio existente DEBE cumplir:
1. **Separación `lib.rs` + `main.rs`:** Exponer en `src/lib.rs` las estructuras `Config` (con `DB_MAX_CONNECTIONS` configurable), `Module { router, pool }`, `build_with_pool(..., auth: SharedAuth, opts: RouterOptions)` y `build(...)`, además de `build_router(state, opts: RouterOptions) -> Router`. Dejar `src/main.rs` como un entrypoint mínimo (~35 líneas) usando `ikeda_core::runtime::shutdown_signal()` y cerrando el pool al finalizar.
2. **Registro en `ikeda-monolith`:** Todo nuevo servicio DEBE agregarse como dependencia opcional + feature flag en `services/ikeda-monolith/Cargo.toml` y montarse en `services/ikeda-monolith/src/lib.rs` bajo `Router::nest("/<modulo>", ...)` protegido con `#[cfg(feature = "...")]`.
3. **Cero dependencias cruzadas:** Prohibido que un servicio en `services/*-api` dependa de otro servicio en `services/*-api`. Solo `services/ikeda-monolith` puede importar servicios, y únicamente para ensamblar sus routers.
4. **Monolito como cáscara delgada:** Prohibido poner lógica de negocio, repositorios o migraciones SQL dentro de `services/ikeda-monolith`. Si se elimina `ikeda-monolith`, los servicios independientes deben seguir compilando y operando al 100%.
5. **Rutas 100% relativas:** Prohibido hardcodear rutas raíz absolutas que impidan funcionar bajo `Router::nest("/<modulo>", ...)` en el monolito. Swagger UI debe usar `opts.openapi_url()` (`RouterOptions`) sirviendo `/openapi.json` relativo.

## 4. Calidad y Seguridad en Rust
- **Prohibido `.unwrap()`, `.expect()`, `todo!()` y `panic!()` fuera de `#[cfg(test)]`:** propaga errores con `?` hacia `AppError`.
- **Validación de API Keys Cross-DB:** Los servicios de dominio validan API Keys contra `IDENTITY_DATABASE_URL` usando `ikeda_core::tenant::SqlxApiKeyValidator` envuelto en `CachedApiKeyValidator` sobre `public.authenticate_api_key(VARCHAR)`. En `ikeda-monolith` se comparte una única instancia entre todos los módulos.
- **Gate obligatorio antes de cerrar cambios:**
  - `cargo fmt --all -- --check`
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `cargo clippy -p ikeda-monolith --no-default-features --features lite --all-targets -- -D warnings`
  - `cargo clippy -p ikeda-monolith --no-default-features --features full --all-targets -- -D warnings`
  - `cargo test --workspace`

- **Sincronización obligatoria de contrato y SDK:** Cada vez que agregues, modifiques o elimines un endpoint, query param, scope RBAC, payload, DTO de respuesta o código de error en cualquier servicio Rust o en `crates/ikeda-core`, **DEBE quedar actualizado en el mismo cambio** el schema OpenAPI (`utoipa`), **`docs/ikeda-api-contract.md`** (fuente de verdad para BFFs externos) y **`packages/sdk/`** (`@ikedadev/sdk`) cuando afecte a módulos expuestos por el SDK.