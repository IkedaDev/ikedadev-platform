use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Metadata for a single official granular API Key scope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ScopeDefinition {
    /// Canonical scope identifier (e.g. `"content:sections:read"`).
    pub scope: String,
    /// Owning microservice / API key (e.g. `"content"`, `"crm"`, `"media"`).
    pub api: String,
    /// Functional area within the API (e.g. `"blog"`, `"sections"`, `"webhooks"`, `"general"`).
    pub feature: String,
    /// Action verb (e.g. `"read"`, `"write"`, `"publish"`, `"delete"`).
    pub action: String,
    /// Human-readable description of what this scope authorizes.
    pub description: String,
}

/// Functional grouping of scopes inside an API (e.g. Blog, Site Sections, Deploy Hooks).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ScopeFeatureGroup {
    /// Machine identifier of the feature within the API.
    pub id: String,
    /// Human-readable label for UI display.
    pub label: String,
    /// Optional tenant `settings.features` key associated with this commercial module
    /// (supports 1 API : N commercial modules, e.g. `blog` and `site_sections` inside `content-api`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_flag: Option<String>,
    /// Scopes belonging to this feature.
    pub scopes: Vec<ScopeDefinition>,
}

/// Top-level grouping of scopes by microservice API.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ScopeApiGroup {
    /// API identifier (e.g. `"content"`, `"media"`, `"crm"`).
    pub api: String,
    /// Human-readable API label.
    pub label: String,
    /// Optional tenant `settings.features` key associated with this module.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_flag: Option<String>,
    /// Functional subgroups within this API.
    pub features: Vec<ScopeFeatureGroup>,
}

/// Structured catalog of official mintable API key scopes returned by `GET /v1/api-keys/scopes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ApiKeyScopeCatalog {
    /// Scopes organized hierarchically by API and functionality.
    pub groups: Vec<ScopeApiGroup>,
    /// Flat list of all official granular scopes.
    pub scopes: Vec<ScopeDefinition>,
}

struct ScopeSpec {
    scope: &'static str,
    api: &'static str,
    api_label: &'static str,
    api_feature_flag: Option<&'static str>,
    feature: &'static str,
    feature_label: &'static str,
    feature_flag: Option<&'static str>,
    action: &'static str,
    description: &'static str,
}

const OFFICIAL_SCOPE_SPECS: &[ScopeSpec] = &[
    // 1. Content API — Blog
    ScopeSpec {
        scope: "content:blog:read",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "blog",
        feature_label: "Blog (Artículos, Revisiones y Taxonomías)",
        feature_flag: Some("blog"),
        action: "read",
        description: "Leer artículos, categorías, etiquetas, revisiones y tokens de vista previa.",
    },
    ScopeSpec {
        scope: "content:blog:write",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "blog",
        feature_label: "Blog (Artículos, Revisiones y Taxonomías)",
        feature_flag: Some("blog"),
        action: "write",
        description: "Crear y editar borradores (DRAFT) y gestionar categorías y etiquetas.",
    },
    ScopeSpec {
        scope: "content:blog:publish",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "blog",
        feature_label: "Blog (Artículos, Revisiones y Taxonomías)",
        feature_flag: Some("blog"),
        action: "publish",
        description: "Publicar, programar, archivar, restaurar revisiones, editar publicados y eliminar artículos.",
    },
    // 1. Content API — Site Sections
    ScopeSpec {
        scope: "content:sections:read",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "sections",
        feature_label: "Mi Sitio Web (Secciones Dinámicas)",
        feature_flag: Some("site_sections"),
        action: "read",
        description: "Leer secciones publicadas y borradores del sitio web.",
    },
    ScopeSpec {
        scope: "content:sections:write",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "sections",
        feature_label: "Mi Sitio Web (Secciones Dinámicas)",
        feature_flag: Some("site_sections"),
        action: "write",
        description: "Editar el contenido de secciones en estado borrador (DRAFT).",
    },
    ScopeSpec {
        scope: "content:sections:publish",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "sections",
        feature_label: "Mi Sitio Web (Secciones Dinámicas)",
        feature_flag: Some("site_sections"),
        action: "publish",
        description: "Crear secciones, editar estructura no bloqueada, publicar/despublicar y eliminar.",
    },
    // 1. Content API — Gallery
    ScopeSpec {
        scope: "content:gallery:read",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "gallery",
        feature_label: "Galería (Álbumes e Imágenes)",
        feature_flag: Some("gallery"),
        action: "read",
        description: "Leer galerías publicadas, borradores y sus imágenes.",
    },
    ScopeSpec {
        scope: "content:gallery:write",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "gallery",
        feature_label: "Galería (Álbumes e Imágenes)",
        feature_flag: Some("gallery"),
        action: "write",
        description: "Crear y editar galerías e imágenes únicamente en estado borrador (DRAFT).",
    },
    ScopeSpec {
        scope: "content:gallery:publish",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "gallery",
        feature_label: "Galería (Álbumes e Imágenes)",
        feature_flag: Some("gallery"),
        action: "publish",
        description: "Publicar/despublicar galerías, modificar o reordenar galerías publicadas y eliminar galerías.",
    },
    // 1. Content API — Deploy Hooks
    ScopeSpec {
        scope: "content:webhooks:read",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: None,
        action: "read",
        description: "Listar webhooks de despliegue configurados.",
    },
    ScopeSpec {
        scope: "content:webhooks:write",
        api: "content",
        api_label: "Contenido",
        api_feature_flag: None,
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: None,
        action: "write",
        description: "Crear, editar, probar y eliminar webhooks de despliegue.",
    },
    // 2. Media API
    ScopeSpec {
        scope: "media:read",
        api: "media",
        api_label: "Medios",
        api_feature_flag: Some("media"),
        feature: "general",
        feature_label: "Biblioteca de Medios",
        feature_flag: Some("media"),
        action: "read",
        description: "Listar, buscar archivos multimedia y consultar cuota de almacenamiento.",
    },
    ScopeSpec {
        scope: "media:write",
        api: "media",
        api_label: "Medios",
        api_feature_flag: Some("media"),
        feature: "general",
        feature_label: "Biblioteca de Medios",
        feature_flag: Some("media"),
        action: "write",
        description: "Subir archivos (presign/confirm) y editar texto alternativo fuera de branding.",
    },
    ScopeSpec {
        scope: "media:delete",
        api: "media",
        api_label: "Medios",
        api_feature_flag: Some("media"),
        feature: "general",
        feature_label: "Biblioteca de Medios",
        feature_flag: Some("media"),
        action: "delete",
        description: "Enviar a papelera, restaurar y purgar archivos permanentemente.",
    },
    // 3. CRM API
    ScopeSpec {
        scope: "crm:read",
        api: "crm",
        api_label: "CRM",
        api_feature_flag: Some("crm"),
        feature: "general",
        feature_label: "Clientes",
        feature_flag: Some("crm"),
        action: "read",
        description: "Consultar y buscar clientes del tenant.",
    },
    ScopeSpec {
        scope: "crm:write",
        api: "crm",
        api_label: "CRM",
        api_feature_flag: Some("crm"),
        feature: "general",
        feature_label: "Clientes",
        feature_flag: Some("crm"),
        action: "write",
        description: "Crear, editar y eliminar clientes.",
    },
    // 4. Catalog API
    ScopeSpec {
        scope: "catalog:read",
        api: "catalog",
        api_label: "Catálogo",
        api_feature_flag: Some("catalog"),
        feature: "general",
        feature_label: "Servicios, Productos y Categorías",
        feature_flag: Some("catalog"),
        action: "read",
        description: "Leer categorías, ítems, variantes y consultas batch.",
    },
    ScopeSpec {
        scope: "catalog:write",
        api: "catalog",
        api_label: "Catálogo",
        api_feature_flag: Some("catalog"),
        feature: "general",
        feature_label: "Servicios, Productos y Categorías",
        feature_flag: Some("catalog"),
        action: "write",
        description: "Crear, editar y eliminar categorías, ítems y variantes.",
    },
    // 4. Catalog API — Deploy Hooks
    ScopeSpec {
        scope: "catalog:webhooks:read",
        api: "catalog",
        api_label: "Catálogo",
        api_feature_flag: Some("catalog"),
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: Some("catalog"),
        action: "read",
        description: "Listar webhooks de despliegue del catálogo configurados.",
    },
    ScopeSpec {
        scope: "catalog:webhooks:write",
        api: "catalog",
        api_label: "Catálogo",
        api_feature_flag: Some("catalog"),
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: Some("catalog"),
        action: "write",
        description: "Crear, editar, probar, publicar cambios pendientes y eliminar webhooks del catálogo.",
    },
    // 5. Events API
    ScopeSpec {
        scope: "events:read",
        api: "events",
        api_label: "Agenda / Eventos",
        api_feature_flag: Some("events"),
        feature: "general",
        feature_label: "Calendarios y Disponibilidad",
        feature_flag: Some("events"),
        action: "read",
        description: "Leer calendarios, eventos y bloques de disponibilidad.",
    },
    ScopeSpec {
        scope: "events:write",
        api: "events",
        api_label: "Agenda / Eventos",
        api_feature_flag: Some("events"),
        feature: "general",
        feature_label: "Calendarios y Disponibilidad",
        feature_flag: Some("events"),
        action: "write",
        description: "Crear, editar y eliminar calendarios, eventos y excepciones.",
    },
    // 6. Bookings API
    ScopeSpec {
        scope: "bookings:read",
        api: "bookings",
        api_label: "Reservas",
        api_feature_flag: Some("bookings"),
        feature: "general",
        feature_label: "Gestión de Reservas",
        feature_flag: Some("bookings"),
        action: "read",
        description: "Consultar y buscar reservas del tenant.",
    },
    ScopeSpec {
        scope: "bookings:write",
        api: "bookings",
        api_label: "Reservas",
        api_feature_flag: Some("bookings"),
        feature: "general",
        feature_label: "Gestión de Reservas",
        feature_flag: Some("bookings"),
        action: "write",
        description: "Crear, confirmar, completar, cancelar y eliminar reservas.",
    },
    // 7. Telemetry API
    ScopeSpec {
        scope: "telemetry:read",
        api: "telemetry",
        api_label: "Telemetría",
        api_feature_flag: Some("telemetry"),
        feature: "general",
        feature_label: "Actividad y Métricas",
        feature_flag: Some("telemetry"),
        action: "read",
        description: "Consultar timeline de clientes, búsqueda de eventos y métricas.",
    },
    ScopeSpec {
        scope: "telemetry:write",
        api: "telemetry",
        api_label: "Telemetría",
        api_feature_flag: Some("telemetry"),
        feature: "general",
        feature_label: "Actividad y Métricas",
        feature_flag: Some("telemetry"),
        action: "write",
        description: "Ingestar eventos de tracking y auditoría (individual y batch).",
    },
    // 8. Identity API
    ScopeSpec {
        scope: "identity:read",
        api: "identity",
        api_label: "Identidad",
        api_feature_flag: None,
        feature: "general",
        feature_label: "Usuarios y Claves del Tenant",
        feature_flag: None,
        action: "read",
        description: "Leer usuarios y API Keys del tenant.",
    },
    ScopeSpec {
        scope: "identity:write",
        api: "identity",
        api_label: "Identidad",
        api_feature_flag: None,
        feature: "general",
        feature_label: "Usuarios y Claves del Tenant",
        feature_flag: None,
        action: "write",
        description: "Gestionar usuarios y API Keys del tenant (nunca privilegios de administrador).",
    },
    // 8b. Identity API — Customer Auth (B2C)
    ScopeSpec {
        scope: "customer_auth:read",
        api: "identity",
        api_label: "Identidad",
        api_feature_flag: None,
        feature: "customer_auth",
        feature_label: "Autenticación de Clientes (B2C)",
        feature_flag: Some("customer_auth"),
        action: "read",
        description: "Leer configuración B2C, proveedores OAuth configurados (sin secretos) y cuentas de clientes finales.",
    },
    ScopeSpec {
        scope: "customer_auth:write",
        api: "identity",
        api_label: "Identidad",
        api_feature_flag: None,
        feature: "customer_auth",
        feature_label: "Autenticación de Clientes (B2C)",
        feature_flag: Some("customer_auth"),
        action: "write",
        description: "Administrar configuración B2C, proveedores OAuth, cuentas de clientes, vínculos CRM, revocación de sesiones y emisión server-to-server de OTP/reset/verificación.",
    },
    // 9. Billing API
    ScopeSpec {
        scope: "billing:read",
        api: "billing",
        api_label: "Cobros y Suscripciones",
        api_feature_flag: Some("billing"),
        feature: "general",
        feature_label: "Cobros y Suscripciones",
        feature_flag: Some("billing"),
        action: "read",
        description: "Ver facturas, planes, suscripciones y pasarelas configuradas.",
    },
    ScopeSpec {
        scope: "billing:write",
        api: "billing",
        api_label: "Cobros y Suscripciones",
        api_feature_flag: Some("billing"),
        feature: "general",
        feature_label: "Cobros y Suscripciones",
        feature_flag: Some("billing"),
        action: "write",
        description: "Crear planes, suscripciones, facturas, enlaces de pago y evaluar vencimientos.",
    },
    ScopeSpec {
        scope: "billing:refund",
        api: "billing",
        api_label: "Cobros y Suscripciones",
        api_feature_flag: Some("billing"),
        feature: "refunds",
        feature_label: "Reembolsos",
        feature_flag: Some("billing"),
        action: "write",
        description: "Emitir reembolsos totales o parciales sobre pagos aprobados.",
    },
    ScopeSpec {
        scope: "billing:gateways:write",
        api: "billing",
        api_label: "Cobros y Suscripciones",
        api_feature_flag: Some("billing"),
        feature: "gateways",
        feature_label: "Pasarelas de Pago",
        feature_flag: Some("billing"),
        action: "write",
        description: "Configurar credenciales y pasarelas de pago del negocio.",
    },
    // 10. Notifications API
    ScopeSpec {
        scope: "notifications:read",
        api: "notifications",
        api_label: "Notificaciones y Correo",
        api_feature_flag: Some("notifications"),
        feature: "general",
        feature_label: "Notificaciones y Correo",
        feature_flag: Some("notifications"),
        action: "read",
        description: "Consultar configuración de correo, plantillas y bitácora de entregas.",
    },
    ScopeSpec {
        scope: "notifications:send",
        api: "notifications",
        api_label: "Notificaciones y Correo",
        api_feature_flag: Some("notifications"),
        feature: "general",
        feature_label: "Notificaciones y Correo",
        feature_flag: Some("notifications"),
        action: "write",
        description: "Enviar correos electrónicos a destinatarios o clientes del negocio.",
    },
    ScopeSpec {
        scope: "notifications:config:write",
        api: "notifications",
        api_label: "Notificaciones y Correo",
        api_feature_flag: Some("notifications"),
        feature: "config",
        feature_label: "Proveedor de Correo y Plantillas",
        feature_flag: Some("notifications"),
        action: "write",
        description: "Configurar proveedor de correo (Resend, Postmark, SMTP) y administrar plantillas.",
    },
    // 11. Offers API
    ScopeSpec {
        scope: "offers:read",
        api: "offers",
        api_label: "Ofertas y Cupones",
        api_feature_flag: Some("offers"),
        feature: "general",
        feature_label: "Promociones y Cupones",
        feature_flag: Some("offers"),
        action: "read",
        description: "Consultar promociones activas, buscar ofertas, evaluar descuentos y ver historial de canjes.",
    },
    ScopeSpec {
        scope: "offers:redeem",
        api: "offers",
        api_label: "Ofertas y Cupones",
        api_feature_flag: Some("offers"),
        feature: "general",
        feature_label: "Promociones y Cupones",
        feature_flag: Some("offers"),
        action: "write",
        description: "Canjear promociones/cupones con idempotencia y revertir canjes en caso de cancelación.",
    },
    ScopeSpec {
        scope: "offers:write",
        api: "offers",
        api_label: "Ofertas y Cupones",
        api_feature_flag: Some("offers"),
        feature: "general",
        feature_label: "Promociones y Cupones",
        feature_flag: Some("offers"),
        action: "write",
        description: "Crear, editar y eliminar promociones, cupones y horarios Happy Hour del negocio.",
    },
    // 11. Offers API — Deploy Hooks
    ScopeSpec {
        scope: "offers:webhooks:read",
        api: "offers",
        api_label: "Ofertas y Cupones",
        api_feature_flag: Some("offers"),
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: Some("offers"),
        action: "read",
        description: "Listar webhooks de despliegue de ofertas configurados.",
    },
    ScopeSpec {
        scope: "offers:webhooks:write",
        api: "offers",
        api_label: "Ofertas y Cupones",
        api_feature_flag: Some("offers"),
        feature: "webhooks",
        feature_label: "Deploy Hooks (Webhooks SSG)",
        feature_flag: Some("offers"),
        action: "write",
        description: "Crear, editar, probar, publicar cambios pendientes y eliminar webhooks de ofertas.",
    },
    // 12. Inventory API
    ScopeSpec {
        scope: "inventory:read",
        api: "inventory",
        api_label: "Inventario",
        api_feature_flag: Some("inventory"),
        feature: "general",
        feature_label: "Stock, Bodegas, Kardex y Reservas",
        feature_flag: Some("inventory"),
        action: "read",
        description: "Consultar niveles de stock, disponibilidad batch, resumen KPI, bodegas, reservas y Kardex.",
    },
    ScopeSpec {
        scope: "inventory:write",
        api: "inventory",
        api_label: "Inventario",
        api_feature_flag: Some("inventory"),
        feature: "general",
        feature_label: "Stock, Bodegas, Kardex y Reservas",
        feature_flag: Some("inventory"),
        action: "write",
        description: "Registrar entradas y salidas operativas (IN/OUT) y gestionar reservas de stock (crear, confirmar, liberar).",
    },
    ScopeSpec {
        scope: "inventory:manage",
        api: "inventory",
        api_label: "Inventario",
        api_feature_flag: Some("inventory"),
        feature: "general",
        feature_label: "Stock, Bodegas, Kardex y Reservas",
        feature_flag: Some("inventory"),
        action: "manage",
        description: "Ejecutar ajustes manuales, transferencias entre bodegas, configuración de umbrales/backorder y CRUD de bodegas (solo administradores o integraciones M2M autorizadas).",
    },
];

/// Legacy broad content scopes still accepted in API Key creation for backwards compatibility.
const LEGACY_COMPAT_SCOPES: &[&str] = &["content:read", "content:write", "content:publish"];

/// Checks whether a scope string matches the strict format `^[a-zA-Z0-9:_-]{1,64}$`.
#[must_use]
pub fn is_valid_scope_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
}

/// Returns `true` if the scope represents an administrative or wildcard privilege
/// that must NEVER be minted into an API Key (prevents privilege escalation).
#[must_use]
pub fn is_privileged_escalation_scope(scope: &str) -> bool {
    scope.eq_ignore_ascii_case("platform:admin")
        || scope.eq_ignore_ascii_case("tenant:admin")
        || scope == "*"
}

/// Returns `true` if the scope is present in the official API Key whitelist
/// (granular scopes + legacy compatible broad content scopes).
#[must_use]
pub fn is_allowed_api_key_scope(scope: &str) -> bool {
    OFFICIAL_SCOPE_SPECS.iter().any(|s| s.scope == scope) || LEGACY_COMPAT_SCOPES.contains(&scope)
}

/// Returns `true` if the scope is allowed as a granular permission on a `tenant_users` account.
/// Excludes `identity:*` scopes (user/API key management) and `inventory:manage`
/// (reserved for `tenant:admin` / `platform:admin` and authorized M2M API Keys).
#[must_use]
pub fn is_allowed_user_granular_scope(scope: &str) -> bool {
    is_allowed_api_key_scope(scope)
        && !scope.starts_with("identity:")
        && scope != "inventory:manage"
}

/// Returns the list of commercial feature keys of which AT LEAST ONE must be active on the tenant
/// to mint an API Key carrying `scope`. Returns `None` when the scope is not gated by a feature flag.
#[must_use]
pub fn required_any_feature_for_scope(scope: &str) -> Option<&'static [&'static str]> {
    if scope.starts_with("content:blog:") {
        Some(&["blog"])
    } else if scope.starts_with("content:sections:") {
        Some(&["site_sections"])
    } else if scope.starts_with("content:gallery:") {
        Some(&["gallery"])
    } else if scope.starts_with("content:webhooks:")
        || matches!(scope, "content:read" | "content:write" | "content:publish")
    {
        Some(&["blog", "site_sections", "gallery"])
    } else if scope.starts_with("media:") {
        Some(&["media"])
    } else if scope.starts_with("crm:") {
        Some(&["crm"])
    } else if scope.starts_with("catalog:") {
        Some(&["catalog"])
    } else if scope.starts_with("events:") {
        Some(&["events"])
    } else if scope.starts_with("bookings:") {
        Some(&["bookings"])
    } else if scope.starts_with("telemetry:") {
        Some(&["telemetry"])
    } else if scope.starts_with("billing:") {
        Some(&["billing"])
    } else if scope.starts_with("notifications:") {
        Some(&["notifications"])
    } else if scope.starts_with("offers:") {
        Some(&["offers"])
    } else if scope.starts_with("inventory:") {
        Some(&["inventory"])
    } else if scope.starts_with("customer_auth:") {
        Some(&["customer_auth"])
    } else {
        None
    }
}

/// Builds the structured API Key scope catalog grouped by API and functionality.
#[must_use]
pub fn api_key_scope_catalog() -> ApiKeyScopeCatalog {
    let mut groups: Vec<ScopeApiGroup> = Vec::new();
    let mut flat_scopes: Vec<ScopeDefinition> = Vec::with_capacity(OFFICIAL_SCOPE_SPECS.len());

    for spec in OFFICIAL_SCOPE_SPECS {
        let def = ScopeDefinition {
            scope: spec.scope.to_string(),
            api: spec.api.to_string(),
            feature: spec.feature.to_string(),
            action: spec.action.to_string(),
            description: spec.description.to_string(),
        };
        flat_scopes.push(def.clone());

        let api_group = match groups.iter_mut().find(|g| g.api == spec.api) {
            Some(existing) => existing,
            None => {
                groups.push(ScopeApiGroup {
                    api: spec.api.to_string(),
                    label: spec.api_label.to_string(),
                    feature_flag: spec.api_feature_flag.map(ToString::to_string),
                    features: Vec::new(),
                });
                match groups.last_mut() {
                    Some(g) => g,
                    None => continue,
                }
            }
        };

        let feature_group = match api_group.features.iter_mut().find(|f| f.id == spec.feature) {
            Some(existing) => existing,
            None => {
                api_group.features.push(ScopeFeatureGroup {
                    id: spec.feature.to_string(),
                    label: spec.feature_label.to_string(),
                    feature_flag: spec.feature_flag.map(ToString::to_string),
                    scopes: Vec::new(),
                });
                match api_group.features.last_mut() {
                    Some(f) => f,
                    None => continue,
                }
            }
        };

        feature_group.scopes.push(def);
    }

    ApiKeyScopeCatalog {
        groups,
        scopes: flat_scopes,
    }
}
