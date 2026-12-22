use super::state::AppState;
use crate::application::use_cases::{
    create_offer, delete_offer_with_previous, evaluate_cart_offers, get_offer, is_public_promotion,
    list_offer_redemptions, list_public_active_offers, maybe_dispatch_offer_webhooks_async,
    redeem_offers, reverse_redemption, search_offers, update_offer_with_previous,
    CreateOfferCommand, EvaluateOffersCommand, ListRedemptionsQuery, RedeemOffersCommand,
    RedeemOffersResponse, UpdateOfferCommand,
};
use crate::domain::models::{Offer, OfferRedemption, OfferWebhookEvent, PublicActiveOffer};
use crate::domain::services::OfferEvaluationResult;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::prelude::*;
use uuid::Uuid;

fn etag_matches(if_none_match: &str, current_etag: &str) -> bool {
    let trimmed = if_none_match.trim();
    if trimmed == "*" {
        return true;
    }
    let normalized_current = current_etag.trim().trim_start_matches("W/");
    trimmed.split(',').any(|candidate| {
        let norm = candidate.trim().trim_start_matches("W/");
        norm == normalized_current
    })
}

/// Create a new offer (automatic promotion or coupon).
#[utoipa::path(
    post,
    path = "/v1/offers",
    tag = "Offers",
    request_body = CreateOfferCommand,
    responses(
        (status = 201, description = "Offer created", body = ApiResponse<Offer>),
        (status = 403, description = "Forbidden or MODULE_DISABLED"),
        (status = 409, description = "Duplicate active coupon code"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn create_offer_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateOfferCommand>,
) -> Result<(StatusCode, ApiResponse<Offer>), AppError> {
    let offer = create_offer(state.offer_repo.as_ref(), &ctx, cmd).await?;
    maybe_dispatch_offer_webhooks_async(
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        ctx.tenant_id,
        OfferWebhookEvent::Created,
        offer.id,
        is_public_promotion(offer.offer_type, offer.is_public),
    );
    Ok((StatusCode::CREATED, ApiResponse::ok(offer)))
}

/// Get a single offer by ID.
#[utoipa::path(
    get,
    path = "/v1/offers/{id}",
    tag = "Offers",
    params(("id" = Uuid, Path, description = "Offer UUID")),
    responses(
        (status = 200, description = "Offer found", body = ApiResponse<Offer>),
        (status = 404, description = "Offer not found")
    )
)]
pub async fn get_offer_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Offer>, AppError> {
    let offer = get_offer(state.offer_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(offer))
}

/// Update an existing offer (and optionally replace its targets).
#[utoipa::path(
    patch,
    path = "/v1/offers/{id}",
    tag = "Offers",
    params(("id" = Uuid, Path, description = "Offer UUID")),
    request_body = UpdateOfferCommand,
    responses(
        (status = 200, description = "Offer updated", body = ApiResponse<Offer>),
        (status = 404, description = "Offer not found"),
        (status = 422, description = "Validation error")
    )
)]
pub async fn update_offer_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateOfferCommand>,
) -> Result<ApiResponse<Offer>, AppError> {
    let (offer, previous) =
        update_offer_with_previous(state.offer_repo.as_ref(), &ctx, id, cmd).await?;
    let should_dispatch = is_public_promotion(previous.offer_type, previous.is_public)
        || is_public_promotion(offer.offer_type, offer.is_public);
    maybe_dispatch_offer_webhooks_async(
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        ctx.tenant_id,
        OfferWebhookEvent::Updated,
        offer.id,
        should_dispatch,
    );
    Ok(ApiResponse::ok(offer))
}

/// Soft-delete an offer.
#[utoipa::path(
    delete,
    path = "/v1/offers/{id}",
    tag = "Offers",
    params(("id" = Uuid, Path, description = "Offer UUID")),
    responses(
        (status = 204, description = "Offer soft-deleted"),
        (status = 404, description = "Offer not found")
    )
)]
pub async fn delete_offer_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let deleted = delete_offer_with_previous(state.offer_repo.as_ref(), &ctx, id).await?;
    maybe_dispatch_offer_webhooks_async(
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        ctx.tenant_id,
        OfferWebhookEvent::Deleted,
        id,
        is_public_promotion(deleted.offer_type, deleted.is_public),
    );
    Ok(StatusCode::NO_CONTENT)
}

/// Dynamic Criteria search over tenant offers.
#[utoipa::path(
    post,
    path = "/v1/offers/search",
    tag = "Offers",
    request_body = Criteria,
    responses(
        (status = 200, description = "Paginated offers", body = PaginatedApiResponse<Offer>),
        (status = 400, description = "Invalid criteria")
    )
)]
pub async fn search_offers_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(criteria): Json<Criteria>,
) -> Result<PaginatedApiResponse<Offer>, AppError> {
    let (items, total) = search_offers(state.offer_repo.as_ref(), &ctx, &criteria).await?;
    let pag = criteria.pagination.unwrap_or_default();
    Ok(PaginatedApiResponse::new(
        items,
        pag.page.max(1),
        pag.sql_limit(),
        total,
    ))
}

/// List public automatic promotions currently valid by global window (`ETag` + `304 Not Modified`).
///
/// Never exposes private coupons, redemption counts, or customer data.
#[utoipa::path(
    get,
    path = "/v1/offers/active",
    tag = "Public Storefront",
    responses(
        (status = 200, description = "Active public promotions", body = ApiResponse<Vec<PublicActiveOffer>>),
        (status = 304, description = "Not Modified (matching If-None-Match ETag)")
    )
)]
pub async fn list_active_public_offers_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let bundle = list_public_active_offers(state.offer_repo.as_ref(), &ctx).await?;

    let mut resp_headers = HeaderMap::new();
    if let Ok(etag_val) = HeaderValue::from_str(&bundle.etag) {
        resp_headers.insert(header::ETAG, etag_val);
    }
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=60"),
    );

    if let Some(inm) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
    {
        if etag_matches(inm, &bundle.etag) {
            return Ok((StatusCode::NOT_MODIFIED, resp_headers).into_response());
        }
    }

    Ok((StatusCode::OK, resp_headers, ApiResponse::ok(bundle.offers)).into_response())
}

/// Pure cart discount evaluation (no database writes).
#[utoipa::path(
    post,
    path = "/v1/offers/evaluate",
    tag = "Evaluation & Redemption",
    request_body = EvaluateOffersCommand,
    responses(
        (status = 200, description = "Cart evaluation result", body = ApiResponse<OfferEvaluationResult>),
        (status = 422, description = "Validation error (e.g. mixed currencies)")
    )
)]
pub async fn evaluate_offers_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<EvaluateOffersCommand>,
) -> Result<ApiResponse<OfferEvaluationResult>, AppError> {
    let result = evaluate_cart_offers(state.offer_repo.as_ref(), &ctx, cmd).await?;
    Ok(ApiResponse::ok(result))
}

/// Transactional offer redemption (requires `Idempotency-Key` header).
#[utoipa::path(
    post,
    path = "/v1/offers/redeem",
    tag = "Evaluation & Redemption",
    params(
        ("Idempotency-Key" = String, Header, description = "Mandatory unique idempotency key (1..=255 chars)")
    ),
    request_body = RedeemOffersCommand,
    responses(
        (status = 200, description = "Offers redeemed (or idempotently replayed)", body = ApiResponse<RedeemOffersResponse>),
        (status = 409, description = "Idempotency conflict, redemption limit reached, or OFFER_PRICE_CHANGED"),
        (status = 422, description = "Validation error or ineligible offer/coupon")
    )
)]
pub async fn redeem_offers_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Json(cmd): Json<RedeemOffersCommand>,
) -> Result<ApiResponse<RedeemOffersResponse>, AppError> {
    let idempotency_key = headers
        .get("Idempotency-Key")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| {
            AppError::validation(
                "Missing Idempotency-Key header",
                [ValidationErrorDetail::new(
                    "Idempotency-Key",
                    "Idempotency-Key header is required on POST /v1/offers/redeem",
                )],
            )
        })?;

    let result = redeem_offers(state.offer_repo.as_ref(), &ctx, idempotency_key, cmd).await?;
    Ok(ApiResponse::ok(result))
}

/// Reverse an applied redemption, freeing quota while preserving ledger history.
#[utoipa::path(
    post,
    path = "/v1/offers/redemptions/{id}/reverse",
    tag = "Evaluation & Redemption",
    params(("id" = Uuid, Path, description = "Redemption UUID")),
    responses(
        (status = 200, description = "Redemption reversed", body = ApiResponse<OfferRedemption>),
        (status = 404, description = "Redemption not found"),
        (status = 409, description = "Redemption already reversed")
    )
)]
pub async fn reverse_redemption_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<OfferRedemption>, AppError> {
    let reversed = reverse_redemption(state.offer_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(reversed))
}

/// List paginated redemptions for a given offer.
#[utoipa::path(
    get,
    path = "/v1/offers/{id}/redemptions",
    tag = "Evaluation & Redemption",
    params(
        ("id" = Uuid, Path, description = "Offer UUID"),
        ListRedemptionsQuery
    ),
    responses(
        (status = 200, description = "Paginated offer redemptions", body = PaginatedApiResponse<OfferRedemption>),
        (status = 404, description = "Offer not found")
    )
)]
pub async fn list_offer_redemptions_handler(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Query(query): Query<ListRedemptionsQuery>,
) -> Result<PaginatedApiResponse<OfferRedemption>, AppError> {
    let (items, total, page, limit) =
        list_offer_redemptions(state.offer_repo.as_ref(), &ctx, id, query).await?;
    Ok(PaginatedApiResponse::new(
        items,
        u64::from(page),
        u64::from(limit),
        total,
    ))
}
