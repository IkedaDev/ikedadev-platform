use super::state::AppState;
use crate::application::use_cases::{
    gallery_use_cases, BatchCreateGalleryItemsCommand, CreateGalleryCommand,
    CreateGalleryItemCommand, ReorderGalleryItemsCommand, UpdateGalleryCommand,
    UpdateGalleryItemCommand, UpdateGalleryStatusCommand,
};
use crate::domain::models::{Gallery, GalleryItem, GalleryStatus};
use crate::domain::ports::GalleryListFilter;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use ikeda_core::prelude::*;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct ListGalleriesQuery {
    pub status: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
    pub featured: Option<bool>,
    pub year: Option<i32>,
    #[serde(default)]
    pub include_items: Option<bool>,
}

fn build_etag(input: &str) -> String {
    let hash = hex::encode(Sha256::digest(input.as_bytes()));
    format!("\"{}\"", &hash[..24])
}

fn etag_matches(headers: &HeaderMap, etag_value: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim() == etag_value)
}

#[utoipa::path(
    get,
    path = "/v1/galleries",
    tag = "Galleries",
    params(
        ("status" = Option<String>, Query, description = "Optional filter: PUBLISHED or DRAFT"),
        ("category" = Option<String>, Query, description = "Optional exact case-insensitive category filter"),
        ("tag" = Option<String>, Query, description = "Optional tag membership filter"),
        ("featured" = Option<bool>, Query, description = "Optional featured filter (true or false)"),
        ("year" = Option<i32>, Query, description = "Optional event_date year filter (YYYY)"),
        ("include_items" = Option<bool>, Query, description = "When true, embeds ordered gallery items in each gallery")
    ),
    responses(
        (status = 200, description = "List of galleries ordered by is_featured DESC, event_date DESC, display_order ASC (includes ETag and Cache-Control when status=PUBLISHED)", body = ApiResponse<Vec<Gallery>>),
        (status = 304, description = "Not Modified (ETag matched when status=PUBLISHED)"),
        (status = 400, description = "Invalid query parameter"),
        (status = 403, description = "Gallery module disabled (MODULE_DISABLED) or missing scope")
    )
)]
pub async fn list_galleries(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Query(query): Query<ListGalleriesQuery>,
) -> Result<Response, AppError> {
    let status = match query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(GalleryStatus::parse(raw).ok_or_else(|| {
            AppError::BadRequest(format!(
                "Invalid status '{raw}'; expected DRAFT or PUBLISHED"
            ))
        })?),
        None => None,
    };

    let filter = GalleryListFilter {
        status,
        category: query
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
        tag: query
            .tag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
        featured: query.featured,
        year: query.year,
        include_items: query.include_items.unwrap_or(false),
    };

    let galleries =
        gallery_use_cases::list_galleries(state.gallery_repo.as_ref(), &ctx, &filter).await?;

    if status == Some(GalleryStatus::Published) {
        let mut etag_seed = format!(
            "tenant:{}:cat:{:?}:tag:{:?}:feat:{:?}:yr:{:?}:inc:{}:count:{}",
            ctx.tenant_id,
            filter.category,
            filter.tag,
            filter.featured,
            filter.year,
            filter.include_items,
            galleries.len()
        );
        for g in &galleries {
            etag_seed.push('|');
            etag_seed.push_str(&g.id.to_string());
            etag_seed.push(':');
            etag_seed.push_str(&g.updated_at.timestamp_micros().to_string());
            etag_seed.push(':');
            etag_seed.push_str(&g.items_count.to_string());
            if let Some(ref items) = g.items {
                for it in items {
                    etag_seed.push(',');
                    etag_seed.push_str(&it.id.to_string());
                    etag_seed.push(':');
                    etag_seed.push_str(&it.updated_at.timestamp_micros().to_string());
                }
            }
        }
        let etag_value = build_etag(&etag_seed);
        let cache_control = "public, max-age=60, stale-while-revalidate=300";

        if etag_matches(&headers, &etag_value) {
            let mut resp = StatusCode::NOT_MODIFIED.into_response();
            if let Ok(val) = HeaderValue::from_str(&etag_value) {
                resp.headers_mut().insert(header::ETAG, val);
            }
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static(cache_control),
            );
            return Ok(resp);
        }

        let mut resp = ApiResponse::ok(galleries).into_response();
        if let Ok(val) = HeaderValue::from_str(&etag_value) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        return Ok(resp);
    }

    Ok(ApiResponse::ok(galleries).into_response())
}

#[utoipa::path(
    get,
    path = "/v1/galleries/by-slug/{slug}",
    tag = "Galleries",
    params(("slug" = String, Path, description = "Gallery slug (kebab-case)")),
    responses(
        (status = 200, description = "Published gallery with ordered items, ETag and Cache-Control headers", body = ApiResponse<Gallery>),
        (status = 304, description = "Not Modified (ETag matched)"),
        (status = 404, description = "Published gallery not found")
    )
)]
pub async fn get_gallery_by_slug(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Result<Response, AppError> {
    let gallery =
        gallery_use_cases::get_gallery_by_slug(state.gallery_repo.as_ref(), &ctx, &slug).await?;

    let mut etag_seed = format!(
        "{}:{}:{}:{}",
        gallery.id,
        gallery.updated_at.timestamp_micros(),
        gallery.status.as_str(),
        gallery.items_count
    );
    if let Some(ref items) = gallery.items {
        for it in items {
            etag_seed.push('|');
            etag_seed.push_str(&it.id.to_string());
            etag_seed.push(':');
            etag_seed.push_str(&it.updated_at.timestamp_micros().to_string());
        }
    }
    let etag_value = build_etag(&etag_seed);
    let cache_control = "public, max-age=60, stale-while-revalidate=300";

    if etag_matches(&headers, &etag_value) {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(val) = HeaderValue::from_str(&etag_value) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        return Ok(resp);
    }

    let mut resp = ApiResponse::ok(gallery).into_response();
    if let Ok(val) = HeaderValue::from_str(&etag_value) {
        resp.headers_mut().insert(header::ETAG, val);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    Ok(resp)
}

#[utoipa::path(
    get,
    path = "/v1/galleries/{id}",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    responses(
        (status = 200, description = "Gallery found with ordered items", body = ApiResponse<Gallery>),
        (status = 404, description = "Gallery not found")
    )
)]
pub async fn get_gallery(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<Gallery>, AppError> {
    let gallery = gallery_use_cases::get_gallery(state.gallery_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(gallery))
}

#[utoipa::path(
    post,
    path = "/v1/galleries",
    tag = "Galleries",
    request_body = CreateGalleryCommand,
    responses(
        (status = 201, description = "Gallery created in DRAFT status", body = ApiResponse<Gallery>),
        (status = 400, description = "Validation error"),
        (status = 409, description = "Duplicate slug")
    )
)]
pub async fn create_gallery(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateGalleryCommand>,
) -> Result<(StatusCode, ApiResponse<Gallery>), AppError> {
    let gallery = gallery_use_cases::create_gallery(
        state.gallery_repo.as_ref(),
        &ctx,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        ApiResponse::created(gallery, "Gallery created successfully"),
    ))
}

#[utoipa::path(
    patch,
    path = "/v1/galleries/{id}",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    request_body = UpdateGalleryCommand,
    responses(
        (status = 200, description = "Gallery updated", body = ApiResponse<Gallery>),
        (status = 403, description = "Insufficient permissions to edit a PUBLISHED gallery"),
        (status = 404, description = "Gallery not found")
    )
)]
pub async fn update_gallery(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateGalleryCommand>,
) -> Result<ApiResponse<Gallery>, AppError> {
    let gallery = gallery_use_cases::update_gallery(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(gallery))
}

#[utoipa::path(
    patch,
    path = "/v1/galleries/{id}/status",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    request_body = UpdateGalleryStatusCommand,
    responses(
        (status = 200, description = "Gallery status transitioned (DRAFT <-> PUBLISHED)", body = ApiResponse<Gallery>),
        (status = 403, description = "Missing content:gallery:publish scope"),
        (status = 404, description = "Gallery not found")
    )
)]
pub async fn update_gallery_status(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateGalleryStatusCommand>,
) -> Result<ApiResponse<Gallery>, AppError> {
    let gallery = gallery_use_cases::update_gallery_status(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
    )
    .await?;
    Ok(ApiResponse::ok(gallery))
}

#[utoipa::path(
    delete,
    path = "/v1/galleries/{id}",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    responses(
        (status = 204, description = "Gallery soft-deleted"),
        (status = 403, description = "Missing content:gallery:publish scope"),
        (status = 404, description = "Gallery not found")
    )
)]
pub async fn delete_gallery(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    gallery_use_cases::delete_gallery(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/v1/galleries/{id}/items",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    request_body = CreateGalleryItemCommand,
    responses(
        (status = 201, description = "Gallery item added (auto-sets gallery cover_image_url if NULL)", body = ApiResponse<GalleryItem>),
        (status = 400, description = "Validation error"),
        (status = 403, description = "Insufficient permissions"),
        (status = 404, description = "Gallery not found")
    )
)]
pub async fn add_gallery_item(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<CreateGalleryItemCommand>,
) -> Result<(StatusCode, ApiResponse<GalleryItem>), AppError> {
    let item = gallery_use_cases::add_gallery_item(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        ApiResponse::created(item, "Gallery item added successfully"),
    ))
}

#[utoipa::path(
    post,
    path = "/v1/galleries/{id}/items/batch",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    request_body = BatchCreateGalleryItemsCommand,
    responses(
        (status = 201, description = "Batch of 1..=50 gallery items added atomically (auto-sets cover_image_url if NULL and triggers at most 1 webhook)", body = ApiResponse<Vec<GalleryItem>>),
        (status = 400, description = "Validation error"),
        (status = 403, description = "Insufficient permissions"),
        (status = 404, description = "Gallery not found"),
        (status = 422, description = "Batch empty or exceeds 50 items")
    )
)]
pub async fn add_gallery_items_batch(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<BatchCreateGalleryItemsCommand>,
) -> Result<(StatusCode, ApiResponse<Vec<GalleryItem>>), AppError> {
    let items = gallery_use_cases::add_gallery_items_batch(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        ApiResponse::created(items, "Gallery items batch added successfully"),
    ))
}

#[utoipa::path(
    patch,
    path = "/v1/galleries/{id}/items/{item_id}",
    tag = "Galleries",
    params(
        ("id" = Uuid, Path, description = "Gallery UUID"),
        ("item_id" = Uuid, Path, description = "Gallery item UUID")
    ),
    request_body = UpdateGalleryItemCommand,
    responses(
        (status = 200, description = "Gallery item updated", body = ApiResponse<GalleryItem>),
        (status = 400, description = "Validation error"),
        (status = 403, description = "Insufficient permissions"),
        (status = 404, description = "Gallery or item not found")
    )
)]
pub async fn update_gallery_item(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
    Json(cmd): Json<UpdateGalleryItemCommand>,
) -> Result<ApiResponse<GalleryItem>, AppError> {
    let item = gallery_use_cases::update_gallery_item(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        item_id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(item))
}

#[utoipa::path(
    patch,
    path = "/v1/galleries/{id}/items/reorder",
    tag = "Galleries",
    params(("id" = Uuid, Path, description = "Gallery UUID")),
    request_body = ReorderGalleryItemsCommand,
    responses(
        (status = 200, description = "Gallery items atomically reordered", body = ApiResponse<Vec<GalleryItem>>),
        (status = 403, description = "Insufficient permissions"),
        (status = 404, description = "Gallery not found"),
        (status = 422, description = "Duplicate item IDs or item does not belong to gallery")
    )
)]
pub async fn reorder_gallery_items(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<ReorderGalleryItemsCommand>,
) -> Result<ApiResponse<Vec<GalleryItem>>, AppError> {
    let items = gallery_use_cases::reorder_gallery_items(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
    )
    .await?;
    Ok(ApiResponse::ok(items))
}

#[utoipa::path(
    delete,
    path = "/v1/galleries/{id}/items/{item_id}",
    tag = "Galleries",
    params(
        ("id" = Uuid, Path, description = "Gallery UUID"),
        ("item_id" = Uuid, Path, description = "Gallery item UUID")
    ),
    responses(
        (status = 204, description = "Gallery item soft-deleted"),
        (status = 403, description = "Insufficient permissions"),
        (status = 404, description = "Gallery or item not found")
    )
)]
pub async fn delete_gallery_item(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    gallery_use_cases::delete_gallery_item(
        state.gallery_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        item_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
