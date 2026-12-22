use super::article_handlers::{self, *};
use super::gallery_handlers::{self, *};
use super::section_handlers::{self, *};
use super::site_settings_handlers::{self, *};
use super::state::AppState;
use super::taxonomy_handlers::{self, *};
use super::webhook_handlers::{self, *};
use crate::application::preview_token::PreviewTokenResponse;
use crate::application::use_cases::{
    BatchCreateGalleryItemsCommand, CreateArticleCommand, CreateCategoryCommand,
    CreateGalleryCommand, CreateGalleryItemCommand, CreateSectionCommand, CreateTagCommand,
    CreateWebhookCommand, ImportSectionsCommand, PatchSiteSettingsCommand,
    PutSiteSettingsSchemaCommand, ReorderGalleryItemsCommand, UpdateArticleCommand,
    UpdateArticleStatusCommand, UpdateCategoryCommand, UpdateGalleryCommand,
    UpdateGalleryItemCommand, UpdateGalleryStatusCommand, UpdateSectionCommand,
    UpdateSectionStatusCommand, UpdateWebhookCommand,
};
use crate::domain::models::{
    Article, ArticleRevision, ArticleSeo, ArticleStatus, ContentCategory, ContentTag, Gallery,
    GalleryItem, GalleryStatus, ImportSectionsResult, PublishWebhook, SectionFieldDefinition,
    SectionFieldType, SectionImportMode, SectionStatus, SiteSection, SiteSectionBlueprint,
    SiteSectionBlueprintItem, SiteSettingFieldDefinition, SiteSettingFieldType, SiteSettingOption,
    SiteSettings, SiteSettingsBlueprint, WebhookEvent,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post, put},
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

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: String,
    pub service: String,
    pub version: String,
}

#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        article_handlers::create_article,
        article_handlers::get_article,
        article_handlers::get_article_by_slug,
        article_handlers::search_articles,
        article_handlers::update_article,
        article_handlers::update_article_status,
        article_handlers::delete_article,
        article_handlers::list_article_revisions,
        article_handlers::restore_article_revision,
        article_handlers::generate_preview_token,
        article_handlers::preview_article,
        article_handlers::qstash_publish_callback,
        taxonomy_handlers::create_category,
        taxonomy_handlers::list_categories,
        taxonomy_handlers::update_category,
        taxonomy_handlers::delete_category,
        taxonomy_handlers::create_tag,
        taxonomy_handlers::list_tags,
        taxonomy_handlers::delete_tag,
        webhook_handlers::create_webhook,
        webhook_handlers::list_webhooks,
        webhook_handlers::update_webhook,
        webhook_handlers::delete_webhook,
        webhook_handlers::test_webhook,
        webhook_handlers::flush_all_webhooks,
        webhook_handlers::flush_webhook,
        webhook_handlers::qstash_flush_webhooks_callback,
        section_handlers::list_sections,
        section_handlers::export_sections,
        section_handlers::import_sections,
        section_handlers::get_section_by_key,
        section_handlers::get_section,
        section_handlers::create_section,
        section_handlers::update_section,
        section_handlers::update_section_status,
        section_handlers::delete_section,
        site_settings_handlers::get_site_settings,
        site_settings_handlers::put_site_settings_schema,
        site_settings_handlers::patch_site_settings,
        gallery_handlers::list_galleries,
        gallery_handlers::get_gallery_by_slug,
        gallery_handlers::get_gallery,
        gallery_handlers::create_gallery,
        gallery_handlers::update_gallery,
        gallery_handlers::update_gallery_status,
        gallery_handlers::delete_gallery,
        gallery_handlers::add_gallery_item,
        gallery_handlers::add_gallery_items_batch,
        gallery_handlers::update_gallery_item,
        gallery_handlers::reorder_gallery_items,
        gallery_handlers::delete_gallery_item
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Article>,
            PaginatedApiResponse<Article>,
            ApiResponse<Vec<ArticleRevision>>,
            ApiResponse<PreviewTokenResponse>,
            ApiResponse<ContentCategory>,
            ApiResponse<Vec<ContentCategory>>,
            ApiResponse<ContentTag>,
            ApiResponse<Vec<ContentTag>>,
            ApiResponse<PublishWebhook>,
            ApiResponse<Vec<PublishWebhook>>,
            ApiResponse<WebhookTestResult>,
            ApiResponse<WebhookFlushSummary>,
            ApiResponse<SiteSection>,
            ApiResponse<Vec<SiteSection>>,
            ApiResponse<SiteSectionBlueprint>,
            ApiResponse<ImportSectionsResult>,
            ApiResponse<SiteSettings>,
            ApiResponse<Gallery>,
            ApiResponse<Vec<Gallery>>,
            ApiResponse<GalleryItem>,
            ApiResponse<Vec<GalleryItem>>,
            Article,
            ArticleStatus,
            ArticleSeo,
            ArticleRevision,
            PreviewTokenResponse,
            ContentCategory,
            ContentTag,
            PublishWebhook,
            WebhookEvent,
            WebhookTriggerMode,
            WebhookTestResult,
            WebhookFlushItemResult,
            WebhookFlushSummary,
            SiteSection,
            SiteSectionBlueprint,
            SiteSectionBlueprintItem,
            SectionImportMode,
            ImportSectionsResult,
            SectionStatus,
            SectionFieldType,
            SectionFieldDefinition,
            SiteSettings,
            SiteSettingsBlueprint,
            SiteSettingFieldType,
            SiteSettingOption,
            SiteSettingFieldDefinition,
            Gallery,
            GalleryItem,
            GalleryStatus,
            CreateArticleCommand,
            UpdateArticleCommand,
            UpdateArticleStatusCommand,
            CreateCategoryCommand,
            UpdateCategoryCommand,
            CreateTagCommand,
            CreateWebhookCommand,
            UpdateWebhookCommand,
            CreateSectionCommand,
            ImportSectionsCommand,
            UpdateSectionCommand,
            UpdateSectionStatusCommand,
            PutSiteSettingsSchemaCommand,
            PatchSiteSettingsCommand,
            CreateGalleryCommand,
            UpdateGalleryCommand,
            UpdateGalleryStatusCommand,
            CreateGalleryItemCommand,
            BatchCreateGalleryItemsCommand,
            UpdateGalleryItemCommand,
            ReorderGalleryItemsCommand,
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
        (name = "Articles", description = "Multi-tenant editorial articles with TipTap JSON, sanitized HTML, revisions, and preview tokens"),
        (name = "Site Sections", description = "Schema-driven dynamic website sections for Astro SSR (ETag/Cache-Control) and SSG (Deploy Hooks)"),
        (name = "Galleries", description = "Multi-tenant photo galleries and items for Astro SSR (ETag/Cache-Control) and SSG (Deploy Hooks)"),
        (name = "Taxonomy", description = "Editorial categories and tags per tenant"),
        (name = "Deploy Hooks", description = "SSG Deploy Hooks (Cloudflare Pages, Vercel, Netlify) with anti-SSRF protection"),
        (name = "Internal", description = "Signed Upstash QStash internal callbacks")
    ),
    info(
        title = "IkedaDev Content API",
        version = "0.1.0",
        description = "Multi-tenant Headless CMS supporting SSR (ETag/Cache-Control) and SSG (Deploy Hooks), TipTap editorial content, ammonia HTML sanitization, draft previews, and revision history."
    )
)]
pub struct ApiDoc;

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
        service: "content-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

pub fn build_router(state: AppState, opts: RouterOptions) -> Router {
    let mut openapi = ApiDoc::openapi();
    if !opts.mount_prefix.is_empty() {
        openapi.servers = Some(vec![utoipa::openapi::Server::new(
            opts.mount_prefix.clone(),
        )]);
    }
    let openapi_url = opts.openapi_url();
    let swagger_redirect = opts.swagger_ui_redirect_url();

    let blog_routes = Router::new()
        // Articles (authenticated; /v1/articles/preview stays outside feature layer)
        .route("/v1/articles", post(create_article))
        .route("/v1/articles/search", post(search_articles))
        .route("/v1/articles/by-slug/{slug}", get(get_article_by_slug))
        .route(
            "/v1/articles/{id}",
            get(get_article)
                .patch(update_article)
                .delete(delete_article),
        )
        .route("/v1/articles/{id}/status", patch(update_article_status))
        .route("/v1/articles/{id}/revisions", get(list_article_revisions))
        .route(
            "/v1/articles/{id}/revisions/{revision_id}/restore",
            post(restore_article_revision),
        )
        .route(
            "/v1/articles/{id}/preview-token",
            post(generate_preview_token),
        )
        // Taxonomy
        .route("/v1/categories", post(create_category).get(list_categories))
        .route(
            "/v1/categories/{id}",
            patch(update_category).delete(delete_category),
        )
        .route("/v1/tags", post(create_tag).get(list_tags))
        .route("/v1/tags/{id}", delete(delete_tag))
        .layer(require_feature_layer(&state, "blog"));

    let sections_routes = Router::new()
        .route("/v1/sections", get(list_sections).post(create_section))
        .route("/v1/sections/export", get(export_sections))
        .route("/v1/sections/import", post(import_sections))
        .route("/v1/sections/by-key/{key}", get(get_section_by_key))
        .route(
            "/v1/sections/{id}",
            get(get_section)
                .patch(update_section)
                .delete(delete_section),
        )
        .route("/v1/sections/{id}/status", patch(update_section_status))
        .route(
            "/v1/site-settings",
            get(get_site_settings).patch(patch_site_settings),
        )
        .route("/v1/site-settings/schema", put(put_site_settings_schema))
        .layer(require_feature_layer(&state, "site_sections"));

    let gallery_routes = Router::new()
        .route("/v1/galleries", get(list_galleries).post(create_gallery))
        .route("/v1/galleries/by-slug/{slug}", get(get_gallery_by_slug))
        .route(
            "/v1/galleries/{id}",
            get(get_gallery)
                .patch(update_gallery)
                .delete(delete_gallery),
        )
        .route("/v1/galleries/{id}/status", patch(update_gallery_status))
        .route("/v1/galleries/{id}/items", post(add_gallery_item))
        .route(
            "/v1/galleries/{id}/items/batch",
            post(add_gallery_items_batch),
        )
        .route(
            "/v1/galleries/{id}/items/reorder",
            patch(reorder_gallery_items),
        )
        .route(
            "/v1/galleries/{id}/items/{item_id}",
            patch(update_gallery_item).delete(delete_gallery_item),
        )
        .layer(require_feature_layer(&state, "gallery"));

    let webhooks_routes = Router::new()
        .route("/v1/webhooks", post(create_webhook).get(list_webhooks))
        .route("/v1/webhooks/flush", post(flush_all_webhooks))
        .route(
            "/v1/webhooks/{id}",
            patch(update_webhook).delete(delete_webhook),
        )
        .route("/v1/webhooks/{id}/test", post(test_webhook))
        .route("/v1/webhooks/{id}/flush", post(flush_webhook))
        .layer(require_any_feature_layer(
            &state,
            &["blog", "site_sections", "gallery"],
        ));

    Router::new()
        .route("/health", get(health_check))
        // Public signed draft preview (outside feature layer)
        .route("/v1/articles/preview", get(preview_article))
        // Internal QStash callbacks (signed via Upstash-Signature, outside feature layer)
        .route("/v1/internal/qstash/publish", post(qstash_publish_callback))
        .route(
            "/v1/internal/qstash/flush-webhooks",
            post(qstash_flush_webhooks_callback),
        )
        .merge(blog_routes)
        .merge(sections_routes)
        .merge(gallery_routes)
        .merge(webhooks_routes)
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
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(state)
}
