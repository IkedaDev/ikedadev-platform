use super::client_handlers::{self, *};
use super::custom_field_handlers::{self, *};
use super::state::AppState;
use super::tag_handlers::{self, *};
use crate::application::use_cases::{
    BulkClientInput, BulkImportClientsCommand, BulkImportResult, BulkRowError, CreateClientCommand,
    CreateClientTagCommand, CreateCustomFieldCommand, DuplicateMode, UpdateClientCommand,
    UpdateClientTagCommand, UpdateCustomFieldCommand,
};
use crate::domain::models::{Client, ClientCustomField, ClientTag, CustomFieldType, TagTone};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use serde::{Deserialize, Serialize};
use utoipa::{OpenApi, ToSchema};
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

/// Health status response payload.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    /// Service running state.
    pub status: String,
    /// Service identifier.
    pub service: String,
    /// Semantic version of the service.
    pub version: String,
}

/// OpenAPI documentation schema definition for CRM API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        client_handlers::create_client,
        client_handlers::get_client,
        client_handlers::patch_client,
        client_handlers::delete_client,
        client_handlers::search_clients,
        client_handlers::bulk_import_clients,
        custom_field_handlers::list_custom_fields,
        custom_field_handlers::create_custom_field,
        custom_field_handlers::patch_custom_field,
        custom_field_handlers::delete_custom_field,
        tag_handlers::list_tags,
        tag_handlers::create_tag,
        tag_handlers::patch_tag,
        tag_handlers::delete_tag
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Client>,
            ApiResponse<BulkImportResult>,
            ApiResponse<ClientCustomField>,
            ApiResponse<Vec<ClientCustomField>>,
            ApiResponse<ClientTag>,
            ApiResponse<Vec<ClientTag>>,
            PaginatedApiResponse<Client>,
            Client,
            ClientCustomField,
            CustomFieldType,
            ClientTag,
            TagTone,
            CreateClientCommand,
            UpdateClientCommand,
            DuplicateMode,
            BulkClientInput,
            BulkImportClientsCommand,
            BulkRowError,
            BulkImportResult,
            CreateCustomFieldCommand,
            UpdateCustomFieldCommand,
            CreateClientTagCommand,
            UpdateClientTagCommand,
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
        (name = "Clients", description = "Multi-tenant CRM end-customer management and dynamic criteria search"),
        (name = "CustomFields", description = "Tenant-level typed custom field definitions shared across all clients"),
        (name = "Tags", description = "Tenant-level client tag catalog managed by tenant/platform admins")
    ),
    info(
        title = "IkedaDev CRM API",
        version = "0.1.0",
        description = "Multi-tenant CRM service managing end-customers with PostgreSQL RLS, partial unique constraints, managed tag catalog, tenant-scoped custom fields, JSONB metadata, and recursive Criteria search."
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
        service: "crm-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds and configures the CRM presentation router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds and configures the CRM presentation router with explicit mounting options.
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
        .route("/v1/clients", post(create_client))
        .route("/v1/clients/search", post(search_clients))
        .route(
            "/v1/clients/bulk",
            post(bulk_import_clients).layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/v1/clients/{id}",
            get(get_client).patch(patch_client).delete(delete_client),
        )
        .route(
            "/v1/custom-fields",
            get(list_custom_fields).post(create_custom_field),
        )
        .route(
            "/v1/custom-fields/{id}",
            patch(patch_custom_field).delete(delete_custom_field),
        )
        .route("/v1/tags", get(list_tags).post(create_tag))
        .route("/v1/tags/{id}", patch(patch_tag).delete(delete_tag))
        .layer(require_feature_layer(&state, "crm"));

    Router::new()
        .route("/health", get(health_check))
        .merge(protected)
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
