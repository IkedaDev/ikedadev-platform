# Guía Técnica: Monolito Modular (`ikeda-monolith`) y Builds Personalizados para Clientes

Esta guía documenta cómo compilar, ejecutar y entregar versiones personalizadas del monolito modular **`services/ikeda-monolith`** desde el monorepo único de `ikedadev-platform` sin duplicar lógica ni romper el aislamiento multi-tenant (PostgreSQL RLS).

---

## 1. Arquitectura de Features (`Cargo.toml`)

`services/ikeda-monolith` es una cáscara delgada que ensambla los routers Axum de los microservicios Rust seleccionados en tiempo de compilación mediante **Cargo Features**. Comparte **una sola instancia** de `CachedApiKeyValidator` y **una sola instancia** de `JwksJwtValidator` (en proceso), con límite de conexiones por base lógica (`MONOLITH_DB_MAX_CONNECTIONS=4` por defecto).

| Feature / Perfil | Módulos incluidos | Prefijos HTTP | Bases PostgreSQL requeridas |
| :--- | :--- | :--- | :--- |
| **`lite`** *(default)* | `identity`, `crm`, `events`, `catalog`, `bookings`, `content`, `media`, `billing`, `notifications`, `offers` (**10 módulos**) | `/identity`, `/crm`, `/events`, `/catalog`, `/bookings`, `/content`, `/media`, `/billing`, `/notifications`, `/offers` | `identity_db`, `crm_db`, `events_db`, `catalog_db`, `bookings_db`, `content_db`, `media_db`, `billing_db`, `notifications_db`, `offers_db` |
| **`full`** | `lite` + `telemetry` (**11 módulos**) | Todos los anteriores + `/telemetry` | Las 10 de `lite` + `telemetry_db` |
| **`identity`** *(obligatorio para Auth Nativo)* | Tenants, API Keys, Usuarios, Auth Nativo RS256/JWKS | `/identity` | `identity_db` |
| **`crm`** | Clientes y búsqueda `Criteria` | `/crm` | `crm_db` |
| **`events`** | Calendarios, recurrencias y disponibilidad | `/events` | `events_db` |
| **`catalog`** | Categorías, servicios, productos, variantes y bundles | `/catalog` | `catalog_db` |
| **`bookings`** | Reservas con snapshots e idempotencia *(para flujo completo en BFF requiere `events` + `catalog` + `crm`)* | `/bookings` | `bookings_db` |
| **`content`** | Headless CMS (artículos TipTap, revisiones, taxonomías, webhooks SSG) | `/content` | `content_db` |
| **`media`** | Biblioteca de medios transversal (R2 / local dev HMAC) | `/media` | `media_db` |
| **`billing`** | Facturación multi-moneda, suscripciones de clientes y SaaS, Mercado Pago (AES-256-GCM) | `/billing` | `billing_db` |
| **`notifications`** | Notificaciones agnósticas (Email: Resend, Postmark, SMTP), plantillas e idempotencia (AES-256-GCM) | `/notifications` | `notifications_db` |
| **`offers`** | Promociones, cupones, horarios Happy Hour, evaluación de descuentos, canjes y Deploy Hooks | `/offers` | `offers_db` |
| **`telemetry`** *(opcional)* | Eventos `TRACKING`/`AUDIT`, timeline y métricas | `/telemetry` | `telemetry_db` |

> **Regla de oro:** Incluye siempre `identity` en cualquier build monolito que use Auth Nativo. Si un módulo no se compila, su prefijo responde `404 Not Found`.

---

## 2. Cómo se adapta todo el stack automáticamente a `IKEDA_FEATURES`

1. **PostgreSQL (`scripts/init-databases.sh` + `docker-compose.lite.yml`):**
   - `init-databases.sh` lee `IKEDA_FEATURES` (o `IKEDA_DATABASES` si se define explícitamente) y crea, migra y otorga permisos `NOBYPASSRLS` (`ikeda_app`) **exactamente** para las bases de los módulos compilados.
   - > **Importante:** PostgreSQL solo ejecuta `/docker-entrypoint-initdb.d/` cuando el volumen de datos está vacío. Si cambias de un perfil menor (ej. `identity,crm`) a uno mayor (ej. `lite` o `full`) en local, ejecuta `docker compose -f docker-compose.lite.yml down -v` antes de `up -d --build`.
2. **Portal BFF (`portal/bff`):**
   - `GET /health` exige que `identity` esté saludable (`200`) y que **todos los módulos montados** respondan `200`; cualquier módulo no compilado que responda `404` se reporta como `{ ok: false, status: 404 }` sin degradar el estado global (`status: "healthy"`).
   - `GET /api/dashboard` usa `Promise.allSettled` y nunca falla aunque falten `crm`, `catalog` o `bookings`.
3. **Portal Web (`portal/web`):**
   - `resolveEffectiveFeatures(tenantFeatures, health)` en `src/auth/permissions.ts` cruza `tenants.config.features` con `health.upstreams`.
   - Todo módulo cuyo upstream devuelva `404` se **oculta automáticamente del Sidebar**, bloquea el acceso directo a la ruta (redirige a `Inicio`) y desactiva `tracker.trackPageView` si `telemetry` no está compilado.
4. **Seed (`portal/bff/src/seed.ts`):**
   - Detecta automáticamente si está corriendo contra microservicios (`:8082`) o contra `ikeda-monolith` (`:8080/identity`), o puede forzarse con `npm run seed:lite` (`--lite`).
   - Sondea `/health` de cada módulo y **omite limpiamente** el seed de cualquier módulo no compilado.

---

## 3. Ejecución local por plataforma (Bash vs PowerShell)

### Linux / macOS / Git Bash
```bash
# 1. Perfil Lite por defecto (10 módulos incluyendo billing, notifications y offers; sin telemetry)
docker compose -f docker-compose.lite.yml up -d --build

# 2. Perfil Full (11 módulos incluyendo telemetry)
docker compose -f docker-compose.lite.yml down -v
IKEDA_FEATURES="full" docker compose -f docker-compose.lite.yml up -d --build

# 3. Perfil personalizado (ej. solo Auth + CRM + CMS + Medios)
docker compose -f docker-compose.lite.yml down -v
IKEDA_FEATURES="identity,crm,content,media" docker compose -f docker-compose.lite.yml up -d --build

# 4. Poblar datos demo (funciona con cualquier combinación de features)
cd portal/bff && npm run seed:lite
```

### Windows PowerShell
En PowerShell **no** se usa `VAR="valor" comando`; debes asignar `$env:IKEDA_FEATURES` antes:
```powershell
docker compose -f docker-compose.lite.yml down -v
$env:IKEDA_FEATURES = "identity,crm,content,media"
docker compose -f docker-compose.lite.yml up -d --build

cd portal\bff
npm run seed:lite
```

---

## 4. Playbook de Entrega: Builds Monolito Compilados para Clientes

Cuando un cliente contrata una combinación específica de módulos (por ejemplo, una clínica que solo necesita `identity,crm,events,catalog,bookings`, o un portal editorial que solo necesita `identity,content,media`), **nunca entregues el código fuente ni compiles en el servidor del cliente**. Genera imágenes inmutables y etiquetadas por cliente y versión.

### Paso 1: Definir el perfil del cliente y compilar la imagen Docker
Usa el único `services/ikeda-monolith/Dockerfile` (multi-stage `cargo-chef`, usuario no-root `appuser` UID `10001`, sin `dev-auth`):

```bash
# Ejemplo A — Cliente "Clínica Alpha" (Agenda + CRM + Catálogo + Reservas + CMS + Medios)
docker buildx build \
  --platform linux/amd64 \
  -f services/ikeda-monolith/Dockerfile \
  --build-arg FEATURES="lite" \
  -t ghcr.io/ikedadev/ikeda-monolith-clinica-alpha:v1.0.0 \
  --push .

# Ejemplo B — Cliente "Editorial Beta" (Solo Auth + CMS + Medios, imagen mínima para VPS ARM64)
docker buildx build \
  --platform linux/arm64 \
  -f services/ikeda-monolith/Dockerfile \
  --build-arg FEATURES="identity,content,media" \
  -t ghcr.io/ikedadev/ikeda-monolith-editorial-beta:v1.0.0 \
  --push .

# Compilar también la imagen del BFF (única imagen agnóstica reutilizable por todos los clientes)
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f portal/bff/Dockerfile \
  -t ghcr.io/ikedadev/portal-bff:v1.0.0 \
  --push ./portal/bff
```

### Paso 2: Generar llaves RS256 dedicadas para el cliente
Cada cliente/entorno DEBE tener su propio par RSA de 2048 bits (nunca reutilices llaves entre clientes ni habilites `JWT_DEV_EPHEMERAL_KEY` en producción):

```bash
# Generar llave privada PKCS#8 PEM
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out client-jwt-private.pem

# Extraer llave pública (guardar para futura rotación sin downtime)
openssl rsa -in client-jwt-private.pem -pubout -out client-jwt-public.pem
```

**Rotación sin downtime (`kid`):**
1. Genera el nuevo par `v2` (`JWT_KEY_ID=client-key-2`, `JWT_PRIVATE_KEY_FILE=/run/secrets/jwt-v2.pem`).
2. Configura `JWT_PREVIOUS_KEY_ID=client-key-1` y `JWT_PREVIOUS_PUBLIC_KEY_FILE=/run/secrets/jwt-v1.pub.pem`.
3. Reinicia `ikeda-monolith`: `/.well-known/jwks.json` publicará ambas llaves públicas y los tokens activos de `v1` seguirán siendo válidos hasta expirar (15 min).
4. Pasados 20 minutos, elimina las variables `JWT_PREVIOUS_*`.

### Paso 3: Checklist de Hardening antes de entregar al cliente
- `APP_ENV=production` y `JWT_DEV_EPHEMERAL_KEY=false` (el binario abortará al arrancar si falta la llave privada RSA).
- `CORS_ORIGIN` y `WEB_APP_URL` apuntando estrictamente al dominio HTTPS del cliente (jamás `*`).
- `BFF_PUBLIC_URL=https://api.<cliente>.com` (activa automáticamente `Secure` en la cookie `HttpOnly`).
- Contraseñas fuertes para `POSTGRES_PASSWORD`, `IKEDA_APP_PASSWORD`, `PREVIEW_TOKEN_SECRET`, `BILLING_ENCRYPTION_KEY`, `NOTIFICATIONS_ENCRYPTION_KEY` y `PLATFORM_ADMIN_API_KEY`.
- Si el cliente incluye `media`: configurar credenciales reales de Cloudflare R2 (`R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BASE_URL`) y mantener `ALLOW_LOCAL_MEDIA_STORAGE=false`.
- Ejecutar PostgreSQL con rol `ikeda_app` (`NOBYPASSRLS`) y backups automatizados de sus bases lógicas.

### Paso 4: Plantilla de despliegue llave en mano (`docker-compose.client.yml`)
Entrega al cliente un archivo `docker-compose.yml` apuntando a sus imágenes ya compiladas + un `.env` con sus secretos (consumo típico **< 512–768 MB RAM**):

```yaml
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    mem_limit: 256m
    command: postgres -c shared_buffers=128MB -c max_connections=40 -c work_mem=4MB
    environment:
      POSTGRES_DB: events_db
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}"
      IKEDA_APP_USER: ikeda_app
      IKEDA_APP_PASSWORD: "${IKEDA_APP_PASSWORD}"
      IKEDA_FEATURES: "${IKEDA_FEATURES}"
    volumes:
      - pg_data:/var/lib/postgresql/data
      - ./migrations/init-databases.sh:/docker-entrypoint-initdb.d/00_init_databases.sh:ro
      - ./migrations:/migrations:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d identity_db"]
      interval: 5s
      timeout: 3s
      retries: 15

  ikeda-monolith:
    image: ghcr.io/ikedadev/ikeda-monolith-<cliente>:v1.0.0
    restart: unless-stopped
    mem_limit: 256m
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      APP_ENV: "production"
      PORT: "8080"
      MONOLITH_DB_MAX_CONNECTIONS: "4"
      IDENTITY_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/identity_db?sslmode=disable"
      CRM_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/crm_db?sslmode=disable"
      EVENTS_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/events_db?sslmode=disable"
      CATALOG_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/catalog_db?sslmode=disable"
      BOOKINGS_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/bookings_db?sslmode=disable"
      CONTENT_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/content_db?sslmode=disable"
      MEDIA_DATABASE_URL: "postgres://ikeda_app:${IKEDA_APP_PASSWORD}@postgres:5432/media_db?sslmode=disable"
      JWT_ISSUER: "ikeda-identity"
      JWT_KEY_ID: "${JWT_KEY_ID}"
      JWT_PRIVATE_KEY_FILE: "/run/secrets/jwt_private.pem"
      PREVIEW_TOKEN_SECRET: "${PREVIEW_TOKEN_SECRET}"
    volumes:
      - ./secrets/jwt_private.pem:/run/secrets/jwt_private.pem:ro

  portal-bff:
    image: ghcr.io/ikedadev/portal-bff:v1.0.0
    restart: unless-stopped
    mem_limit: 192m
    depends_on:
      - ikeda-monolith
    environment:
      PORT: "4000"
      BFF_PUBLIC_URL: "https://api.${CLIENT_DOMAIN}"
      WEB_APP_URL: "https://portal.${CLIENT_DOMAIN}"
      CORS_ORIGIN: "https://portal.${CLIENT_DOMAIN}"
      PLATFORM_ADMIN_API_KEY: "${PLATFORM_ADMIN_API_KEY}"
      IDENTITY_API_URL: "http://ikeda-monolith:8080/identity"
      CRM_API_URL: "http://ikeda-monolith:8080/crm"
      EVENTS_API_URL: "http://ikeda-monolith:8080/events"
      CATALOG_API_URL: "http://ikeda-monolith:8080/catalog"
      BOOKINGS_API_URL: "http://ikeda-monolith:8080/bookings"
      CONTENT_API_URL: "http://ikeda-monolith:8080/content"
      MEDIA_API_URL: "http://ikeda-monolith:8080/media"
      TELEMETRY_API_URL: "http://ikeda-monolith:8080/telemetry"
    ports:
      - "127.0.0.1:4000:4000"

volumes:
  pg_data:
```

> **Frontend (`portal/web`):** Compílalo una sola vez (`VITE_BFF_URL=https://api.<cliente>.com npm run build`) y despliégalo en Cloudflare Pages, Nginx o Caddy. Su menú y rutas se adaptarán automáticamente a los módulos compilados en el monolito del cliente.
