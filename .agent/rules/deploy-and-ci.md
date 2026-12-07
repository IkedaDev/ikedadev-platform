# Reglas de Despliegue, CI/CD y Portabilidad (`deploy/` y `.github/workflows/`)

## 1. Modos de Despliegue (Microservicios vs Monolito Lite)
- **Microservicios independientes (`docker-compose.yml`, Cloud Run, K3s):**
  - Workflows por servicio en `.github/workflows/`: los 9 microservicios Rust (`<servicio>-api.yml`) + `portal-bff.yml`, además de `ci.yml` como quality gate en PR/push a `main` y `develop`.
  - `identity-api` emite JWTs RS256 (`JWT_ISSUER=ikeda-identity`) usando `JWT_PRIVATE_KEY_PEM` (Secret Manager) + `JWT_KEY_ID` y publica `/.well-known/jwks.json`. Los otros 8 servicios apuntan `JWKS_URI` a `identity-api`. No existe Keycloak en la infraestructura.
- **Monolito Modular Lite (`docker-compose.lite.yml`, hardware mínimo < 1 GB RAM):**
  - Compilación parametrizada desde un único `services/ikeda-monolith/Dockerfile` (multi-stage `cargo-chef`, non-root `appuser` UID `10001`, sin `dev-auth`) mediante `ARG FEATURES`:
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="lite" .`
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="identity,crm,events" .`
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="full" .`
  - `docker-compose.lite.yml` levanta `postgres:17-alpine` (`shared_buffers=128MB`, `max_connections=40`, `ikeda_app` `NOBYPASSRLS`), `ikeda-monolith` (`MONOLITH_DB_MAX_CONNECTIONS=4`) y `portal-bff` apuntando a `http://ikeda-monolith:8080/<modulo>`, más perfiles opcionales `--profile web` y `--profile tunnel` (`cloudflared`).

## 2. Convenciones de Cloud Run y GitHub Actions
- **Gate obligatorio:** Todo job de deploy requiere `vars.GCP_DEPLOY_ENABLED == 'true'`.
- **Naming de servicios Cloud Run:**
  - Rama `main` → entorno `prod` (`<servicio>-prod`).
  - Otras ramas / QA → entorno `qa` (`<servicio>-qa`).
  - **Excepción preservada:** `portal-bff.yml` usa `SERVICE_NAME: tenant-portal-bff` → `tenant-portal-bff-qa` / `tenant-portal-bff-prod`.
- Autenticación keyless vía **Workload Identity Federation** (`google-github-actions/auth@v2`), imágenes `linux/amd64` con `cargo-chef` sobre `debian:bookworm-slim` ejecutando como `appuser` (UID `10001`).

## 3. IAM Privado y Topes de Costo (GCP + Neon)
- **Red y Auth entre servicios:**
  - Los 9 servicios Rust despliegan con `--no-allow-unauthenticated` y SA `platform-api-runtime`.
  - Solo `tenant-portal-bff` despliega con `--allow-unauthenticated`, SA `bff-invoker` (`roles/run.invoker`) y `GCP_IAM_AUTH=true` (`X-Serverless-Authorization`).
- **Topes de costo estrictos (capa gratuita Tier 1):**
  - Región bloqueada a `us-central1`.
  - `--min-instances=0`, `--max-instances=1`, `--cpu=1`, `--memory=256Mi`, `--cpu-throttling`, `--concurrency=80`, `--timeout=15s`.
  - Política de limpieza en Artifact Registry (`deploy/gcp/cleanup-policy.json`): purga imágenes sin tag > 24h y conserva máximo 2 versiones.
  - Billing Kill Switch en `deploy/gcp/kill-switch/index.js` (`MAX_COST_USD=2.00`).
- **Neon PostgreSQL:** Usar pooler endpoints con `?sslmode=require`, `ikeda_app` (`NOBYPASSRLS`) por DB y `api_key_reader` para `IDENTITY_READER_DATABASE_URL`.

## 4. Portabilidad a K3s
- Prohibido acoplar los microservicios Rust, `ikeda-monolith` o `ikeda-core` a SDKs propietarios de GCP.
- Manifiestos base listos en `deploy/k8s/base/` (UID `10001`, `readOnlyRootFilesystem: true`, probes `/health`, límite `256Mi`) y stack opcional de observabilidad Loki/Promtail/Grafana en `deploy/observability/`.

## 5. SDK TypeScript Oficial (`packages/sdk/`)
- `packages/sdk/` aloja el paquete `@ikedadev/sdk` (cero dependencias de runtime, aislado del Cargo Workspace) con su propio pipeline `.github/workflows/sdk-ts.yml` (GitHub Packages) y excluido de `ci.yml` vía `paths-ignore`.
- **Sincronización de contratos:** Cada vez que cambie un DTO público o ruta en `content-api`, `catalog-api`, `identity-api`, `events-api` o `ikeda-core` (`ApiResponse`, `Criteria`, `AppError`), debe revisarse y actualizarse `packages/sdk/` en el mismo PR para evitar deriva de contratos.
