use super::state::AppState;
use crate::application::use_cases::{
    site_settings_use_cases, PatchSiteSettingsCommand, PutSiteSettingsSchemaCommand,
};
use crate::domain::models::SiteSettings;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use ikeda_core::prelude::*;
use sha2::{Digest, Sha256};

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
    path = "/v1/site-settings",
    tag = "Site Sections",
    responses(
        (status = 200, description = "Tenant template design settings with ETag and Cache-Control headers (returns empty default state if not yet configured)", body = ApiResponse<SiteSettings>),
        (status = 304, description = "Not Modified (ETag matched)"),
        (status = 403, description = "Forbidden: missing content:sections:read scope or site_sections module disabled (MODULE_DISABLED)")
    )
)]
pub async fn get_site_settings(
    State(state): State<AppState>,
    ctx: TenantContext,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let settings =
        site_settings_use_cases::get_site_settings(state.site_settings_repo.as_ref(), &ctx).await?;

    let updated_marker = settings
        .updated_at
        .map(|ts| ts.timestamp_micros().to_string())
        .unwrap_or_else(|| "empty".to_string());
    let etag_input = format!(
        "site-settings:{}:{}:{}:{}",
        settings.tenant_id,
        settings.template_id.as_deref().unwrap_or("none"),
        settings.schema_version,
        updated_marker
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

    let mut resp = ApiResponse::ok(settings).into_response();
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
    put,
    path = "/v1/site-settings/schema",
    tag = "Site Sections",
    request_body = PutSiteSettingsSchemaCommand,
    responses(
        (status = 200, description = "Site settings schema updated and defaults safely merged into values", body = ApiResponse<SiteSettings>),
        (status = 403, description = "Forbidden: platform:admin required or site_sections module disabled (MODULE_DISABLED)"),
        (status = 422, description = "Validation error in template_id or settings_schema")
    )
)]
pub async fn put_site_settings_schema(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<PutSiteSettingsSchemaCommand>,
) -> Result<ApiResponse<SiteSettings>, AppError> {
    let settings = site_settings_use_cases::put_site_settings_schema(
        state.site_settings_repo.as_ref(),
        &ctx,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(settings))
}

#[utoipa::path(
    patch,
    path = "/v1/site-settings",
    tag = "Site Sections",
    request_body = PatchSiteSettingsCommand,
    responses(
        (status = 200, description = "Site settings values partially updated and Deploy Hooks triggered", body = ApiResponse<SiteSettings>),
        (status = 403, description = "Forbidden: missing content:sections:publish scope (tenant:admin/platform:admin) or site_sections module disabled (MODULE_DISABLED)"),
        (status = 422, description = "Validation error against settings_schema (unknown key, invalid color/option/range/URL, or schema not configured)")
    )
)]
pub async fn patch_site_settings(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<PatchSiteSettingsCommand>,
) -> Result<ApiResponse<SiteSettings>, AppError> {
    let settings = site_settings_use_cases::patch_site_settings(
        state.site_settings_repo.as_ref(),
        state.webhook_repo.clone(),
        state.webhook_scheduler.clone(),
        &ctx,
        cmd,
        state.allow_http_urls,
    )
    .await?;
    Ok(ApiResponse::ok(settings))
}
