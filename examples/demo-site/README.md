# Kōan Studio — Sitio Showcase Oficial (`examples/demo-site`)

Sitio web de referencia construido con **Astro 5 (SSG + SSR en Cloudflare Pages)** y **100% `@ikedadev/sdk`** (cero `fetch()` directos a microservicios de la plataforma) para el negocio híbrido **Kōan Studio — Bienestar, Terapias & Tienda Botánica** (`slug: demo-showcase`).

## Capacidades demostradas

- **Diseño & SEO dinámicos (`site_settings`):** consume `client.content.getSiteSettings()` sanitizando colores hex, `theme_preset` por allowlist y URLs `https://`.
- **Landing editable (`site_sections`) + Blog + Galería + Catálogo Híbrido:** `content-api`, `catalog-api` y `media-api` con `ETag`/`304` y degradación elegante ante `403 MODULE_DISABLED`.
- **Ofertas y Cupones (`offers-api`):** promociones públicas activas en portada + cupón aplicable en vivo en `/reservar` vía `POST /api/offers/quote`.
- **Agenda y Reservas en Vivo (`events-api` + `bookings-api` + `crm-api`):**
  - `GET /api/schedule` (cero PII, validación Zod máx. 14 días).
  - `POST /api/bookings` (honeypot + `Idempotency-Key`; si el visitante inició sesión B2C, prellena sus datos y vincula automáticamente su `crm_client_id` verificado).
- **Acceso de Clientes B2C Dinámico (`customer_auth`):**
  - `/login`, `/register` y `/auth/callback/[provider]` conducidos 100% por `ikeda.customerAuth.getPublicConfig(slug)`.
  - Contraseña, autorregistro condicional, código OTP en 2 pasos (enviado vía `ikeda.notifications.sendEmail` con fallback seguro solo en consola del servidor en dev local), recuperación de contraseña, verificación de correo y Login Social extensible (**Google**, **Facebook**).
  - Sesiones exclusivamente en cookies `HttpOnly; SameSite=Lax` con auto-refresh y resguardo Anti-Account Takeover al vincular `crm_client_id`.
- **Portal "Mi Cuenta" (`/mi-cuenta` y `/mi-cuenta/comprobante/[id]`):**
  - **Perfil:** edición de nombre (`updateMe`), métodos vinculados, cierre de sesión (`logout`) y eliminación de cuenta con confirmación.
  - **Mis Reservas:** filtradas server-side por `crm_client_id` verificado, con enlace directo a su factura.
  - **Mis Membresías:** suscripciones activas vía `ikeda.billing.searchSubscriptions`.
  - **Mis Facturas y Pagos:** resumen multi-moneda (sin mezclar divisas), barra de progreso en `PARTIALLY_PAID`, historial de abonos (`listInvoicePayments`), acción *"Pagar saldo"* (`https://` + `checkout_amount === amount_due` o checkout `GATEWAY`, jamás `MANUAL`) y **Comprobante imprimible** (`window.print()` + `@media print`) con desglose Neto / IVA / Total y pie legal.

---

## Levantar en 2 Comandos (Auto-Seed en Docker Compose)

### 1. Levantar el backend + auto-seed completo
Al iniciar `docker-compose.lite.yml`, el servicio one-shot `demo-seed` espera a `ikeda-monolith`, siembra todos los módulos de `demo-showcase` de forma idempotente y sincroniza automáticamente `examples/demo-site/.env` (reutilizando `IKEDA_API_KEY` si ya es válida):

```bash
docker compose -f docker-compose.lite.yml up -d --build
```

*(En modo microservicios completo: `docker compose --profile apis up -d --build`.)*

### 2. Abrir `examples/demo-site`
```bash
cd examples/demo-site
npm install
npm run dev
```

Abre **http://localhost:4321**.

---

## Credenciales y Datos Demo Sembrados

- **Cliente B2C Demo (`/login` → `/mi-cuenta`):**
  - Correo: `cliente@koanstudio.demo`
  - Contraseña: `KoanCliente2026!`
  - Incluye: 1 reserva agendada, 1 membresía mensual activa y 3 facturas (`PAID`, `PARTIALLY_PAID` con abono inicial y `OPEN` vinculada a la reserva).
- **Cupón Demo (`/reservar`):** `BIENVENIDA10` (10% OFF).
- **Admin Portal Web (`portal/web` → `demo-showcase`):** `admin@koanstudio.cl` / `Admin123!`.

---

## Configurar Login Social (Google / Facebook)

1. Ingresa a `portal/web` como `admin@koanstudio.cl` y abre **Acceso Clientes**.
2. En **Orígenes de redirección permitidos**, verifica que esté incluido `http://localhost:4321` (o tu dominio productivo).
3. Activa **Google** y/o **Facebook** ingresando su `Client ID` y `Client Secret` (se cifran AES-256-GCM en `identity-api`).
4. Configura en Google Cloud Console / Meta Developers el callback:
   - `http://localhost:4321/auth/callback/google`
   - `http://localhost:4321/auth/callback/facebook`
5. Al recargar `/login`, los botones sociales aparecerán automáticamente sin desplegar código nuevo.

---

## Seguridad Zero-Leak

- `IKEDA_API_KEY` y `IKEDA_API_URL` permanecen estrictamente server-side (nunca con prefijo `PUBLIC_`).
- Los tokens de sesión B2C se almacenan únicamente en cookies `HttpOnly; SameSite=Lax` (`Secure` fuera de dev local).
- Todo acceso a reservas, membresías, facturas y comprobantes verifica server-side el `crm_client_id` del cliente autenticado (Anti-IDOR).
