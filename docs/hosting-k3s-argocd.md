# Guía de Hosting en K3s con ArgoCD (GitOps Multi-Stage)

Documentación operativa y de arquitectura para hospedar **`ikedadev-platform`** sobre **K3s** gestionado con **ArgoCD**, iniciando por el entorno **`qa`** y estructurado para escalar a múltiples stages (`qa`, `prod`, entornos dedicados) y transicionar sin fricción de **Monolito Modular (`ikeda-monolith`)** a **microservicios independientes** o **topología híbrida**.

> **Alcance verificado contra el código:** Toda ruta, feature de Cargo, rol PostgreSQL, migración, callback de QStash y variable de entorno de esta guía fue auditada directamente contra el código actual del monorepo. Cuando un artefacto aún no existe en el repositorio (por ejemplo, manifiestos ArgoCD o workflow de CI del monolito), se indica explícitamente.

---

## 1. Arquitectura de Despliegue: Monolito (`ikeda-monolith`) Hoy vs. Microservicios Mañana

### 1.1 Cómo funciona `ikeda-monolith`

`services/ikeda-monolith` es una cáscara delgada (`services/ikeda-monolith/src/lib.rs`, `src/main.rs`) que ensambla los routers Axum de los servicios Rust seleccionados en tiempo de compilación mediante **Cargo Features** (`services/ikeda-monolith/Cargo.toml`), sin lógica de negocio, repositorios ni migraciones propias.

| Feature / Perfil Cargo | Módulos incluidos | Prefijos HTTP en `:8080` | Bases PostgreSQL requeridas |
| :--- | :--- | :--- | :--- |
| **`lite`** *(default)* | `identity`, `crm`, `events`, `catalog`, `bookings`, `content`, `media`, `billing`, `notifications`, `offers` (**10 módulos**) | `/identity`, `/crm`, `/events`, `/catalog`, `/bookings`, `/content`, `/media`, `/billing`, `/notifications`, `/offers` | `identity_db`, `crm_db`, `events_db`, `catalog_db`, `bookings_db`, `content_db`, `media_db`, `billing_db`, `notifications_db`, `offers_db` |
| **`full`** | `lite` + `telemetry` (**11 módulos**) | Todos los de `lite` + `/telemetry` | Las 10 de `lite` + `telemetry_db` |
| **Individuales** | `identity`, `crm`, `events`, `catalog`, `bookings`, `content`, `media`, `telemetry`, `billing`, `notifications`, `offers` | `/<modulo>` | `<modulo>_db` *(siempre incluir `identity_db`)* |

> **Nota sobre `notifications-api`:** El módulo `notifications` **ya está integrado** en `services/ikeda-monolith/Cargo.toml` y `src/lib.rs` (incluido tanto en `lite` como en `full`, montado bajo `/notifications` con `NOTIFICATIONS_DATABASE_URL`).

**Comportamiento en runtime de `ikeda-monolith`:**
- **Puerto y binding:** `HOST:PORT` (default `0.0.0.0:8080`, `EXPOSE 8080` en `services/ikeda-monolith/Dockerfile`).
- **Healthchecks nativos:**
  - `GET /health` (**Liveness**): respuesta en memoria (`200 OK`) con `{ status: "healthy", service: "ikeda-monolith", version, modules }`. No toca PostgreSQL.
  - `GET /ready` (**Readiness**): ejecuta `SELECT 1` concurrentemente (timeout `2s` por pool) contra todos los pools montados. Responde `200 OK` (`status: "ready"`) o `503 Service Unavailable` (`status: "degraded"`).
  - Cada módulo montado además conserva `/<modulo>/health`, `/<modulo>/openapi.json` y `/<modulo>/swagger-ui` vía `RouterOptions::nested("/<modulo>")`.
- **Pools de PostgreSQL:** Abre un `PgPool` independiente por cada base lógica compilada, todos acotados por `MONOLITH_DB_MAX_CONNECTIONS` (default `4`, `min_connections = 1`, `acquire_timeout = 10s`).
  - Presupuesto de conexiones por réplica: **`lite` = 10 × 4 = 40 máx**, **`full` = 11 × 4 = 44 máx**.
- **Autenticación compartida en proceso:**
  - **1 instancia** de `CachedApiKeyValidator` (TTL `60s`, SHA-256 vía `authenticate_api_key` sobre `identity_db`).
  - **1 instancia** de `JwksJwtValidator`: si `identity` está compilado y `JWKS_URI` está vacía, reutiliza el `JwkSet` estático en memoria de `identity-api` (**cero loopback HTTP**). Si se define `JWKS_URI` (topología híbrida), valida contra ese endpoint remoto.
- **Shutdown elegante:** Escucha `SIGTERM` y `Ctrl+C` (`ikeda_core::runtime::shutdown_signal()`) y cierra ordenadamente todos los pools antes de salir.
- **Seguridad de imagen (`services/ikeda-monolith/Dockerfile`):** Multi-stage `cargo-chef` sobre `debian:bookworm-slim`, usuario no-root `appuser` (UID/GID `10001`), `APP_ENV=production` por defecto y **sin** feature `dev-auth`.

---

### 1.2 Topología recomendada hoy en K3s para el stage `qa`

```mermaid
flowchart LR
    User["Navegador / Admin"] -->|HTTPS| CF["Cloudflare Pages<br/>(portal/web SPA)"]
    User -->|HTTPS + Cookie HttpOnly| IngBFF["Ingress / Traefik<br/>platform-bff-qa.dominio.com"]
    QStash["Upstash QStash /<br/>Mercado Pago"] -->|HTTPS Callbacks| IngAPI["Ingress / Traefik<br/>api-qa.dominio.com<br/>(rutas públicas/webhook)"]

    subgraph K3s ["Cluster K3s — Namespace: ikeda-qa"]
        IngBFF --> BFF["Deployment: portal-bff<br/>(replicas: 1, :4000 o :8080)"]
        IngAPI --> Mono["Deployment: ikeda-monolith<br/>(FEATURES=lite o full, :8080)"]
        BFF -->|ClusterIP HTTP interno| Mono
        Mono -->|Billing outbound webhook| BFF
        Cron["CronJob: platform-billing-due<br/>(06:00 UTC)"] -->|POST /billing/v1/platform-subscriptions/process-due| Mono
        Mono -->|SQLx pools ikeda_app<br/>NOBYPASSRLS| PG["StatefulSet: postgres:17-alpine<br/>(PVC + 9 o 10 DBs lógicas)"]
    end
```

Componentes concretos a desplegar en `ikeda-qa`:
1. **`postgres` (StatefulSet):** `postgres:17-alpine` con PVC persistente (`local-path` o Longhorn), 9 DBs (`lite`) o 10 DBs (`full`), rol `ikeda_app` con `NOBYPASSRLS`. (Alternativamente, PostgreSQL gestionado externo como Neon con `?sslmode=require`).
2. **`ikeda-monolith` (Deployment):** Imagen compilada con `--build-arg FEATURES="lite"` (o `"full"` si QA valida `telemetry-api`). Puerto `8080`, `Service` `ClusterIP` interno `http://ikeda-monolith:8080`.
3. **`portal-bff` (Deployment):** Imagen construida desde `portal/bff/Dockerfile` (Node 22 Alpine, UID `node`). Apunta sus 10 variables `*_API_URL` a `http://ikeda-monolith:8080/<modulo>`.
   - **Importante (`replicas: 1`):** `portal/bff/src/auth/sessionStore.ts` utiliza actualmente `MemorySessionStore` (`MAX_SESSIONS = 10_000`). Mientras no se conecte un `SessionStore` distribuido (Redis/Upstash), **`portal-bff` debe mantenerse en `replicas: 1`** (o usar sticky sessions a nivel Ingress) para evitar cierres de sesión inesperados.
4. **`portal/web` (SPA React 19 + Vite):** **No existe `Dockerfile` para `portal/web` en el repositorio.** Su diseño oficial (`README.md`, `portal/README.md`) es compilar estáticamente (`VITE_BFF_URL=https://platform-bff-qa.<dominio> npm run build`) y alojar en **Cloudflare Pages** (con preview/branch `qa`). Si se desea 100% self-hosted en K3s, se requiere añadir un `Dockerfile` multi-stage (`node:22-alpine` → `nginx:alpine` o `caddy:alpine` con fallback SPA `try_files $uri /index.html`).
5. **`platform-billing-due` (CronJob K8s recomendado):** Ejecuta diariamente a las `06:00 UTC` por red interna del clúster `POST http://ikeda-monolith-svc:8080/billing/v1/platform-subscriptions/process-due` y `POST http://portal-bff-svc:4000/internal/cron/notify-expiring` con header `X-Api-Key: <PLATFORM_ADMIN_API_KEY>`. Ver manifiesto listo para copiar al final de esta guía.
6. **Observabilidad opcional (`deploy/observability/`):** Loki + Promtail + Grafana. En K3s **nunca** montar `/var/run/docker.sock` (como hace el `docker-compose.yml` local); Promtail debe leer `/var/log/containers/*.log` usando `LOG_FORMAT=json` (emitido por defecto por `ikeda_core::observability`).

---

### 1.3 Invariantes para escalar a Microservicios o Topología Híbrida Mañana

Para poder extraer uno o todos los servicios (ej. sacar `billing-api` o `events-api` a un `Deployment` independiente con HPA) sin reescribir código ni migrar datos de emergencia:

1. **Bases de datos lógicas separadas desde el día 1:** Aunque vivan en la misma instancia PostgreSQL en QA, jamás consolides tablas de distintos módulos en una sola DB. Mantén `identity_db`, `crm_db`, `events_db`, etc., y sus variables `*_DATABASE_URL` separadas.
2. **Migraciones por servicio:** Mantén `services/<mod>-api/migrations/` independientes; jamás agregues migraciones en `services/ikeda-monolith/`.
3. **Cero acoplamiento entre servicios Rust:** Ningún crate en `services/*-api` puede depender de otro crate en `services/*-api` ni hacer llamadas HTTP a otro servicio Rust. Toda orquestación multi-servicio permanece en `portal/bff`.
4. **URLs desacopladas en `portal/bff`:** `portal/bff` lee una variable por dominio (`IDENTITY_API_URL`, `CRM_API_URL`, `BILLING_API_URL`, etc.). Para migrar en caliente un módulo (ej. `billing-api`) fuera del monolito:
   - Despliega `billing-api` como `Deployment` propio (`services/billing-api/Dockerfile`, puerto `8088`) con:
     - `DATABASE_URL` apuntando a `billing_db`
     - `IDENTITY_DATABASE_URL` apuntando a `identity_db` (para `CachedApiKeyValidator`)
     - `JWKS_URI=http://ikeda-monolith:8080/identity/.well-known/jwks.json` (o `http://identity-api:8082/.well-known/jwks.json`)
     - `JWT_ISSUER=ikeda-identity`
   - Cambia en `portal-bff` únicamente `BILLING_API_URL` de `http://ikeda-monolith:8080/billing` a `http://billing-api:8088`.
   - En el siguiente build de `ikeda-monolith`, recompila excluyendo `billing` de `FEATURES` (o mantenlo sin tráfico).

---

## 2. Estrategia Multi-Stage en ArgoCD (Empezando por `qa`)

### 2.1 Estado actual del repositorio (Qué existe vs. Qué falta crear)

| Artefacto | Estado en el repo | Detalle verificado |
| :--- | :---: | :--- |
| `ikedadev-infra` (repo separado) | Producción / QA | Los manifiestos reales de K3s + ArgoCD (`ikeda-monolith`, `portal-bff`, `SealedSecret`, `initContainer --migrate-only`, etc.) viven en `IkedaDev/ikedadev-infra` (`tenants/ikedadev/qa/` y `prod/`). Los antiguos directorios legacy `deploy/k8s/base/` y `deploy/argo/` fueron retirados de este monorepo. |
| `.github/workflows/*.yml` | Listo (Docker Hub + CI + Cron) | Existen workflows de publicación a **Docker Hub** (repos públicos, ARM64/AMD64 nativo) para `ikeda-monolith` (`.github/workflows/ikeda-monolith-dockerhub.yml`) y `portal-bff` (`.github/workflows/portal-bff-dockerhub.yml`) basados en el workflow reusable `.github/workflows/_dockerhub-publish.yml`, además de `ci.yml`, `sdk-ts.yml` y `platform-billing-cron.yml`. |

---

### 2.2 Publicación de Imágenes a Docker Hub (Repos Públicos, Multi-Stage y Multi-Arch)

Para alimentar K3s/ArgoCD sin depender de `imagePullSecret` ni pagar registry privado, las imágenes se publican en **repositorios públicos de Docker Hub** (`<DOCKER_USER>/ikeda-monolith` y `<DOCKER_USER>/portal-bff`) mediante `.github/workflows/_dockerhub-publish.yml`:

- **Credenciales (reutilización de Organization Secrets):** Autentica vía `docker/login-action@v3` reutilizando directamente los **Organization Secrets** ya configurados en `IkedaDev`:
  - Usuario / namespace: `${{ secrets.DOCKER_USER || vars.DOCKERHUB_USERNAME }}`
  - Token (PAT Read & Write): `${{ secrets.DOCKER_TOKEN || secrets.DOCKERHUB_TOKEN }}`
  *(No es necesario duplicar credenciales en el repositorio si la organización ya expone `DOCKER_USER` y `DOCKER_TOKEN` al repo).*
- **Disparadores y Stages:** `push` a `develop` → Environment **`qa`** (`qa-<short-sha>` + `qa-latest`), `push` a `main` → Environment **`prod`** (`prod-<short-sha>` + `prod-latest`), o `workflow_dispatch` eligiendo `stage`, `features` y `platforms`.
- **Gate explícito:** Requiere `vars.DOCKERHUB_PUBLISH_ENABLED == 'true'` (configurable en el GitHub Environment `qa`/`prod` o a nivel de repositorio).
- **Compilación nativa sin QEMU lento:** Compila `linux/arm64` en runner nativo `ubuntu-24.04-arm` (ideal para Raspberry Pi 5 / K3s) y `linux/amd64` en `ubuntu-latest`. Si se solicitan ambas arquitecturas (`linux/amd64,linux/arm64`), cada runner publica por digest y el job `merge-manifest` ensambla el manifest list con `docker buildx imagetools create`.
- **Seguridad y caché:** La caché GHA se aísla por `component` + `arch` + `features`, `dev-auth` se bloquea explícitamente en `prepare` y en `services/ikeda-monolith/Dockerfile` (`--no-default-features --features "${FEATURES}"`), y **jamás** se inyectan secretos en `ARG`, `ENV` ni `labels`.
- **Actualización automática GitOps (`ikedadev-infra` + ArgoCD):** Al finalizar la publicación de la imagen, el job opcional `update-infra` de `_dockerhub-publish.yml` (activo cuando `infra_manifest_path` no es vacío) clona `IkedaDev/ikedadev-infra` (`main`) usando el Organization Secret **`INFRA_REPO_TOKEN`**, actualiza únicamente el tag inmutable `<stage>-<short-sha>` en el `deployment.yaml` correspondiente (ej. `tenants/ikedadev/<stage>/<componente>/deployment.yaml`) y hace commit/push con retry + `git pull --rebase` para que **ArgoCD** sincronice el rollout automáticamente sin depender de `:qa-latest` ni `kubectl rollout restart`.
- **Checklist mínima en GitHub para activar `qa`:**
  - Confirmar acceso del repositorio a los Organization Secrets `DOCKER_USER`, `DOCKER_TOKEN` e `INFRA_REPO_TOKEN` de `IkedaDev` (fallback opcional: `vars.DOCKERHUB_USERNAME` y `secrets.DOCKERHUB_TOKEN`).
  - En *Settings → Environments → `qa`* definir **Variable**: `DOCKERHUB_PUBLISH_ENABLED=true`.
  - Opcionalmente en el Environment `qa`: `MONOLITH_FEATURES` (`lite` por defecto, o `full`), `MONOLITH_PLATFORMS` / `DOCKERHUB_PLATFORMS` (`linux/arm64` por defecto, `linux/amd64`, o `linux/amd64,linux/arm64`), `DOCKERHUB_MONOLITH_REPO` (`ikeda-monolith`) y `DOCKERHUB_BFF_REPO` (`portal-bff`).
- **Cómo agregar un microservicio independiente mañana:** Crea `.github/workflows/<servicio>-api-dockerhub.yml` (~35 líneas) filtrando `paths: ["services/<servicio>-api/**", "crates/ikeda-core/**", "Cargo.toml", "Cargo.lock"]` e invocando `./.github/workflows/_dockerhub-publish.yml` con `component: <servicio>-api`, `default_repo_name: <servicio>-api`, `dockerfile: services/<servicio>-api/Dockerfile`, `use_monolith_features: false` y `secrets: inherit`.

---

### 2.3 Organización recomendada de Stages y GitOps

Se recomienda mantener un árbol Kustomize (en este repo bajo `deploy/gitops/` o en un repositorio separado `ikedadev-gitops`) con aislamiento estricto por **namespace**, **ConfigMap**, **Secret** e **Ingress**:

```text
deploy/gitops/
├── argocd/
│   ├── project-ikedadev.yaml        # AppProject restringiendo repos, namespaces y cluster resources
│   └── applicationset-stages.yaml   # ApplicationSet generando ikeda-qa (hoy) y ikeda-prod (mañana)
├── base/
│   ├── postgres/                    # StatefulSet + Service headless + ConfigMap init/tuning
│   ├── db-migrations/               # Job PreSync de migraciones + grants ikeda_app
│   ├── ikeda-monolith/              # Deployment + Service + ConfigMap base
│   ├── portal-bff/                  # Deployment + Service + ConfigMap base
│   └── billing-cron/                # CronJob 06:00 UTC -> process-due
└── overlays/
    ├── qa/                          # Namespace: ikeda-qa
    │   ├── kustomization.yaml       # Tags inmutables qa-<short-sha>
    │   ├── configmap-patch.yaml     # APP_ENV=qa (o production con llaves reales), URLs qa
    │   ├── ingress.yaml             # platform-bff-qa.<dom>, api-qa.<dom> (TLS cert-manager / Cloudflare)
    │   └── sealed-secrets.yaml      # SealedSecrets / ExternalSecrets propios de QA
    └── prod/                        # Namespace: ikeda-prod
        ├── kustomization.yaml       # Tags inmutables prod-<short-sha>
        ├── configmap-patch.yaml     # APP_ENV=production, URLs prod
        ├── ingress.yaml             # platform-bff.<dom>, api.<dom>
        └── sealed-secrets.yaml      # Secretos 100% independientes de QA
```

**Reglas de aislamiento entre stages (`qa` vs `prod`):**
- **Namespaces dedicados:** `ikeda-qa` y `ikeda-prod` (idealmente con `NetworkPolicy` denegando tráfico cross-namespace).
- **Cero secretos compartidos:** Par RSA RS256 distinto por stage (`JWT_KEY_ID=ikeda-qa-key-1` vs `ikeda-prod-key-1`), contraseñas PostgreSQL distintas, `PREVIEW_TOKEN_SECRET`, `NOTIFICATIONS_ENCRYPTION_KEY`, `BILLING_OUTBOUND_WEBHOOK_SECRET`, buckets R2 distintos y tokens/signing keys de Upstash QStash separados por entorno.
- **Imágenes inmutables por commit y stage:** Seguir la convención ya presente en `.github/workflows/*.yml`: `qa-<short-sha>` y `prod-<short-sha>` (nunca `:latest`).

---

### 2.4 Flujo GitOps con ArgoCD (`ApplicationSet` y Sync Policies)

Ejemplo de `ApplicationSet` preparado para iniciar con `qa` y habilitar `prod` agregando un elemento:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: ikedadev-platform
  namespace: argocd
spec:
  generators:
    - list:
        elements:
          - stage: qa
            namespace: ikeda-qa
            targetRevision: develop
            autoSync: "true"
          # Habilitar al promover a producción:
          # - stage: prod
          #   namespace: ikeda-prod
          #   targetRevision: main
          #   autoSync: "false"
  template:
    metadata:
      name: "ikedadev-{{stage}}"
    spec:
      project: ikedadev
      source:
        repoURL: https://github.com/ikedadev/ikedadev-platform.git
        targetRevision: "{{targetRevision}}"
        path: "deploy/gitops/overlays/{{stage}}"
      destination:
        server: https://kubernetes.default.svc
        namespace: "{{namespace}}"
      syncPolicy:
        syncOptions:
          - CreateNamespace=true
          - ServerSideApply=true
        retry:
          limit: 3
          backoff:
            duration: 10s
            factor: 2
            maxDuration: 3m
```

- **En `qa`:** `automated: { prune: true, selfHeal: true }` para despliegue continuo al actualizar el tag `qa-<short-sha>` en `overlays/qa/kustomization.yaml` (vía GitHub Actions o ArgoCD Image Updater).
- **En `prod`:** Sync manual (o PR aprobado sobre `overlays/prod/kustomization.yaml`) para controlar ventanas de mantenimiento y migraciones.
- **Rollouts seguros:**
  - `ikeda-monolith`: `RollingUpdate` (`maxUnavailable: 0, maxSurge: 1`), `terminationGracePeriodSeconds: 30`, `livenessProbe` en `GET /health` y `readinessProbe` en `GET /ready`.
  - `portal-bff`: mientras use `MemorySessionStore` (`replicas: 1`), un rollout reinicia las sesiones en memoria (los usuarios vuelven a autenticarse). Configurar `readinessProbe` en `GET /health` para no cortar tráfico hasta que el nuevo pod confirme conexión con `ikeda-monolith/identity`.

---

### 2.5 Checklist de Arranque en Limpio para el Stage `qa`

1. **Imagen y Registry:** Publicar `ikeda-monolith:qa-<sha>` (compilada con `FEATURES="lite"` o `"full"`) y `portal-bff:qa-<sha>` en GHCR/Artifact Registry y crear `imagePullSecret` en `ikeda-qa` si el registry es privado.
2. **Llaves criptográficas y secretos de QA:**
   - Generar par RSA 2048-bit dedicado para QA (`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out qa-jwt-private.pem`).
   - Generar secretos aleatorios `>= 32` bytes: `PREVIEW_TOKEN_SECRET`, `NOTIFICATIONS_ENCRYPTION_KEY`, `BILLING_OUTBOUND_WEBHOOK_SECRET`, `POSTGRES_PASSWORD`, `IKEDA_APP_PASSWORD`.
   - Configurar credenciales R2 de QA (o explícitamente `ALLOW_LOCAL_MEDIA_STORAGE=true` + `emptyDir` solo si QA es efímero) y credenciales Upstash QStash de QA.
   - Cifrar todo con SealedSecrets / SOPS / ExternalSecrets (nunca secretos en claro en Git).
3. **PostgreSQL + Bases + Rol `ikeda_app` + Migraciones:**
   - Levantar `postgres` con `PGDATA=/var/lib/postgresql/data/pgdata` y `fsGroup: 70`.
   - Crear las 9 DBs (`lite`) o 10 DBs (`full`), crear rol `ikeda_app` (`NOBYPASSRLS`), ejecutar todas las migraciones SQL y otorgar `GRANT` + `GRANT EXECUTE` sobre las 8 funciones `SECURITY DEFINER`.
   - Crear el tenant inicial de QA y usuario `platform:admin` (sin dejar contraseñas demo `Admin123!` expuestas a Internet).
4. **DNS, TLS e Ingress:**
   - `portal-qa.<dominio>` (Cloudflare Pages) compilado con `VITE_BFF_URL=https://platform-bff-qa.<dominio>`.
   - `platform-bff-qa.<dominio>` → Service `portal-bff`.
   - `api-qa.<dominio>` → Service `ikeda-monolith` (exponiendo solo rutas públicas/callbacks necesarios).
5. **Smoke Tests post-sync en `qa`:**
   - `curl -sf https://api-qa.<dominio>/health` (o port-forward interno) → `200 OK` + lista `modules` esperada.
   - `curl -sf http://ikeda-monolith:8080/ready` (desde dentro del clúster) → `200 OK` con `databases.<mod>: true` en todos los módulos.
   - `curl -sf https://api-qa.<dominio>/identity/.well-known/jwks.json` → devuelve JWK con `kid` configurado.
   - `curl -sf https://platform-bff-qa.<dominio>/health` → `status: "healthy"`, `identity.ok: true`.
   - Login en `https://portal-qa.<dominio>` → cookie `ikeda_bff_session` con flags `HttpOnly`, `Secure`, `SameSite=Lax`.
   - Verificación RLS: conectarse como `ikeda_app` y confirmar `SELECT * FROM clients;` devuelve `0` filas sin `app.current_tenant`.

---

## 3. Bases de Datos, Migraciones y Seguridad Multi-Tenant

### 3.1 Inventario de Bases de Datos y Migraciones Reales

Verificado contra `scripts/init-databases.sh` y `services/*-api/migrations/*.sql`:

| Base de Datos | Feature Cargo | En `lite` | En `full` | Migraciones actuales (`services/<mod>-api/migrations/`) |
| :--- | :--- | :---: | :---: | :--- |
| **`identity_db`** | `identity` *(obligatoria)* | Sí | Sí | **6 archivos:** `create_identity_schema`, `hardening_and_partial_unique`, `native_auth`, `auth_hardening`, `api_key_tenant_features`, `create_tenant_webhooks` |
| **`crm_db`** | `crm` | Sí | Sí | **5 archivos:** `create_crm_schema`, `rename_keycloak_user_id`, `add_custom_fields_and_tags`, `create_client_tags`, `harden_security_definer_grants` |
| **`events_db`** | `events` | Sí | Sí | **4 archivos:** `create_events_schema`, `security_and_operations`, `calendar_public_schedule`, `harden_security_definer_grants` |
| **`catalog_db`** | `catalog` | Sí | Sí | **4 archivos:** `create_catalog_schema`, `add_catalog_item_images`, `create_catalog_webhooks`, `harden_security_definer_grants` |
| **`bookings_db`** | `bookings` | Sí | Sí | **2 archivos:** `create_bookings_schema`, `harden_security_definer_grants` |
| **`content_db`** | `content` | Sí | Sí | **5 archivos:** `create_content_schema`, `drop_media_assets`, `create_site_sections`, `add_webhook_hybrid_modes`, `harden_security_definer_grants` |
| **`media_db`** | `media` | Sí | Sí | **2 archivos:** `create_media_schema`, `harden_security_definer_grants` |
| **`billing_db`** | `billing` | Sí | Sí | **5 archivos:** `create_billing_schema`, `create_platform_billing_webhooks`, `platform_billing_queries`, `platform_subscription_recurring`, `harden_rls_and_security_definer` |
| **`notifications_db`** | `notifications` | Sí | Sí | **1 archivo:** `create_notifications_schema` |
| **`telemetry_db`** | `telemetry` | No | Sí | **2 archivos:** `create_telemetry_schema`, `harden_security_definer_grants` |

> **Total:** 36 archivos SQL de migración (34 en perfil `lite`, 36 en perfil `full`).

---

### 3.2 Configuración Obligatoria de PostgreSQL y RLS (Invariante P0)

1. **Rol de aplicación dedicado (`ikeda_app`):**
   ```sql
   CREATE ROLE ikeda_app LOGIN PASSWORD '<strong-password>'
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
   ```
   **Nunca** conectar `ikeda-monolith` ni los microservicios como `postgres` (un superusuario omite RLS incluso con `FORCE ROW LEVEL SECURITY`).
2. **Aislamiento RLS en tablas:** Todas las tablas tenant-scoped declaran `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` con política `USING` y `WITH CHECK` sobre `NULLIF(current_setting('app.current_tenant', true), '')::uuid`. Cada repositorio Rust abre transacciones con `SELECT set_config('app.current_tenant', $1, true)` (`is_local = true`, seguro con poolers).
3. **Privilegios mínimos por base lógica (`grant_app_privileges` en `scripts/init-databases.sh`):**
   - `GRANT CONNECT ON DATABASE <db> TO ikeda_app;`
   - `GRANT USAGE ON SCHEMA public TO ikeda_app;`
   - `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ikeda_app;`
   - `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ikeda_app;`
   - `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ... TO ikeda_app;`
   - `GRANT EXECUTE` explícito sobre las **8 funciones `SECURITY DEFINER` pre-RLS** (según la DB donde existan):
     1. `public.authenticate_api_key(VARCHAR)` (`identity_db`)
     2. `public.auth_find_login_candidates(VARCHAR, VARCHAR)` (`identity_db`)
     3. `public.auth_resolve_refresh_token(VARCHAR)` (`identity_db`)
     4. `public.resolve_public_calendar(UUID)` (`events_db`)
     5. `public.resolve_billing_webhook_context(UUID, VARCHAR, VARCHAR)` (`billing_db`)
     6. `public.list_all_platform_subscriptions()` (`billing_db`)
     7. `public.ingest_unresolved_gateway_webhook_event(UUID, VARCHAR, VARCHAR, VARCHAR, BOOLEAN, VARCHAR, JSONB, TEXT, TIMESTAMPTZ)` (`billing_db`)
     8. `public.update_unresolved_gateway_webhook_status(UUID, VARCHAR, TEXT)` (`billing_db`)

> **Advertencia sobre `scripts/init-databases.sh`:** Las líneas 238–311 siembran un tenant determinístico (`demo-tenant`, UUID `11111111-1111-4111-8111-111111111111`), una API Key local (`ik_live_dev_tenant_portal_local_2026`) y usuarios `admin@demo.ikedadev.com` (`Admin123!`) / `staff@demo.ikedadev.com` (`Staff123!`). **Jamás ejecutar ese bloque de seed en `prod`**, y en `qa` reemplazarlo por un bootstrap controlado con credenciales rotadas.

---

### 3.3 Estrategia de Migraciones y Persistencia en K3s

- **Migraciones automáticas con `--migrate-only`:** `ikeda-monolith` incluye soporte nativo para `/app/ikeda-monolith --migrate-only` (invocado como `initContainer` en K3s antes de arrancar el pod principal), aplicando las migraciones SQLx embebidas de todos los módulos compilados en orden determinista (iniciando por `identity_db`) usando `MIGRATE_PG_HOST`/`MIGRATE_PG_USER`/`MIGRATE_PG_PASSWORD` (o fallback `*_DATABASE_URL`) y abortando fail-fast ante cualquier error.
- **Por qué no depender solo de `/docker-entrypoint-initdb.d/`:** PostgreSQL únicamente ejecuta `/docker-entrypoint-initdb.d/` cuando `PGDATA` está vacío (primer arranque). En deploys posteriores con nuevas migraciones SQL, ese script **no** vuelve a ejecutarse.
- **Estrategia recomendada en K3s + ArgoCD:**
  1. **Bootstrap inicial (DBs + rol `ikeda_app`):** Job idempotente (o `init-databases.sh` sin el bloque de seed dev) usando el rol privilegiado `postgres` (o un rol dedicado `ikeda_migrator` con `CREATEROLE` / dueño del schema).
  2. **Migraciones continuas (`PreSync` Hook de ArgoCD):** Un Kubernetes `Job` anotado con:
     ```yaml
     metadata:
       annotations:
         argocd.argoproj.io/hook: PreSync
         argocd.argoproj.io/hook-delete-policy: BeforeHookCreation
     ```
     que corra con `sqlx migrate run` (por cada DB habilitada, registrando estado en `_sqlx_migrations` para idempotencia estricta) seguido de la reaplicación de `GRANT` / `GRANT EXECUTE` a `ikeda_app`.
     > **Atención:** Las migraciones actuales en `services/*-api/migrations/` siguen el formato `YYYYMMDDNNNNNN_<desc>.sql` compatible con `sqlx-cli` (`sqlx migrate run --source services/<mod>-api/migrations --database-url <admin_url>`). Si usas `psql -f` en bucle sin tabla de tracking, re-ejecutar archivos no idempotentes fallará.
- **Persistencia y tuning de PostgreSQL en K3s:**
  - Usar `StatefulSet` con `volumeClaimTemplates` (`StorageClass: local-path` en K3s single-node, o `longhorn` / disco persistente en multi-node).
  - **Obligatorio en Kubernetes/K3s:** Definir `PGDATA=/var/lib/postgresql/data/pgdata` (subdirectorio dentro del punto de montaje `/var/lib/postgresql/data`) para evitar que `initdb` falle por la presencia de `lost+found` en volúmenes `ext4`.
  - **Permisos:** En `postgres:17-alpine`, el usuario `postgres` es UID/GID `70`. Configurar `securityContext.fsGroup: 70` en el Pod del StatefulSet.
  - **Dimensionamiento de conexiones:** `max_connections` debe ser `>= (módulos_compilados × MONOLITH_DB_MAX_CONNECTIONS × réplicas_monolito) + margen_admin (20)`. Ejemplo: `full` (10 módulos) × `4` × `2` réplicas + `20` = **`max_connections >= 100`** (en `docker-compose.lite.yml` está en `40` solo para 1 réplica local).
  - **Backups:** `CronJob` diario ejecutando `pg_dump --format=custom` por cada base lógica (`identity_db`, `billing_db`, etc.) + `pg_dumpall --globals-only`, cifrando y subiendo a un bucket R2/S3 externo al clúster con prueba periódica de restauración.

---

## 4. Upstash QStash y Tareas Asíncronas / Diferidas

### 4.1 Dónde se usa Upstash QStash en el código real

La plataforma centraliza la publicación y verificación de firma en `crates/ikeda-core/src/webhooks/{qstash.rs, scheduler.rs}`. Auditoría exacta por servicio:

| Servicio / Módulo | Uso real en el código | Endpoint Callback (Standalone) | Endpoint Callback (`ikeda-monolith`) | Comportamiento si QStash NO está configurado |
| :--- | :--- | :--- | :--- | :--- |
| **`identity-api`** | **Activo.** `QStashWebhookScheduler` para Deploy Hooks de ciclo de vida del tenant (`tenant_webhooks`, modo `DEBOUNCED >= 70s`, default `90s`, cuando cambian `features` o `status`). | `POST /v1/internal/qstash/flush-webhooks` | `POST /identity/v1/internal/qstash/flush-webhooks` | **`InMemoryWebhookScheduler`**: lanza `tokio::spawn` + `tokio::time::sleep` en proceso. |
| **`content-api`** *(1)* | **Activo.** `QStashScheduler` (`SchedulerPort`) para publicación programada de artículos (`schedule_publish`). | `POST /v1/internal/qstash/publish` | `POST /content/v1/internal/qstash/publish` | **`NoopScheduler`**: no ejecuta la publicación programada y deshabilita el callback (salvo que se pase `QSTASH_CURRENT_SIGNING_KEY`). |
| **`content-api`** *(2)* | **Activo.** `QStashWebhookScheduler` para Deploy Hooks CMS (`content_webhooks`, modo `DEBOUNCED`). | `POST /v1/internal/qstash/flush-webhooks` | `POST /content/v1/internal/qstash/flush-webhooks` | **`InMemoryWebhookScheduler`** en proceso. |
| **`catalog-api`** | **Activo.** `QStashWebhookScheduler` para Deploy Hooks de Catálogo (`catalog_webhooks`, modo `DEBOUNCED`). | `POST /v1/internal/qstash/flush-webhooks` | `POST /catalog/v1/internal/qstash/flush-webhooks` | **`InMemoryWebhookScheduler`** en proceso. |
| **`events-api`** | **No cableado aún.** Existe `services/events-api/src/infrastructure/qstash.rs` (`QStashScheduler` para `NotificationScheduler`), pero `services/events-api/src/lib.rs` **no lee `QSTASH_*` ni lo inyecta** en runtime (solo se usa en `tests/integration_tests.rs`). | *(No existe ruta de callback)* | *(No existe ruta de callback)* | N/A en runtime actual. |

---

### 4.2 Mecánica de Publicación y Verificación de Firma

- **Condición de activación:** En `identity-api`, `content-api` y `catalog-api`, QStash se habilita **solo cuando las 3 variables están definidas y no vacías**: `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY` y `PUBLIC_BASE_URL`.
- **Construcción automática de URLs en `ikeda-monolith`:** Todos los módulos leen la misma `PUBLIC_BASE_URL` (ej. `https://api-qa.example.com`) y `build_webhook_callback_url` (y la lógica equivalente en `content-api`) antepone automáticamente `opts.mount_prefix` (`/identity`, `/content`, `/catalog`). No hace falta duplicar variables por módulo.
- **Publicación saliente (`publish_qstash_delayed`):**
  - `POST {QSTASH_BASE_URL}/{callback_url}` (default `QSTASH_BASE_URL=https://qstash.upstash.io/v2/publish`)
  - Headers: `Authorization: Bearer {QSTASH_TOKEN}`, `Upstash-Delay: {delay_seconds}s`, `Upstash-Retries: 3`.
- **Verificación entrante (`verify_upstash_signature`):**
  - Los endpoints `/v1/internal/qstash/*` están explícitamente **fuera** de `require_feature_layer` y de JWT/API Key; autentican exclusivamente por el header `Upstash-Signature`.
  - Valida JWT `HS256` firmado con `QSTASH_CURRENT_SIGNING_KEY` (con fallback a `QSTASH_NEXT_SIGNING_KEY` para rotación sin downtime), exige `iss == "Upstash"`, valida `exp` (leeway `5s`) y verifica que el claim `body` coincida con `BASE64URL_NOPAD(SHA256(raw_body))`.

---

### 4.3 Configuración y Pruebas de QStash en QA sobre K3s (Vía Proxy en `portal/bff`)

- **Monolito en K3s vs. Local:**
  - En **K3s** (pods siempre vivos), `InMemoryWebhookScheduler` sí funciona para debounced webhooks con 1 réplica, **pero** cualquier reinicio/rollout del pod descarta timers en vuelo y la publicación programada de artículos en `content-api` queda inactiva (`NoopScheduler`). Por ello, para **QA realista y Producción** se recomienda habilitar QStash real.
- **Patrón recomendado en K3s (Cero Ingress hacia `ikeda-monolith`):**
  - `portal/bff` expone el proxy público `POST /webhooks/qstash/:service/v1/internal/qstash/:action` (fuera de `requireAuth`, análogo a `/webhooks/gateways/:provider`), con **allowlist estricta** (`identity/flush-webhooks`, `content/publish`, `content/flush-webhooks`, `catalog/flush-webhooks`), preservando el *raw body* byte-for-byte (`arrayBuffer()`) y reenviando `Upstash-Signature` + `Content-Type` hacia `${*_API_URL}/v1/internal/qstash/${action}`.
  - De este modo, `ikeda-monolith` (y los microservicios futuros) permanecen **100% privados (`ClusterIP`)** sin exponerse a Internet.
  - Upstash QStash entrega a las 4 rutas públicas sobre el dominio del BFF:
    - `POST https://platform-bff-qa.<dominio>/webhooks/qstash/identity/v1/internal/qstash/flush-webhooks`
    - `POST https://platform-bff-qa.<dominio>/webhooks/qstash/content/v1/internal/qstash/publish`
    - `POST https://platform-bff-qa.<dominio>/webhooks/qstash/content/v1/internal/qstash/flush-webhooks`
    - `POST https://platform-bff-qa.<dominio>/webhooks/qstash/catalog/v1/internal/qstash/flush-webhooks`
    *(Asegúrate de que Cloudflare/WAF/Bot Fight Mode no bloquee `User-Agent: Upstash-QStash` en `/webhooks/qstash/*` ni modifique el cuerpo raw del JSON, ya que alteraría el digest SHA-256 de `Upstash-Signature`).*
- **Tabla de configuración de `PUBLIC_BASE_URL` (Monolito vs. Microservicios vs. Híbrido):**

| Topología | `PUBLIC_BASE_URL` en Rust (`ConfigMap`) | `*_API_URL` en `portal/bff` (`ConfigMap`) | Resultado |
| :--- | :--- | :--- | :--- |
| **Monolito (`ikeda-monolith`)** | `https://platform-bff-qa.<dom>/webhooks/qstash` *(1 sola variable; `opts.mount_prefix` agrega `/identity`, `/content`, `/catalog`)* | `IDENTITY_API_URL=http://ikeda-monolith-svc:8080/identity`<br>`CONTENT_API_URL=http://ikeda-monolith-svc:8080/content`<br>`CATALOG_API_URL=http://ikeda-monolith-svc:8080/catalog` | Cero duplicación de prefijos; `ikeda-monolith` permanece 100% `ClusterIP`. |
| **Microservicios (standalone)** | `identity-api`: `https://platform-bff-qa.<dom>/webhooks/qstash/identity`<br>`content-api`: `https://platform-bff-qa.<dom>/webhooks/qstash/content`<br>`catalog-api`: `https://platform-bff-qa.<dom>/webhooks/qstash/catalog` | `IDENTITY_API_URL=http://identity-api-svc:8082`<br>`CONTENT_API_URL=http://content-api-svc:8086`<br>`CATALOG_API_URL=http://catalog-api-svc:8083` | Mismas 4 URLs públicas para QStash; transición transparente cambiando solo env vars. |
| **Híbrido** *(ej. `content-api` extraído)* | Monolito: `https://platform-bff-qa.<dom>/webhooks/qstash`<br>`content-api`: `https://platform-bff-qa.<dom>/webhooks/qstash/content` | `CONTENT_API_URL=http://content-api-svc:8086`<br>`IDENTITY_API_URL=http://ikeda-monolith-svc:8080/identity` | Cero cambios de código ni de Ingress. |

- **Cómo probarlo en QA:**
  1. Al arrancar `ikeda-monolith`, verificar en los logs JSON los 4 mensajes:
     - `Upstash QStash WebhookDelayScheduler enabled for identity-api.`
     - `Upstash QStash SchedulerPort enabled.`
     - `Upstash QStash WebhookDelayScheduler enabled for content-api.`
     - `Upstash QStash WebhookDelayScheduler enabled for catalog-api.`
  2. Probar rechazo de firma inválida: `curl -i -X POST https://platform-bff-qa.<dominio>/webhooks/qstash/content/v1/internal/qstash/publish -H "Content-Type: application/json" -d '{}'` → debe devolver `401 Unauthorized` (validado en Rust).
  3. Crear un Deploy Hook en modo `DEBOUNCED` (o programar un artículo a +2 min) y verificar en el panel de Upstash QStash que el mensaje se entrega con `200 OK` al endpoint correspondiente.

---

## 5. Catálogo Completo de Variables de Entorno (100% Verificado en Código)

> **Leyenda:** `Secret` = debe ir en Kubernetes `Secret` (cifrado en Git con SealedSecrets/SOPS/ESO). `ConfigMap` = configuración no sensible.

### 5.1 `ikeda-monolith` y `ikeda-core` (Runtime, Pools, Auth y Observabilidad)

| Variable | Leída en | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :--- | :---: | :--- | :---: | :--- |
| `HOST` | `ikeda-monolith`, todos los `*-api` (`main.rs`) | No | `0.0.0.0` | ConfigMap | Dirección IP de escucha del servidor Axum. |
| `PORT` | `ikeda-monolith`, todos los `*-api`, `media-api` | No | `8080` *(monolito)* / `8080–8090` *(standalone)* | ConfigMap | Puerto HTTP de escucha. En `media-api` también construye el default de `LOCAL_MEDIA_BASE_URL`. |
| `APP_ENV` | `identity-api` (`key_ring.rs`), `media-api`, `billing-api`, `notifications-api` | **Sí** | `development` *(Dockerfiles fijan `production`)* | ConfigMap | Entorno de ejecución. Si es `production` o `prod`: prohíbe `JWT_DEV_EPHEMERAL_KEY`, exige `BILLING_ENCRYPTION_KEY` y `NOTIFICATIONS_ENCRYPTION_KEY`, rechaza `LOCAL_MEDIA_SIGNING_SECRET` por defecto y fuerza fail-closed en webhooks de pasarelas sin `webhook_secret` en `billing-api`. |
| `NODE_ENV` | `identity-api` (`key_ring.rs`) | No | *(fallback de `APP_ENV`)* | ConfigMap | Fallback leído solo por `KeyRingConfig::from_env()` si `APP_ENV` no está definida. |
| `MONOLITH_DB_MAX_CONNECTIONS` | `ikeda-monolith/src/lib.rs` | Recomendada | `4` | ConfigMap | Máximo de conexiones por cada `PgPool` lógico en el monolito. Sobreescribe `DB_MAX_CONNECTIONS` de los módulos montados. |
| `IDENTITY_DATABASE_URL` | `ikeda-monolith`, `ikeda-core/src/runtime.rs` | **Sí** | `postgres://ikeda_app:ikeda_app_password@localhost:5432/identity_db?sslmode=disable` | **Secret** | URL PostgreSQL de `identity_db` (rol `ikeda_app` `NOBYPASSRLS`). Usada por `identity-api` y `CachedApiKeyValidator`. |
| `CRM_DATABASE_URL` | `ikeda-monolith` *(feature `crm`)* | **Sí** *(si activa)* | `.../crm_db?sslmode=disable` | **Secret** | URL PostgreSQL de `crm_db`. |
| `EVENTS_DATABASE_URL` | `ikeda-monolith` *(feature `events`)* | **Sí** *(si activa)* | `.../events_db?sslmode=disable` | **Secret** | URL PostgreSQL de `events_db`. |
| `CATALOG_DATABASE_URL` | `ikeda-monolith` *(feature `catalog`)* | **Sí** *(si activa)* | `.../catalog_db?sslmode=disable` | **Secret** | URL PostgreSQL de `catalog_db`. |
| `BOOKINGS_DATABASE_URL` | `ikeda-monolith` *(feature `bookings`)* | **Sí** *(si activa)* | `.../bookings_db?sslmode=disable` | **Secret** | URL PostgreSQL de `bookings_db`. |
| `CONTENT_DATABASE_URL` | `ikeda-monolith` *(feature `content`)* | **Sí** *(si activa)* | `.../content_db?sslmode=disable` | **Secret** | URL PostgreSQL de `content_db`. |
| `MEDIA_DATABASE_URL` | `ikeda-monolith` *(feature `media`)* | **Sí** *(si activa)* | `.../media_db?sslmode=disable` | **Secret** | URL PostgreSQL de `media_db`. |
| `TELEMETRY_DATABASE_URL` | `ikeda-monolith` *(feature `telemetry`)* | **Sí** *(si activa)* | `.../telemetry_db?sslmode=disable` | **Secret** | URL PostgreSQL de `telemetry_db`. |
| `BILLING_DATABASE_URL` | `ikeda-monolith` *(feature `billing`)* | **Sí** *(si activa)* | `.../billing_db?sslmode=disable` | **Secret** | URL PostgreSQL de `billing_db`. |
| `NOTIFICATIONS_DATABASE_URL` | `ikeda-monolith` *(feature `notifications`)* | **Sí** *(si activa)* | `.../notifications_db?sslmode=disable` | **Secret** | URL PostgreSQL de `notifications_db`. |
| `DATABASE_URL` | Todos los `*-api` en modo **standalone** | **Sí** *(solo standalone)* | `.../localhost:5432/<mod>_db?sslmode=disable` | **Secret** | URL PostgreSQL primaria cuando el servicio corre fuera de `ikeda-monolith`. Ignorada por el monolito en favor de `*_DATABASE_URL`. |
| `DB_MAX_CONNECTIONS` / `DATABASE_MAX_CONNECTIONS` | Todos los `*-api` en modo **standalone** | No | `10` | ConfigMap | Tamaño máximo de pool en modo standalone (`DB_MAX_CONNECTIONS` tiene prioridad sobre `DATABASE_MAX_CONNECTIONS`). |
| `CORS_ALLOWED_ORIGINS` | `ikeda-monolith/src/main.rs` | Recomendada | `*` (`Any`) | ConfigMap | Lista CSV de orígenes CORS permitidos en el monolito. En K3s fijar al origen del BFF/Web si se expone directamente. |
| `JWKS_URI` / `JWKS_URL` | `ikeda-monolith`, `ikeda-core/src/runtime.rs` | Solo híbrido / microservicios | *(vacío)* | ConfigMap | URL de `/.well-known/jwks.json`. **Dejar vacía** en monolito si `identity` está compilado (usa validación estática en proceso). Obligatoria en microservicios standalone de dominio. |
| `JWT_ISSUER` | `ikeda-monolith`, `ikeda-core`, `identity-api` | Recomendada | `ikeda-identity` | ConfigMap | Claim `iss` esperado y emitido en los JWT RS256. |
| `JWT_AUDIENCE` | `ikeda-monolith`, `ikeda-core`, `identity-api` | No | *(vacío / sin validación `aud`)* | ConfigMap | Claim `aud` opcional emitido y validado en JWT RS256. |
| `RUST_LOG` | `ikeda-core/src/observability/tracing.rs` | No | `info,tower_http=info,sqlx=warn` | ConfigMap | Filtro `EnvFilter` de `tracing`. |
| `LOG_FORMAT` | `ikeda-core/src/observability/tracing.rs` | No | `json` | ConfigMap | Formato de logs: `json` (Loki / Cloud Logging) o `pretty` (solo dev local). |

---

### 5.2 Módulo `identity-api` (Auth Nativo RS256 y Rate Limiting)

| Variable | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `JWT_KEY_ID` | Recomendada | `ikeda-key-1` | ConfigMap | `kid` activo publicado en `/.well-known/jwks.json` y en headers JWT. |
| `JWT_PRIVATE_KEY_PEM` | **Sí** *(o `*_FILE`)* | *(vacío)* | **Secret** | Llave privada RSA (`>= 2048` bits, PKCS#8 o PKCS#1) en PEM. Soporta `\n` escapados. Tiene prioridad sobre `JWT_PRIVATE_KEY_FILE`. |
| `JWT_PRIVATE_KEY_FILE` | **Sí** *(o `*_PEM`)* | *(vacío)* | **Secret** *(volumen montado)* | Ruta a archivo PEM de llave privada RSA (ideal en K3s montando un `Secret` en `/run/secrets/jwt-private.pem`). |
| `JWT_PREVIOUS_KEY_ID` | Solo en rotación | *(vacío)* | ConfigMap | `kid` de la llave anterior durante rotación sin downtime (debe diferir de `JWT_KEY_ID`). |
| `JWT_PREVIOUS_PUBLIC_KEY_PEM` | Solo en rotación | *(vacío)* | ConfigMap / Secret | Llave pública RSA anterior (SPKI/PKCS#1) para publicar simultáneamente en JWKS durante rotación. |
| `JWT_PREVIOUS_PUBLIC_KEY_FILE` | Solo en rotación | *(vacío)* | ConfigMap / Secret *(volumen)* | Ruta a archivo PEM de llave pública anterior. |
| `JWT_DEV_EPHEMERAL_KEY` | **No (`false` en QA/Prod)** | `false` | ConfigMap | Genera par RSA efímero en memoria. **Rechazado automáticamente** si `APP_ENV=production|prod`. |
| `ACCESS_TOKEN_TTL_SECS` | No | `900` *(15 min)* | ConfigMap | Tiempo de vida en segundos de los JWT de acceso. |
| `REFRESH_TOKEN_TTL_SECS` | No | `1209600` *(14 días)* | ConfigMap | Tiempo de vida en segundos de los refresh tokens opacos rotativos. |
| `AUTH_TRUST_FORWARDED_FOR` | Recomendada en K3s | `false` | ConfigMap | Si `true`/`1`, extrae IP de cliente desde `X-Forwarded-For` (detrás de Traefik/Cloudflare/BFF) para el rate limiter de login. |

*(También consume las 5 variables de QStash listadas en la sección 5.7).*

---

### 5.3 Módulos `content-api`, `catalog-api`, `crm-api`, `events-api`, `bookings-api`, `telemetry-api`

- **`crm-api`, `events-api`, `bookings-api`, `telemetry-api`:** No definen variables de entorno específicas de dominio adicionales más allá de `HOST`, `PORT`, `DATABASE_URL`/`*_DATABASE_URL`, `DB_MAX_CONNECTIONS`/`DATABASE_MAX_CONNECTIONS`, `IDENTITY_DATABASE_URL`, `JWKS_URI`/`JWKS_URL`, `JWT_ISSUER`, `JWT_AUDIENCE`, `RUST_LOG`, `LOG_FORMAT`.
- **`content-api` y `catalog-api`:**

| Variable | Servicio | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :--- | :---: | :--- | :---: | :--- |
| `PREVIEW_TOKEN_SECRET` | `content-api` | **Sí (`>= 32` bytes)** | *(vacío — aborta al arrancar sin `dev-auth`)* | **Secret** | Secreto HMAC-SHA256 para firmar tokens de preview de borradores (TTL 30 min). |
| `ALLOW_INSECURE_HTTP_URLS` | `content-api`, `catalog-api`, `billing-api` | No (`false` en Prod) | `false` | ConfigMap | Si `true`/`1` (en `billing-api` también `yes`), permite URLs `http://` en webhooks/imágenes/SEO. **Cuidado en `ikeda-monolith`**: es compartida por los 3 módulos. |

*(Tanto `content-api` como `catalog-api` también consumen las 5 variables de QStash de la sección 5.7).*

---

### 5.4 Módulo `media-api` (Cloudflare R2 / S3 y Cuotas)

| Variable | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `DEFAULT_MAX_STORAGE_BYTES` | No | `524288000` *(500 MiB)* | ConfigMap | Cuota máxima de almacenamiento por tenant (bytes). |
| `DEFAULT_MAX_FILE_SIZE_BYTES` | No | `5242880` *(5 MiB)* | ConfigMap | Tamaño máximo por archivo individual (bytes). |
| `R2_ACCOUNT_ID` | **Sí** *(en QA/Prod)* | *(vacío)* | ConfigMap / Secret | Account ID de Cloudflare R2 (las 5 variables `R2_*` principales deben estar presentes juntas para activar R2). |
| `R2_BUCKET_NAME` | **Sí** *(en QA/Prod)* | *(vacío)* | ConfigMap | Nombre del bucket R2/S3. |
| `R2_ACCESS_KEY_ID` | **Sí** *(en QA/Prod)* | *(vacío)* | **Secret** | Access Key ID SigV4 de R2/S3. |
| `R2_SECRET_ACCESS_KEY` | **Sí** *(en QA/Prod)* | *(vacío)* | **Secret** | Secret Access Key SigV4 de R2/S3. |
| `R2_PUBLIC_BASE_URL` | **Sí** *(en QA/Prod)* | *(vacío)* | ConfigMap | URL pública base (CDN/custom domain) desde donde se sirven los objetos subidos. |
| `R2_ENDPOINT_URL` | No | *(derivado de `R2_ACCOUNT_ID`)* | ConfigMap | Override opcional del endpoint S3 (útil para MinIO/Garage en K3s o tests). |
| `ALLOW_LOCAL_MEDIA_STORAGE` | **No (`false` en Prod)** | `false` | ConfigMap | Fallback de disco local para dev. Si R2 no está configurado y esto es `false`, el arranque aborta con error. |
| `LOCAL_MEDIA_BASE_URL` | Solo si local storage | `http://localhost:{PORT}{mount_prefix}/v1/media/local` | ConfigMap | Base URL pública para firmar uploads/descargas en modo almacenamiento local. |
| `LOCAL_MEDIA_DIR` | Solo si local storage | `/tmp/ikeda-media-local` | ConfigMap | Directorio en filesystem para archivos locales (requiere `emptyDir` o PVC si `readOnlyRootFilesystem: true`). |
| `LOCAL_MEDIA_SIGNING_SECRET` | Solo si local storage | `dev-local-media-hmac-secret-change-me` | **Secret** | Secreto HMAC (`>= 32` chars). Rechaza el default si `APP_ENV=production|prod`. |
| `LOCAL_CORS_ORIGIN` | Solo si local storage | `http://localhost:5173` | ConfigMap | Origen CORS permitido para el endpoint PUT local de medios. |

> **Hardening operativo recomendado en Cloudflare R2 (`media-qa.ikedadev.com` / `media.ikedadev.com`):**
> - **Response Header Transform Rule:** Inyectar `X-Content-Type-Options: nosniff` en todas las respuestas del custom domain de R2 (`media-qa.ikedadev.com` y `media.ikedadev.com`) como defensa en profundidad ante MIME sniffing en navegadores.
> - **R2 Object Lifecycle Rule:** Configurar una regla de ciclo de vida / expiración o job de reconciliación si en el futuro se separan prefijos temporales, y monitorear objetos huérfanos en estado `PENDING` que el cliente nunca confirmó (la verificación en `POST /v1/media/confirm` ya purga de inmediato los objetos rechazados por tamaño o magic bytes, y `get_usage` expira las reservas `PENDING` a los 15 minutos).

---

### 5.5 Módulo `billing-api` (Mercado Pago y Suscripciones SaaS)

| Variable | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `MERCADOPAGO_API_BASE_URL` | No | `https://api.mercadopago.com` *(interno del adapter)* | ConfigMap | Override de URL base de la API de Mercado Pago (útil para mocks/sandbox). |
| `BILLING_PUBLIC_WEBHOOK_BASE_URL` | **Sí** *(si usas Mercado Pago)* | *(vacío)* | ConfigMap | URL pública base de `billing-api` para construir `notification_url` de Mercado Pago (en monolito: `https://api-qa.<dom>/billing`). |
| `BILLING_OUTBOUND_WEBHOOK_URL` | Recomendada *(SaaS)* | *(vacío)* | ConfigMap | URL donde `billing-api` envía webhooks firmados HMAC-SHA256 de eventos de suscripción SaaS (ej. `https://platform-bff-qa.<dom>/internal/webhooks/billing`). |
| `BILLING_OUTBOUND_WEBHOOK_SECRET` | **Sí** *(si usas outbound)* | *(vacío)* | **Secret** | Secreto HMAC-SHA256 compartido con `portal/bff` (`>= 16` chars exigido por `portal/bff`). |
| `PLATFORM_COLLECTOR_TENANT_ID` | Recomendada *(SaaS)* | *(vacío)* | ConfigMap | UUID del tenant colector/plataforma (protegido contra auto-suspensión). |
| `ALLOW_INSECURE_HTTP_URLS` | No (`false` en Prod) | `false` | ConfigMap | Permite `http://` en webhooks outbound (compartida con `content-api` y `catalog-api` en el monolito). |

---

### 5.6 Módulo `notifications-api` (Email: Resend, Postmark, SMTP + Cifrado AES-256-GCM)

| Variable | Requerida en K3s | Default en código | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `NOTIFICATIONS_ENCRYPTION_KEY` | **Sí** *(obligatoria en `APP_ENV=production|prod`)* | Fallback dev hardcoded *(prohibido en prod)* | **Secret** | Passphrase para cifrar/descifrar credenciales de proveedores email por tenant con AES-256-GCM en `notifications_db`. |
| `ALLOW_INSECURE_SMTP` | No (`false` en Prod) | `false` | ConfigMap | Permite `SMTP_TLS_MODE=NONE` (solo para relays locales como Mailpit/Mailhog). |
| `RESEND_API_BASE_URL` | No | Default del adapter Resend | ConfigMap | Override de base URL para Resend API. |
| `POSTMARK_API_BASE_URL` | No | Default del adapter Postmark | ConfigMap | Override de base URL para Postmark API. |
| `PLATFORM_EMAIL_PROVIDER` | Opcional *(fallback global)* | *(vacío)* | ConfigMap | Proveedor email de fallback de plataforma si un tenant no configura el suyo: `resend`, `postmark` o `smtp`. |
| `PLATFORM_EMAIL_FROM` | Requerida si `PLATFORM_EMAIL_PROVIDER` está definida | *(vacío)* | ConfigMap | Dirección remitente por defecto del fallback de plataforma. |
| `PLATFORM_EMAIL_FROM_NAME` | No | *(vacío)* | ConfigMap | Nombre remitente opcional del fallback de plataforma. |
| `PLATFORM_EMAIL_REPLY_TO` | No | *(vacío)* | ConfigMap | Dirección `Reply-To` opcional del fallback de plataforma. |
| `RESEND_API_KEY` | Si `PLATFORM_EMAIL_PROVIDER=resend` | *(vacío)* | **Secret** | API Key de Resend para fallback de plataforma. |
| `POSTMARK_SERVER_TOKEN` | Si `PLATFORM_EMAIL_PROVIDER=postmark` | *(vacío)* | **Secret** | Server Token de Postmark para fallback de plataforma. |
| `POSTMARK_MESSAGE_STREAM` | No *(Postmark)* | `outbound` | ConfigMap | Message Stream de Postmark para fallback de plataforma. |
| `SMTP_HOST` | Si `PLATFORM_EMAIL_PROVIDER=smtp` | *(vacío)* | ConfigMap | Hostname del servidor SMTP para fallback de plataforma. |
| `SMTP_PORT` | No *(SMTP)* | `587` (`STARTTLS`), `465` (`TLS`), `1025` (`NONE`) | ConfigMap | Puerto SMTP. |
| `SMTP_TLS_MODE` | No *(SMTP)* | `STARTTLS` | ConfigMap | Modo TLS SMTP: `STARTTLS`, `TLS` o `NONE`. |
| `SMTP_USERNAME` | No *(SMTP)* | *(vacío)* | **Secret** / ConfigMap | Usuario de autenticación SMTP. |
| `SMTP_PASSWORD` | No *(SMTP)* | *(vacío)* | **Secret** | Contraseña de autenticación SMTP. |

---

### 5.7 Upstash QStash (Compartidas por `identity-api`, `content-api`, `catalog-api`)

| Variable | Requerida para QStash | Default en código | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `QSTASH_TOKEN` | **Sí** | *(vacío)* | **Secret** | Bearer token de publicación de Upstash QStash. |
| `QSTASH_CURRENT_SIGNING_KEY` | **Sí** | *(vacío)* | **Secret** | Clave HS256 principal para verificar el header `Upstash-Signature` en callbacks. |
| `QSTASH_NEXT_SIGNING_KEY` | Recomendada | *(vacío)* | **Secret** | Clave HS256 secundaria para rotación sin downtime en Upstash. |
| `QSTASH_BASE_URL` | No | `https://qstash.upstash.io/v2/publish` | ConfigMap | Endpoint base de publicación de QStash. |
| `PUBLIC_BASE_URL` | **Sí** | *(vacío)* | ConfigMap | URL pública HTTPS base alcanzable por Upstash QStash. Vía proxy BFF: `https://platform-bff-qa.<dom>/webhooks/qstash` en `ikeda-monolith`, o `https://platform-bff-qa.<dom>/webhooks/qstash/<modulo>` en microservicios standalone. |

---

### 5.8 `portal/bff` (`portal/bff/src/config.ts` y CLI `seed.ts`)

| Variable | Requerida en K3s | Default en código (`config.ts`) | Tipo K8s | Descripción |
| :--- | :---: | :--- | :---: | :--- |
| `PORT` | Recomendada | `4000` *(OJO: `portal/bff/Dockerfile` fija `ENV PORT=8080`)* | ConfigMap | Puerto HTTP del BFF. Fijar explícitamente (ej. `4000` o `8080`) para alinear con el `Service` K8s. |
| `BFF_PUBLIC_URL` | **Sí** | `http://localhost:4000` | ConfigMap | URL pública HTTPS del BFF (ej. `https://platform-bff-qa.<dom>`). Si comienza con `https://`, activa automáticamente `Secure` en la cookie de sesión. |
| `WEB_APP_URL` | **Sí** | `http://localhost:5173` | ConfigMap | URL pública de `portal/web` (ej. `https://portal-qa.<dom>`). |
| `CORS_ORIGIN` | **Sí** | `http://localhost:5173` | ConfigMap | Lista CSV de orígenes permitidos. **Prohibido `*`** (el proceso aborta con `exit(1)` en validación Zod). |
| `SESSION_COOKIE_NAME` | No | `ikeda_bff_session` | ConfigMap | Nombre de la cookie `HttpOnly` de sesión BFF. |
| `PLATFORM_ADMIN_API_KEY` | Recomendada | *(vacío / opcional)* | **Secret** | API Key privilegiada usada **únicamente** en `routes/settings.ts` (cuando `authMethod === 'session'`), sync interno de webhook de billing y CLI seed. |
| `BILLING_OUTBOUND_WEBHOOK_SECRET` | Si usas billing SaaS | *(vacío / mín. 16 chars)* | **Secret** | Secreto HMAC-SHA256 compartido con `billing-api` para autenticar `POST /internal/webhooks/billing`. |
| `PLATFORM_COLLECTOR_TENANT_ID` | Si usas billing SaaS | *(vacío / UUID)* | ConfigMap | UUID del tenant colector protegido contra auto-suspensión por webhook. |
| `NOTIFICATIONS_API_URL` | **Recomendado** | `http://ikeda-monolith-svc:8080/notifications` | ConfigMap | Activa `NotificationsApiSubscriptionHook` para envío automático de correos de facturación SaaS (`expiring_soon`, `past_due`, `suspended`, `reactivated`). |
| `IDENTITY_API_URL` | **Sí** | `http://localhost:8082` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/identity`. |
| `CRM_API_URL` | **Sí** | `http://localhost:8081` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/crm`. |
| `EVENTS_API_URL` | **Sí** | `http://localhost:8080` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/events`. |
| `CATALOG_API_URL` | **Sí** | `http://localhost:8083` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/catalog`. |
| `BOOKINGS_API_URL` | **Sí** | `http://localhost:8084` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/bookings`. |
| `TELEMETRY_API_URL` | **Sí** | `http://localhost:8085` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/telemetry` *(si `telemetry` no está compilado, responde 404 y BFF/Web lo degradan limpiamente)*. |
| `CONTENT_API_URL` | **Sí** | `http://localhost:8086` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/content`. |
| `MEDIA_API_URL` | **Sí** | `http://localhost:8087` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/media`. |
| `BILLING_API_URL` | **Sí** | `http://localhost:8088` | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/billing`. |
| `NOTIFICATIONS_API_URL` | Recomendada | *(opcional; fallback a `EMAIL_API_URL` o no-op)* | ConfigMap | En K3s con monolito: `http://ikeda-monolith:8080/notifications`. |
| `EMAIL_API_URL` | No *(alias legacy)* | *(opcional)* | ConfigMap | Alias retrocompatible de `NOTIFICATIONS_API_URL`. |
| `NODE_ENV` | Automática en Dockerfile | `production` *(en `Dockerfile`)* | ConfigMap | Modo runtime de Node.js. |
| *(CLI `src/seed.ts`)* `MONOLITH_URL`, `SEED_MODE`, `TENANT_API_KEY` | Solo ejecución manual de seed | `http://localhost:8080`, *(vacío)*, *(vacío)* | CLI / Secret | Leídas únicamente por `portal/bff/src/seed.ts` al poblar datos demo (`SEED_MODE=lite`). No las usa el servidor HTTP del BFF. |

---

### 5.9 `portal/web` (Variables de Build Vite)

| Variable | Momento | Default en código | Descripción |
| :--- | :---: | :--- | :--- |
| `VITE_BFF_URL` | **Build-time** (`npm run build`) | `http://localhost:4000` | Única variable de entorno del frontend (`portal/web/src/api/bffClient.ts`). Se incrusta en el bundle estático; en Cloudflare Pages configurar por branch (`qa` → `https://platform-bff-qa.<dom>`, `main` → `https://platform-bff.<dom>`). |
| `import.meta.env.DEV` | **Automática (Vite)** | `false` en `vite build` | Usada en `src/utils/url.ts` (permitir `http://` local) y `src/views/LoginView.tsx` (atalaya/hints dev). Siempre `false` en builds de producción/QA. |

---

### 5.10 Scripts de Infraestructura y Discrepancias Detectadas en el Repo

**Variables de `scripts/init-databases.sh` (Bootstrap PostgreSQL):**
`POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` (Secret), `IKEDA_APP_USER` (default `ikeda_app`), `IKEDA_APP_PASSWORD` (Secret, default `ikeda_app_password`), `IKEDA_FEATURES` (resuelve DBs desde `lite`/`full`/CSV), `IKEDA_DATABASES` (override explícito separado por espacios), `LOCAL_DEV_API_KEY` (solo seed local). En `docker-compose.lite.yml` perfil `tunnel` también existe `CLOUDFLARE_TUNNEL_TOKEN` (Secret).

**Variables presentes en `.env.example` o `docker-compose*` que NO son leídas por el código actual (evitar confusión):**
1. `DATABASE_MIN_CONNECTIONS` (aparece en `events-api/.env.example`, `content-api/.env.example`, `media-api/.env.example`, `docker-compose.yml` y `deploy/k8s/base/configmap.yaml`): **ningún crate Rust la lee** (`min_connections` está fijo en `1` para pools eager en `ikeda-monolith`).
2. `ENVIRONMENT` y `QSTASH_URL` (en `services/events-api/.env.example`): **no leídas** por código (las reales son `APP_ENV` y `QSTASH_BASE_URL`).
3. `QSTASH_TOKEN` en `events-api` (en `docker-compose.yml`): **no leída** todavía por `services/events-api/src/lib.rs`.
4. `NOTIFICATIONS_ENCRYPTION_KEY` y `ALLOW_INSECURE_SMTP` pasadas al servicio `portal-bff` en `docker-compose.lite.yml` (líneas 143–144): **`portal/bff` no las lee**; corresponden exclusivamente a `ikeda-monolith` (`notifications-api`).

---

## 6. Riesgos Operativos, Trampas Comunes y Checklist de Producción

### 6.1 Trampas Comunes en K3s / ArgoCD (Basadas en el Código Real)

1. **`PGDATA` y `lost+found` en PVC de PostgreSQL:** Montar el PVC directo en `/var/lib/postgresql/data` sin configurar `PGDATA=/var/lib/postgresql/data/pgdata` y `fsGroup: 70` provoca `CrashLoopBackOff` en el primer arranque.
2. **Desalineación de `PORT` en `portal-bff`:** `portal/bff/Dockerfile` fija `ENV PORT=8080`, mientras `config.ts` y `docker-compose.lite.yml` usan `4000`. Define explícitamente `PORT` en el `ConfigMap` de K8s y hazlo coincidir con `containerPort` y `Service.targetPort`.
3. **Escalar `portal-bff` a `replicas > 1` sin Redis:** `MemorySessionStore` guarda sesiones en RAM del proceso; múltiples réplicas sin store compartido ni sticky sessions romperán el login.
4. **`readOnlyRootFilesystem: true` + `media-api` local:** Si `media-api` usa almacenamiento local (`ALLOW_LOCAL_MEDIA_STORAGE=true`), escribirá en `LOCAL_MEDIA_DIR` (`/tmp/ikeda-media-local`) y fallará si no montas un volumen `emptyDir` en `/tmp`. En QA/Prod usa siempre **Cloudflare R2** con `ALLOW_LOCAL_MEDIA_STORAGE=false`.
5. **Probes mal configuradas en `ikeda-monolith`:** Usa `/health` para `livenessProbe` y `/ready` para `readinessProbe`. **Nunca** pongas `/ready` en `livenessProbe`, o un microcorte de PostgreSQL provocará reinicios en cascada del monolito.
6. **Fallo de arranque por secretos obligatorios en `APP_ENV=production`:** Recuerda que `services/ikeda-monolith/Dockerfile` fija `ENV APP_ENV=production`. Si falta `JWT_PRIVATE_KEY_PEM`/`FILE`, `PREVIEW_TOKEN_SECRET` (`>= 32` bytes), `NOTIFICATIONS_ENCRYPTION_KEY`, o credenciales `R2_*` (con `ALLOW_LOCAL_MEDIA_STORAGE=false`), el pod abortará inmediatamente al arrancar (comportamiento fail-closed deseado).
7. **Cookies y CORS entre `portal/web` y `portal/bff`:**
   - `CORS_ORIGIN` en `portal/bff` no acepta `*` (aborta al iniciar).
   - `BFF_PUBLIC_URL` debe usar `https://` para habilitar el flag `Secure` en `ikeda_bff_session`.
   - Al usar `SameSite=Lax`, alojar `portal-qa.midominio.com` y `platform-bff-qa.midominio.com` bajo el mismo dominio registrable evita bloqueos de cookies third-party en navegadores modernos.
8. **Efecto compartido de `ALLOW_INSECURE_HTTP_URLS` en `ikeda-monolith`:** Si configuras `BILLING_OUTBOUND_WEBHOOK_URL=http://portal-bff:4000/internal/webhooks/billing` (HTTP interno) y activas `ALLOW_INSECURE_HTTP_URLS=true`, también relajarás la exigencia de HTTPS en `content-api` y `catalog-api`. En `prod`, apunta `BILLING_OUTBOUND_WEBHOOK_URL` al endpoint HTTPS del BFF (o mantén `ALLOW_INSECURE_HTTP_URLS=false`).
9. **Agotamiento de conexiones PostgreSQL:** En `full` (10 módulos) con `MONOLITH_DB_MAX_CONNECTIONS=4`, cada réplica puede consumir hasta 40 conexiones. Si escalas `ikeda-monolith` a 2–3 réplicas sin subir `max_connections` (o sin PgBouncer), aparecerán errores de `too many clients`.
10. **Feature `dev-auth`:** Verificar que ningún `Dockerfile` ni workflow de CI compile con `--features ikeda-core/dev-auth`.

---

### 6.2 Checklist de Promoción `qa` → `prod`

- [ ] **Imágenes inmutables:** Todos los manifiestos de `overlays/prod/` usan tags `prod-<short-sha>` (cero `:latest`) y build sin `dev-auth`.
- [ ] **ArgoCD Sync Policy:** `prod` con sync manual o aprobación explícita por PR; `PreSync` Hook de migraciones probado primero en `qa`.
- [ ] **Aislamiento total de secretos:** Par RSA RS256 exclusivo de `prod`, contraseñas DB distintas, `PREVIEW_TOKEN_SECRET` (`>= 32` B), `NOTIFICATIONS_ENCRYPTION_KEY`, `BILLING_OUTBOUND_WEBHOOK_SECRET` (`>= 16` B), bucket R2 exclusivo de `prod`, llaves Upstash QStash exclusivas de `prod`.
- [ ] **Endurecimiento de flags:** `APP_ENV=production`, `JWT_DEV_EPHEMERAL_KEY=false`, `ALLOW_LOCAL_MEDIA_STORAGE=false`, `ALLOW_INSECURE_HTTP_URLS=false`, `ALLOW_INSECURE_SMTP=false`, `AUTH_TRUST_FORWARDED_FOR=true`, `LOG_FORMAT=json`.
- [ ] **PostgreSQL y RLS:** Rol `ikeda_app` verificado con `rolbypassrls = false` y `rolsuper = false`; sin tenant/usuarios demo de `init-databases.sh`; `PGDATA` en subdirectorio; backups automatizados a R2/S3 y prueba de restore validada.
- [ ] **Ingresses y Superficie de Ataque:** `ikeda-monolith` expone públicamente solo callbacks firmados (`/v1/internal/qstash/*`, `/billing/v1/webhooks/gateways/*`), JWKS (`/identity/.well-known/jwks.json`) y rutas públicas opt-in necesarias; TLS activo y `BFF_PUBLIC_URL` en `https://`.
- [ ] **CronJob SaaS Billing:** `CronJob` de `POST /billing/v1/platform-subscriptions/process-due` configurado en `ikeda-prod` (si aplica facturación SaaS) y probado en `qa`.
- [ ] **Plan de rotación de llaves:** Llave pública RSA inicial respaldada para permitir rotación sin downtime (`JWT_PREVIOUS_KEY_ID` + `JWT_PREVIOUS_PUBLIC_KEY_FILE`) y `QSTASH_NEXT_SIGNING_KEY` configurada.


---

## CronJob nativo de K3s para Facturación SaaS (`process-due` + `notify-expiring`)

En lugar de depender de un runner externo, puedes ejecutar la evaluación diaria de mora/suspensión y los recordatorios de vencimiento directamente por la red interna del clúster (sin exponer `ikeda-monolith` a internet). Parametrizando `BILLING_API_URL` y `BFF_INTERNAL_URL` desde un `ConfigMap`, el mismo manifiesto funciona hoy en **Monolito** (`http://ikeda-monolith-svc:8080/billing`) y mañana en **Microservicios** (`http://billing-api-svc:8088`) sin reescribir el `CronJob`:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: platform-billing-cron-config
  namespace: ikeda-prod
data:
  # Monolito:      http://ikeda-monolith-svc:8080/billing
  # Microservicio: http://billing-api-svc:8088
  BILLING_API_URL: "http://ikeda-monolith-svc:8080/billing"
  BFF_INTERNAL_URL: "http://portal-bff-svc:4000"
  GRACE_PERIOD_DAYS: "3"
  DAYS_AHEAD: "7"
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: platform-billing-daily
  namespace: ikeda-prod
spec:
  schedule: "0 6 * * *" # 06:00 UTC diario
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 3
  jobTemplate:
    spec:
      backoffLimit: 2
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: billing-cron
              image: curlimages/curl:8.11.1
              securityContext:
                runAsNonRoot: true
                runAsUser: 10001
                allowPrivilegeEscalation: false
                readOnlyRootFilesystem: true
              envFrom:
                - configMapRef:
                    name: platform-billing-cron-config
              env:
                - name: PLATFORM_ADMIN_API_KEY
                  valueFrom:
                    secretKeyRef:
                      name: ikeda-platform-secrets
                      key: PLATFORM_ADMIN_API_KEY
              command:
                - /bin/sh
                - -ec
                - |
                  echo "[1/2] Evaluating due SaaS subscriptions..."
                  curl --fail --silent --show-error -X POST \
                    "${BILLING_API_URL%/}/v1/platform-subscriptions/process-due" \
                    -H "X-Api-Key: ${PLATFORM_ADMIN_API_KEY}" \
                    -H "Content-Type: application/json" \
                    -d "{\"grace_period_days\": ${GRACE_PERIOD_DAYS:-3}}"
                  echo ""
                  echo "[2/2] Dispatching expiring_soon reminders..."
                  curl --fail --silent --show-error -X POST \
                    "${BFF_INTERNAL_URL%/}/internal/cron/notify-expiring" \
                    -H "X-Api-Key: ${PLATFORM_ADMIN_API_KEY}" \
                    -H "Content-Type: application/json" \
                    -d "{\"days_ahead\": ${DAYS_AHEAD:-7}}"
                  echo ""
```

> **Webhooks de Mercado Pago en K3s:** Configura `BILLING_PUBLIC_WEBHOOK_BASE_URL` en `ikeda-monolith` y el Dashboard de Mercado Pago apuntando a `https://<tu-dominio-bff>/webhooks/gateways/mercadopago`. El BFF reenvía el raw body intacto y las firmas HMAC hacia `http://ikeda-monolith-svc:8080/billing/v1/webhooks/gateways/mercadopago`, manteniendo el monolito 100% interno.


---

## Migraciones Automáticas de Base de Datos (SQLx → Neon)

El workflow [`.github/workflows/db-migrations.yml`](../.github/workflows/db-migrations.yml) ejecuta `sqlx migrate run` automáticamente al hacer `push` a `develop` (`qa`) o `main` (`prod`) cuando cambian archivos bajo `services/*-api/migrations/**` (o manualmente vía `workflow_dispatch` seleccionando `stage` y `module`).

### Configuración en GitHub Environments (`qa` y `prod`)

Configura únicamente **1 variable y 1 secreto** por Environment (Settings → Environments → `qa` / `prod`):

| Tipo | Nombre | Valor | Notas |
| :--- | :--- | :--- | :--- |
| **Variable** | `DB_MIGRATIONS_ENABLED` | `true` | Gate de activación por entorno. Enciende primero `qa` y deja `prod` en `false` (o sin definir) hasta validar. |
| **Secret** | `NEON_MIGRATION_BASE_URL` | `postgres://<owner>:<pass>@<host-directo>` | **Sin `-pooler`**, sin `/` final y sin nombre de DB. El workflow construye `${BASE_URL}/${mod}_db?sslmode=require` en memoria sin imprimirlo en logs y falla rápido si detecta `-pooler`. |

- Por defecto migra los 9 módulos de `lite` (`identity`, `crm`, `events`, `catalog`, `bookings`, `content`, `media`, `billing`, `notifications`) y suma `telemetry` automáticamente si `vars.MONOLITH_FEATURES == 'full'`.
- **Importante para funciones `SECURITY DEFINER`:** Toda migración nueva que cree o reemplace una función `SECURITY DEFINER` debe incluir en el mismo `.sql` el bloque idempotente `REVOKE ALL FROM PUBLIC` y `GRANT EXECUTE ... TO ikeda_app;` (protegido con `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ikeda_app')`) para que el rol de runtime `ikeda_app` (`NOBYPASSRLS`) pueda invocarla inmediatamente tras la migración.
