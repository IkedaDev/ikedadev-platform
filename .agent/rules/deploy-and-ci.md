# Reglas de Despliegue, CI/CD y Portabilidad (`deploy/` y `.github/workflows/`)

## 1. Stack de Producción y Modos de Despliegue (K3s + ArgoCD + Docker Hub + Neon + Cloudflare)
- **Producción principal (K3s + ArgoCD + Docker Hub + Neon + Cloudflare):**
  - Las imágenes `linux/amd64` y `linux/arm64` se compilan y publican en Docker Hub mediante `.github/workflows/ikeda-monolith-dockerhub.yml`, `.github/workflows/portal-bff-dockerhub.yml` y `_dockerhub-publish.yml` (usando `cargo-chef`, usuario non-root `appuser` UID `10001`, sin `dev-auth`).
  - `ci.yml` actúa como quality gate obligatorio en PR/push a `main` y `develop`.
  - `identity-api` emite JWTs RS256 (`JWT_ISSUER=ikeda-identity`) usando `JWT_PRIVATE_KEY_PEM` o `JWT_PRIVATE_KEY_FILE` + `JWT_KEY_ID` y publica `/.well-known/jwks.json`. Los módulos de dominio validan contra `JWKS_URI` (en proceso en `ikeda-monolith`). No existe Keycloak ni dependencia de GCP.
- **Monolito Modular Lite (`docker-compose.lite.yml`, K3s, hardware mínimo < 1 GB RAM):**
  - Compilación parametrizada desde un único `services/ikeda-monolith/Dockerfile` mediante `ARG FEATURES`:
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="lite" .`
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="identity,crm,events" .`
    - `docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="full" .`
  - `docker-compose.lite.yml` levanta `postgres:17-alpine` (`shared_buffers=128MB`, `max_connections=40`, `ikeda_app` `NOBYPASSRLS`), `ikeda-monolith` (`MONOLITH_DB_MAX_CONNECTIONS=4`) y `portal-bff` apuntando a `http://ikeda-monolith:8080/<modulo>`, más perfiles opcionales `--profile web` y `--profile tunnel` (`cloudflared`).
- **Microservicios independientes (`docker-compose.yml`):**
  - Cada servicio corre su propio binario (`services/<servicio>-api/Dockerfile`) en su puerto dedicado para desarrollo o escalado horizontal por dominio.

## 2. Base de Datos (Neon PostgreSQL) y Red en K3s
- **Neon PostgreSQL:** Usar pooler endpoints con `?sslmode=require`, `ikeda_app` (`NOBYPASSRLS`) por DB y `api_key_reader` para `IDENTITY_READER_DATABASE_URL`.
- **Uptime checks y Scale-to-Zero en Neon:** Todo monitor externo de disponibilidad DEBE apuntar exclusivamente a `/health` (liveness) y **nunca** a `/ready`, para no impedir que Neon escale a cero ni consumir CU-hours innecesariamente.
- **Aislamiento de red y manifiestos en K3s (`ikedadev-infra`):**
  - Los manifiestos reales de producción y QA para K3s + ArgoCD (`ikeda-monolith`, `portal-bff`, `SealedSecret`, etc.) viven en el repositorio separado **`ikedadev-infra`** (`tenants/ikedadev/qa/` y `prod/`). El directorio legacy `deploy/k8s/base/` de este repositorio no se usa en producción.
  - `ikeda-monolith-svc` permanece 100% interno al clúster (ClusterIP, UID `10001`, `readOnlyRootFilesystem: true`, probes `/health`).
  - Solo `portal-bff-svc` se expone públicamente vía Cloudflare Tunnel / Ingress; los webhooks entrantes de pasarelas de pago (ej. Mercado Pago) ingresan por `POST /webhooks/gateways/:provider` en `portal/bff`, que reenvía el raw body intacto y firmas hacia `billing-api`.
  - `portal-bff` opera inicialmente con `MemorySessionStore` (`replicas: 1`); Redis detrás de `SessionStore` queda como mejora P1 y code-splitting de `portal/web` como P2.
  - Stack opcional de observabilidad Loki/Promtail/Grafana en `deploy/observability/`.

## 3. Cron de Facturación SaaS
- `.github/workflows/platform-billing-cron.yml` ya corre diariamente a las `06:00 UTC` (con `workflow_dispatch` para `qa` y `prod`) ejecutando `POST /v1/platform-subscriptions/process-due` en `billing-api` y `POST /internal/cron/notify-expiring` en `portal/bff` autenticados con `X-Api-Key: PLATFORM_ADMIN_API_KEY`. No duplicar con un `CronJob` en K3s.

## 4. SDK TypeScript Oficial (`packages/sdk/`)
- `packages/sdk/` aloja el paquete `@ikedadev/sdk` (cero dependencias de runtime, aislado del Cargo Workspace) con su propio pipeline `.github/workflows/sdk-ts.yml` (GitHub Packages) y excluido de `ci.yml` vía `paths-ignore`.
- **Sincronización de contratos:** Cada vez que cambie un DTO público o ruta en `content-api`, `catalog-api`, `identity-api`, `events-api` o `ikeda-core` (`ApiResponse`, `Criteria`, `AppError`), debe revisarse y actualizarse `packages/sdk/` en el mismo PR para evitar deriva de contratos.
