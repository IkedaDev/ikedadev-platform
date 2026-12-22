use super::state::AppState;
use crate::application::use_cases::{
    section_use_cases, CreateSectionCommand, ImportSectionsCommand, UpdateSectionCommand,
    UpdateSectionStatusCommand,
};
use crate::domain::models::{
    ImportSectionsResult, SectionStatus, SiteSection, SiteSectionBlueprint,
};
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
pub struct ListSectionsQuery {
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ExportSectionsQuery {
    pub include_content: Option<bool>,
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
    path = "/v1/sections",
    tag = "Site Sections",
    params(
        ("status" = Option<String>, Query, description = "Optional filter: PUBLISHED or DRAFT")
    ),
    responses(
        (status = 200, description = "List of site sections ordered by display_order ASC (includes ETag and Cache-Control when status=PUBLISHED)", body = ApiResponse<Vec<SiteSection>>),
        (status = 304, description = "Not Modified (ETag matched when status=PUBLISHED)"),
        (status = 400, description = "Invalid status query parameter")
    )
)]
pub async fn list_sections(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Query(query): Query<ListSectionsQuery>,
) -> Result<Response, AppError> {
    let status = match query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(SectionStatus::parse(raw).ok_or_else(|| {
            AppError::BadRequest(format!(
                "Invalid status '{raw}'; expected DRAFT or PUBLISHED"
            ))
        })?),
        None => None,
    };

    let sections =
        section_use_cases::list_sections(state.section_repo.as_ref(), &ctx, status).await?;

    if status == Some(SectionStatus::Published) {
        let mut etag_seed = format!("tenant:{}:count:{}", ctx.tenant_id, sections.len());
        for s in &sections {
            etag_seed.push('|');
            etag_seed.push_str(&s.id.to_string());
            etag_seed.push(':');
            etag_seed.push_str(&s.updated_at.timestamp_micros().to_string());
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

        let mut resp = ApiResponse::ok(sections).into_response();
        if let Ok(val) = HeaderValue::from_str(&etag_value) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        return Ok(resp);
    }

    Ok(ApiResponse::ok(sections).into_response())
}

#[utoipa::path(
    get,
    path = "/v1/sections/by-key/{key}",
    tag = "Site Sections",
    params(("key" = String, Path, description = "Section key (kebab-case)")),
    responses(
        (status = 200, description = "Published section found with ETag and Cache-Control headers", body = ApiResponse<SiteSection>),
        (status = 304, description = "Not Modified (ETag matched)"),
        (status = 404, description = "Published section not found")
    )
)]
pub async fn get_section_by_key(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Result<Response, AppError> {
    let section =
        section_use_cases::get_section_by_key(state.section_repo.as_ref(), &ctx, &key).await?;

    let etag_input = format!(
        "{}:{}:{}",
        section.id,
        section.updated_at.timestamp_micros(),
        section.status.as_str()
    );
    let etag_value = build_etag(&etag_input);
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

    let mut resp = ApiResponse::ok(section).into_response();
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
    path = "/v1/sections/{id}",
    tag = "Site Sections",
    params(("id" = Uuid, Path, description = "Section UUID")),
    responses(
        (status = 200, description = "Section found", body = ApiResponse<SiteSection>),
        (status = 404, description = "Section not found")
    )
)]
pub async fn get_section(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<ApiResponse<SiteSection>, AppError> {
    let section = section_use_cases::get_section(state.section_repo.as_ref(), &ctx, id).await?;
    Ok(ApiResponse::ok(section))
}

#[utoipa::path(
    post,
    path = "/v1/sections",
    tag = "Site Sections",
    request_body = CreateSectionCommand,
    responses(
        (status = 201, description = "Section created in DRAFT status", body = ApiResponse<SiteSection>),
        (status = 400, description = "Validation error"),
        (status = 403, description = "Forbidden: missing content:sections:publish scope or site_sections module disabled (MODULE_DISABLED)"),
        (status = 409, description = "Duplicate section_key within tenant")
    )
)]
pub async fn create_section(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateSectionCommand>,
) -> Result<(StatusCode, ApiResponse<SiteSection>), AppError> {
    let section = section_use_cases::create_section(
        state.section_repo.as_ref(),
        &ctx,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(section)))
}

#[utoipa::path(
    patch,
    path = "/v1/sections/{id}",
    tag = "Site Sections",
    params(("id" = Uuid, Path, description = "Section UUID")),
    request_body = UpdateSectionCommand,
    responses(
        (status = 200, description = "Section updated", body = ApiResponse<SiteSection>),
        (status = 400, description = "Validation error"),
        (status = 403, description = "Forbidden: insufficient permissions, locked structure, or site_sections module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Section not found"),
        (status = 409, description = "Duplicate section_key within tenant")
    )
)]
pub async fn update_section(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateSectionCommand>,
) -> Result<ApiResponse<SiteSection>, AppError> {
    let section = section_use_cases::update_section(
        state.section_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(section))
}

#[utoipa::path(
    patch,
    path = "/v1/sections/{id}/status",
    tag = "Site Sections",
    params(("id" = Uuid, Path, description = "Section UUID")),
    request_body = UpdateSectionStatusCommand,
    responses(
        (status = 200, description = "Section status updated", body = ApiResponse<SiteSection>),
        (status = 400, description = "Validation error (missing required fields when publishing)"),
        (status = 403, description = "Forbidden: missing content:sections:publish scope or site_sections module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Section not found")
    )
)]
pub async fn update_section_status(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateSectionStatusCommand>,
) -> Result<ApiResponse<SiteSection>, AppError> {
    let section = section_use_cases::update_section_status(
        state.section_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(section))
}

#[utoipa::path(
    delete,
    path = "/v1/sections/{id}",
    tag = "Site Sections",
    params(("id" = Uuid, Path, description = "Section UUID")),
    responses(
        (status = 204, description = "Section soft-deleted"),
        (status = 403, description = "Forbidden: missing content:sections:publish scope, structure locked, or site_sections module disabled (MODULE_DISABLED)"),
        (status = 404, description = "Section not found")
    )
)]
pub async fn delete_section(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    section_use_cases::delete_section(
        state.section_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/v1/sections/export",
    tag = "Site Sections",
    params(
        ("include_content" = Option<bool>, Query, description = "Whether to include current section content in the exported blueprint (default: true)")
    ),
    responses(
        (status = 200, description = "Portable JSON blueprint (schema_version: 1) of all tenant site sections", body = ApiResponse<SiteSectionBlueprint>),
        (status = 403, description = "Forbidden: platform:admin required or site_sections module disabled (MODULE_DISABLED)")
    )
)]
pub async fn export_sections(
    State(state): State<AppState>,
    ctx: TenantContext,
    Query(query): Query<ExportSectionsQuery>,
) -> Result<ApiResponse<SiteSectionBlueprint>, AppError> {
    let include_content = query.include_content.unwrap_or(true);
    let blueprint = section_use_cases::export_sections(
        state.section_repo.as_ref(),
        state.site_settings_repo.as_ref(),
        &ctx,
        include_content,
    )
    .await?;
    Ok(ApiResponse::ok(blueprint))
}

#[utoipa::path(
    post,
    path = "/v1/sections/import",
    tag = "Site Sections",
    request_body = ImportSectionsCommand,
    responses(
        (status = 200, description = "Blueprint imported atomically into the active tenant", body = ApiResponse<ImportSectionsResult>),
        (status = 403, description = "Forbidden: platform:admin required or site_sections module disabled (MODULE_DISABLED)"),
        (status = 422, description = "Validation error (unsupported schema_version, >50 sections, duplicate section_key, invalid fields_schema, unsafe URLs)")
    )
)]
pub async fn import_sections(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<ImportSectionsCommand>,
) -> Result<ApiResponse<ImportSectionsResult>, AppError> {
    let result = section_use_cases::import_sections(
        state.section_repo.as_ref(),
        state.site_settings_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(result))
}
