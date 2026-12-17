use super::category_handlers::{self, *};
use super::item_handlers::{self, *};
use super::state::AppState;
use super::variant_handlers::{self, *};
use super::webhook_handlers::{self, *};
use crate::application::use_cases::{
    BatchCatalogItemsQuery, BulkCatalogItemInput, BulkImportCatalogItemsCommand, BulkImportResult,
    BulkRowError, CreateCatalogItemCommand, CreateCatalogWebhookCommand, CreateCategoryCommand,
    CreateVariantCommand, DuplicateMode, UpdateCatalogItemCommand, UpdateCatalogWebhookCommand,
    UpdateCategoryCommand, UpdateVariantCommand,
};
use crate::domain::models::{
    BundleComponent, CatalogItem, CatalogItemVariant, CatalogOptionAxis, CatalogWebhook,
    CatalogWebhookEvent, Category, ItemDetails,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::webhooks::{
    WebhookFlushItemResult, WebhookFlushSummary, WebhookTestResult, WebhookTriggerMode,
};
use ikeda_core::RouterOptions;
use serde::{Deserialize, Serialize};
use utoipa::{OpenApi, ToSchema};
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Health status response payload.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: String,
    pub service: String,
    pub version: String,
}

/// OpenAPI documentation schema definition for Catalog API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        category_handlers::create_category,
        category_handlers::list_categories,
        category_handlers::patch_category,
        category_handlers::delete_category,
        item_handlers::create_item,
        item_handlers::get_item,
        item_handlers::patch_item,
        item_handlers::delete_item,
        item_handlers::search_items,
        item_handlers::batch_get_items,
        item_handlers::bulk_import_items,
        variant_handlers::list_variants,
        variant_handlers::create_variant,
        variant_handlers::patch_variant,
        variant_handlers::delete_variant,
        webhook_handlers::create_webhook,
        webhook_handlers::list_webhooks,
        webhook_handlers::update_webhook,
        webhook_handlers::delete_webhook,
        webhook_handlers::test_webhook,
        webhook_handlers::flush_all_webhooks,
        webhook_handlers::flush_webhook,
        webhook_handlers::qstash_flush_webhooks_callback
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Category>,
            ApiResponse<Vec<Category>>,
            ApiResponse<CatalogItem>,
            ApiResponse<Vec<CatalogItem>>,
            ApiResponse<BulkImportResult>,
            ApiResponse<CatalogItemVariant>,
            ApiResponse<Vec<CatalogItemVariant>>,
            ApiResponse<CatalogWebhook>,
            ApiResponse<Vec<CatalogWebhook>>,
            ApiResponse<WebhookTestResult>,
            ApiResponse<WebhookFlushSummary>,
            PaginatedApiResponse<CatalogItem>,
            Category,
            CreateCategoryCommand,
            UpdateCategoryCommand,
            CatalogItem,
            CatalogOptionAxis,
            ItemDetails,
            BundleComponent,
            CatalogItemVariant,
            CatalogWebhook,
            CatalogWebhookEvent,
            WebhookTriggerMode,
            WebhookTestResult,
            WebhookFlushItemResult,
            WebhookFlushSummary,
            CreateCatalogWebhookCommand,
            UpdateCatalogWebhookCommand,
            CreateCatalogItemCommand,
            UpdateCatalogItemCommand,
            BatchCatalogItemsQuery,
            DuplicateMode,
            BulkCatalogItemInput,
            BulkImportCatalogItemsCommand,
            BulkRowError,
            BulkImportResult,
            CreateVariantCommand,
            UpdateVariantCommand,
            Criteria,
            FilterCondition,
            FilterGroup,
            FilterRule,
            FilterOperator,
            OrderBy,
            OrderDirection,
            Pagination,
            PaginationMeta
        )
    ),
    tags(
        (name = "Health", description = "Service lifecycle and readiness endpoints"),
        (name = "Categories", description = "Hierarchical catalog categories per tenant"),
        (name = "Items", description = "Unified commercial catalog items (SERVICE, PRODUCT, BUNDLE)"),
        (name = "Variants", description = "Configurable price and duration variants per item"),
        (name = "Deploy Hooks", description = "Hybrid SSG Deploy Hooks (IMMEDIATE, DEBOUNCED, MANUAL) with anti-SSRF protection"),
        (name = "Internal", description = "Signed Upstash QStash internal callbacks")
    ),
    info(
        title = "IkedaDev Catalog API",
        version = "0.1.0",
        description = "Multi-tenant unified commercial catalog service supporting Services, Products, Bundles, Variants, Batch Lookup, and recursive Criteria search."
    )
)]
pub struct ApiDoc;

/// Health check endpoint.
#[utoipa::path(
    get,
    path = "/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service is operational", body = ApiResponse<HealthStatus>)
    )
)]
pub async fn health_check() -> ApiResponse<HealthStatus> {
    ApiResponse::ok(HealthStatus {
        status: "healthy".to_string(),
        service: "catalog-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds and configures the Catalog presentation router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds and configures the Catalog presentation router with explicit mounting options.
pub fn build_router(state: AppState, opts: RouterOptions) -> Router {
    let mut openapi = ApiDoc::openapi();
    if !opts.mount_prefix.is_empty() {
        openapi.servers = Some(vec![utoipa::openapi::Server::new(
            opts.mount_prefix.clone(),
        )]);
    }
    let openapi_url = opts.openapi_url();
    let swagger_redirect = opts.swagger_ui_redirect_url();

    let protected = Router::new()
        // Categories
        .route("/v1/categories", post(create_category).get(list_categories))
        .route(
            "/v1/categories/{id}",
            patch(patch_category).delete(delete_category),
        )
        // Catalog Items
        .route("/v1/items", post(create_item))
        .route("/v1/items/search", post(search_items))
        .route(
            "/v1/items/batch",
            post(batch_get_items).layer(DefaultBodyLimit::max(512 * 1024)),
        )
        .route(
            "/v1/items/bulk",
            post(bulk_import_items).layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/v1/items/{id}",
            get(get_item).patch(patch_item).delete(delete_item),
        )
        // Variants
        .route(
            "/v1/items/{id}/variants",
            get(list_variants).post(create_variant),
        )
        .route(
            "/v1/items/{id}/variants/{variant_id}",
            patch(patch_variant).delete(delete_variant),
        )
        // SSG Deploy Hooks
        .route("/v1/webhooks", post(create_webhook).get(list_webhooks))
        .route("/v1/webhooks/flush", post(flush_all_webhooks))
        .route(
            "/v1/webhooks/{id}",
            patch(update_webhook).delete(delete_webhook),
        )
        .route("/v1/webhooks/{id}/test", post(test_webhook))
        .route("/v1/webhooks/{id}/flush", post(flush_webhook))
        .layer(require_feature_layer(&state, "catalog"));

    Router::new()
        .route("/health", get(health_check))
        .merge(protected)
        // Internal QStash callback (signed via Upstash-Signature, outside feature layer)
        .route(
            "/v1/internal/qstash/flush-webhooks",
            post(qstash_flush_webhooks_callback),
        )
        // OpenAPI JSON + Swagger UI
        .route("/openapi.json", get(move || async move { Json(openapi) }))
        .route(
            "/swagger-ui",
            get(move || async move { axum::response::Redirect::to(&swagger_redirect) }),
        )
        .nest(
            "/swagger-ui/",
            Router::from(SwaggerUi::new("/").config(SwaggerConfig::from(openapi_url))),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(state)
}
