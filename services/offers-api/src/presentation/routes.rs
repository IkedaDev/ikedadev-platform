use super::offer_handlers::{self, *};
use super::state::AppState;
use super::webhook_handlers::{self, *};
use crate::application::use_cases::{
    CreateOfferCommand, CreateOfferWebhookCommand, EvaluateOffersCommand, RedeemOffersCommand,
    RedeemOffersResponse, UpdateOfferCommand, UpdateOfferWebhookCommand,
};
use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferSchedule, OfferTarget,
    OfferTargetInput, OfferType, OfferWebhook, OfferWebhookEvent, PublicActiveOffer,
    RedemptionReferenceType, RedemptionStatus, ScheduleWindow, TargetScopeType,
};
use crate::domain::services::{
    AppliedOfferLineBreakdown, AppliedOfferSummary, CouponStatus, EvaluatedLine,
    EvaluationLineInput, OfferEvaluationResult,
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

/// OpenAPI documentation schema for Offers API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        offer_handlers::create_offer_handler,
        offer_handlers::get_offer_handler,
        offer_handlers::update_offer_handler,
        offer_handlers::delete_offer_handler,
        offer_handlers::search_offers_handler,
        offer_handlers::list_active_public_offers_handler,
        offer_handlers::evaluate_offers_handler,
        offer_handlers::redeem_offers_handler,
        offer_handlers::reverse_redemption_handler,
        offer_handlers::list_offer_redemptions_handler,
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
            ApiResponse<Offer>,
            ApiResponse<Vec<PublicActiveOffer>>,
            ApiResponse<OfferEvaluationResult>,
            ApiResponse<RedeemOffersResponse>,
            ApiResponse<OfferRedemption>,
            ApiResponse<OfferWebhook>,
            ApiResponse<Vec<OfferWebhook>>,
            ApiResponse<WebhookTestResult>,
            ApiResponse<WebhookFlushSummary>,
            PaginatedApiResponse<Offer>,
            PaginatedApiResponse<OfferRedemption>,
            Offer,
            OfferType,
            DiscountType,
            TargetScopeType,
            OfferTarget,
            OfferTargetInput,
            OfferConditionsV1,
            OfferSchedule,
            ScheduleWindow,
            PublicActiveOffer,
            OfferRedemption,
            RedemptionStatus,
            RedemptionReferenceType,
            OfferWebhook,
            OfferWebhookEvent,
            WebhookTriggerMode,
            WebhookTestResult,
            WebhookFlushItemResult,
            WebhookFlushSummary,
            CreateOfferWebhookCommand,
            UpdateOfferWebhookCommand,
            CreateOfferCommand,
            UpdateOfferCommand,
            EvaluateOffersCommand,
            EvaluationLineInput,
            CouponStatus,
            AppliedOfferLineBreakdown,
            AppliedOfferSummary,
            EvaluatedLine,
            OfferEvaluationResult,
            RedeemOffersCommand,
            RedeemOffersResponse,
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
        (name = "Health", description = "Service lifecycle and liveness endpoints"),
        (name = "Offers", description = "Multi-tenant promotions & coupons management"),
        (name = "Evaluation & Redemption", description = "Pure cart evaluation, transactional redemption with idempotency, and quota reversal"),
        (name = "Public Storefront", description = "Public active automatic promotions with ETag/304 caching"),
        (name = "Deploy Hooks", description = "Hybrid SSG Deploy Hooks (IMMEDIATE, DEBOUNCED, MANUAL) for public promotions with anti-SSRF protection"),
        (name = "Internal", description = "Signed Upstash QStash internal callbacks")
    ),
    info(
        title = "IkedaDev Offers API",
        version = "0.1.0",
        description = "Multi-tenant Promotions & Coupons microservice supporting Happy Hour schedules (IANA/DST-safe), Hamilton integer discount distribution, stacking policies, and transactional redemption ledgers."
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
        service: "offers-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds the Offers router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds the Offers router with explicit mounting options (standalone or nested in `ikeda-monolith`).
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
        .route("/v1/offers", post(create_offer_handler))
        .route("/v1/offers/search", post(search_offers_handler))
        .route("/v1/offers/active", get(list_active_public_offers_handler))
        .route("/v1/offers/evaluate", post(evaluate_offers_handler))
        .route("/v1/offers/redeem", post(redeem_offers_handler))
        .route(
            "/v1/offers/redemptions/{id}/reverse",
            post(reverse_redemption_handler),
        )
        .route(
            "/v1/offers/{id}",
            get(get_offer_handler)
                .patch(update_offer_handler)
                .delete(delete_offer_handler),
        )
        .route(
            "/v1/offers/{id}/redemptions",
            get(list_offer_redemptions_handler),
        )
        // SSG Deploy Hooks (public promotions)
        .route("/v1/webhooks", post(create_webhook).get(list_webhooks))
        .route("/v1/webhooks/flush", post(flush_all_webhooks))
        .route(
            "/v1/webhooks/{id}",
            patch(update_webhook).delete(delete_webhook),
        )
        .route("/v1/webhooks/{id}/test", post(test_webhook))
        .route("/v1/webhooks/{id}/flush", post(flush_webhook))
        .layer(require_feature_layer(&state, "offers"));

    Router::new()
        .route("/health", get(health_check))
        .merge(protected)
        // Internal QStash callback (signed via Upstash-Signature, outside feature layer)
        .route(
            "/v1/internal/qstash/flush-webhooks",
            post(qstash_flush_webhooks_callback),
        )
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
