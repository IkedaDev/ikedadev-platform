use super::offer_handlers::{self, *};
use super::state::AppState;
use crate::application::use_cases::{
    CreateOfferCommand, EvaluateOffersCommand, RedeemOffersCommand, RedeemOffersResponse,
    UpdateOfferCommand,
};
use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferSchedule, OfferTarget,
    OfferTargetInput, OfferType, PublicActiveOffer, RedemptionReferenceType, RedemptionStatus,
    ScheduleWindow, TargetScopeType,
};
use crate::domain::services::{
    AppliedOfferLineBreakdown, AppliedOfferSummary, CouponStatus, EvaluatedLine,
    EvaluationLineInput, OfferEvaluationResult,
};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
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
        offer_handlers::list_offer_redemptions_handler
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
        (name = "Public Storefront", description = "Public active automatic promotions with ETag/304 caching")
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
        .layer(require_feature_layer(&state, "offers"));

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
