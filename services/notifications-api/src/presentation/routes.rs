use super::handlers::{deliveries, emails, health, provider_configs, templates};
use super::state::AppState;
use crate::application::use_cases::{
    PreviewEmailTemplateCommand, SendEmailCommand, SendTestEmailCommand,
    UpsertEmailProviderConfigCommand, UpsertEmailTemplateCommand,
};
use crate::domain::models::{
    DeliveryStatus, EmailDelivery, EmailProviderConfigPublicView, EmailProviderPublicSettings,
    EmailProviderType, EmailTemplate, NotificationChannel, NotificationScope,
    ResolvedEmailTemplate, SmtpTlsMode, TemplateEditorMode, TemplatePreviewResult,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post, put},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use utoipa::OpenApi;
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

#[derive(OpenApi)]
#[openapi(
    paths(
        health::health_check,
        provider_configs::get_tenant_email_config,
        provider_configs::upsert_tenant_email_config,
        provider_configs::delete_tenant_email_config,
        provider_configs::get_platform_email_config,
        provider_configs::upsert_platform_email_config,
        provider_configs::delete_platform_email_config,
        templates::list_templates,
        templates::upsert_template,
        templates::delete_template,
        templates::preview_template,
        emails::send_tenant_email,
        emails::send_tenant_test_email,
        emails::send_platform_email,
        emails::send_platform_test_email,
        deliveries::search_tenant_deliveries,
        deliveries::get_tenant_delivery,
        deliveries::search_platform_deliveries,
    ),
    components(
        schemas(
            health::HealthStatus,
            ApiResponse<health::HealthStatus>,
            ApiResponse<Option<EmailProviderConfigPublicView>>,
            ApiResponse<EmailProviderConfigPublicView>,
            ApiResponse<EmailTemplate>,
            ApiResponse<ResolvedEmailTemplate>,
            ApiResponse<Vec<ResolvedEmailTemplate>>,
            ApiResponse<TemplatePreviewResult>,
            ApiResponse<EmailDelivery>,
            PaginatedApiResponse<EmailDelivery>,
            NotificationChannel,
            NotificationScope,
            EmailProviderType,
            SmtpTlsMode,
            DeliveryStatus,
            TemplateEditorMode,
            EmailProviderPublicSettings,
            EmailProviderConfigPublicView,
            EmailTemplate,
            ResolvedEmailTemplate,
            TemplatePreviewResult,
            EmailDelivery,
            UpsertEmailProviderConfigCommand,
            UpsertEmailTemplateCommand,
            PreviewEmailTemplateCommand,
            SendEmailCommand,
            SendTestEmailCommand,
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
        (name = "Health", description = "Service lifecycle and health endpoints"),
        (name = "Tenant Email Config", description = "Per-tenant email transport configuration (Resend, Postmark, SMTP; secrets encrypted & redacted)"),
        (name = "Tenant Email", description = "Domain-agnostic tenant outbound email dispatch with Idempotency-Key"),
        (name = "Email Templates", description = "Domain-agnostic reusable email templates with safe {{variable}} interpolation"),
        (name = "Tenant Deliveries", description = "Tenant email delivery log and Criteria search"),
        (name = "Platform Email", description = "Platform-to-tenant operational email configuration, sends, and delivery audit (platform:admin only)")
    ),
    info(
        title = "IkedaDev Notifications API",
        version = "0.1.0",
        description = "100% domain-agnostic multi-tenant notifications microservice (v1: Email via Resend, Postmark, SMTP) with AES-256-GCM secret encryption, idempotency, and strict PostgreSQL RLS."
    )
)]
pub struct ApiDoc;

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

    let tenant_protected = Router::new()
        .route(
            "/v1/email/config",
            get(provider_configs::get_tenant_email_config)
                .put(provider_configs::upsert_tenant_email_config)
                .delete(provider_configs::delete_tenant_email_config),
        )
        .route("/v1/email/send", post(emails::send_tenant_email))
        .route("/v1/email/test", post(emails::send_tenant_test_email))
        .route("/v1/templates", get(templates::list_templates))
        .route("/v1/templates/preview", post(templates::preview_template))
        .route(
            "/v1/templates/{template_key}",
            put(templates::upsert_template).delete(templates::delete_template),
        )
        .route(
            "/v1/deliveries/search",
            post(deliveries::search_tenant_deliveries),
        )
        .route("/v1/deliveries/{id}", get(deliveries::get_tenant_delivery))
        .layer(require_feature_layer(&state, "notifications"));

    // Platform-level routes strictly guarded by `require_platform_admin` in every use case
    // and scoped via PostgreSQL RLS to the caller's `ctx.tenant_id`. Exempt from commercial
    // `features.notifications` so platform operational notices work for all tenants.
    let platform_admin_routes = Router::new()
        .route(
            "/v1/platform/email/config",
            get(provider_configs::get_platform_email_config)
                .put(provider_configs::upsert_platform_email_config)
                .delete(provider_configs::delete_platform_email_config),
        )
        .route("/v1/platform/email/send", post(emails::send_platform_email))
        .route(
            "/v1/platform/email/test",
            post(emails::send_platform_test_email),
        )
        .route(
            "/v1/platform/deliveries/search",
            post(deliveries::search_platform_deliveries),
        );

    Router::new()
        .route("/health", get(health::health_check))
        .merge(tenant_protected)
        .merge(platform_admin_routes)
        .route("/openapi.json", get(move || async move { Json(openapi) }))
        .route(
            "/swagger-ui",
            get(move || async move { axum::response::Redirect::to(&swagger_redirect) }),
        )
        .nest(
            "/swagger-ui/",
            Router::from(SwaggerUi::new("/").config(SwaggerConfig::from(openapi_url))),
        )
        .layer(DefaultBodyLimit::max(512 * 1024))
        .with_state(state)
}
