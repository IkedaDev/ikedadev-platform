use super::event_handlers::require_events_read;
use super::state::AppState;
use crate::application::use_cases::{
    CreateCalendarCommand, CreateCalendarUseCase, DeleteCalendarUseCase,
    GetCalendarSettingsUseCase, GetPublicCalendarScheduleUseCase, ListPublicCalendarsUseCase,
    PublicCalendarScheduleQuery, UpdateCalendarCommand, UpdateCalendarSettingsCommand,
    UpdateCalendarSettingsUseCase, UpdateCalendarUseCase,
};
use crate::domain::models::{
    Calendar, CalendarSettings, CalendarWhatsappMode, PublicCalendarSchedule,
    PublicCalendarsResponse,
};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::TenantContext;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// Strictly enforces `tenant:admin` or `platform:admin` for calendar administration mutations.
pub(crate) fn require_calendar_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope("tenant:admin") || ctx.has_scope("platform:admin") {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'tenant:admin' or 'platform:admin' to manage calendars"
                .to_string(),
        ))
    }
}

fn build_public_calendars_etag(
    tenant_id: Uuid,
    whatsapp_mode: CalendarWhatsappMode,
    calendars: &[Calendar],
) -> String {
    let mut seed = format!(
        "tenant:{tenant_id}:mode:{}:count:{}",
        whatsapp_mode.as_str(),
        calendars.len()
    );
    for cal in calendars {
        seed.push('|');
        seed.push_str(&cal.id.to_string());
        seed.push(':');
        seed.push_str(&cal.updated_at.timestamp_micros().to_string());
        seed.push(':');
        seed.push_str(&cal.display_order.to_string());
    }
    let hash = hex::encode(Sha256::digest(seed.as_bytes()));
    format!("\"{}\"", &hash[..24])
}

fn etag_matches(headers: &HeaderMap, etag_value: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|raw| {
            raw.split(',').any(|candidate| {
                let trimmed = candidate.trim();
                trimmed == etag_value || trimmed.strip_prefix("W/") == Some(etag_value)
            })
        })
}

/// Query parameters for the unauthenticated opt-in public calendar schedule endpoint.
#[derive(Debug, Clone, Deserialize, IntoParams, ToSchema)]
pub struct PublicScheduleQueryParams {
    /// Inclusive start date (`YYYY-MM-DD`, evaluated in the calendar's timezone).
    pub from: String,
    /// Inclusive end date (`YYYY-MM-DD`, evaluated in the calendar's timezone; max 31 days span).
    pub to: String,
    /// Optional slot duration in minutes (`5..=480`, defaults to `30`).
    pub slot_duration_minutes: Option<i64>,
}

/// Creates a new calendar for the authenticated tenant (`tenant:admin` or `platform:admin`).
#[utoipa::path(
    post,
    path = "/v1/calendars",
    tag = "Calendars",
    request_body = CreateCalendarCommand,
    responses(
        (status = 201, description = "Calendar created successfully", body = ApiResponse<Calendar>),
        (status = 400, description = "Invalid request payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error (e.g. invalid contact_phone or public_label)", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn create_calendar(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<CreateCalendarCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_calendar_admin(&tenant)?;
    let use_case = CreateCalendarUseCase::new(state.calendar_repo.clone());
    let calendar = use_case.execute(tenant.tenant_id, cmd).await?;

    let response = ApiResponse::created(calendar, "Calendar created successfully");
    Ok((StatusCode::CREATED, Json(response)))
}

/// Lists all active calendars owned by the authenticated tenant.
#[utoipa::path(
    get,
    path = "/v1/calendars",
    tag = "Calendars",
    responses(
        (status = 200, description = "List of calendars", body = ApiResponse<Vec<Calendar>>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_calendars(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_events_read(&tenant)?;
    let calendars = state.calendar_repo.find_by_tenant(tenant.tenant_id).await?;

    Ok(Json(ApiResponse::ok(calendars)))
}

/// Retrieves per-tenant calendar settings (`whatsapp_mode`), defaulting to `GENERAL`.
#[utoipa::path(
    get,
    path = "/v1/calendar-settings",
    tag = "Calendars",
    responses(
        (status = 200, description = "Tenant calendar settings", body = ApiResponse<CalendarSettings>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or module disabled", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_calendar_settings(
    State(state): State<AppState>,
    tenant: TenantContext,
) -> Result<impl IntoResponse, AppError> {
    require_events_read(&tenant)?;
    let use_case = GetCalendarSettingsUseCase::new(state.calendar_repo.clone());
    let settings = use_case.execute(tenant.tenant_id).await?;
    Ok(Json(ApiResponse::ok(settings)))
}

/// Updates per-tenant calendar settings (`tenant:admin` or `platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/calendar-settings",
    tag = "Calendars",
    request_body = UpdateCalendarSettingsCommand,
    responses(
        (status = 200, description = "Tenant calendar settings updated", body = ApiResponse<CalendarSettings>),
        (status = 400, description = "Invalid payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_calendar_settings(
    State(state): State<AppState>,
    tenant: TenantContext,
    Json(cmd): Json<UpdateCalendarSettingsCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_calendar_admin(&tenant)?;
    let use_case = UpdateCalendarSettingsUseCase::new(state.calendar_repo.clone());
    let settings = use_case.execute(tenant.tenant_id, cmd).await?;
    Ok(Json(ApiResponse::ok(settings)))
}

/// Lists active public web-default calendars plus `whatsapp_mode` for the authenticated tenant (zero PII).
/// Accessible with a read-only tenant `X-Api-Key` (`events:read`) or tenant JWT.
/// Supports conditional caching via `ETag` and `If-None-Match` (`304 Not Modified`).
#[utoipa::path(
    get,
    path = "/v1/public/calendars",
    tag = "Public",
    responses(
        (status = 200, description = "Zero-PII public web calendars and WhatsApp routing mode ordered by display_order ASC, created_at ASC", body = ApiResponse<PublicCalendarsResponse>),
        (status = 304, description = "Not Modified (ETag matched)"),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden or module disabled", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn list_public_calendars(
    State(state): State<AppState>,
    tenant: TenantContext,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    require_events_read(&tenant)?;
    let use_case = ListPublicCalendarsUseCase::new(state.calendar_repo.clone());
    let (calendars, payload) = use_case.execute(tenant.tenant_id).await?;

    let etag_value =
        build_public_calendars_etag(tenant.tenant_id, payload.whatsapp_mode, &calendars);
    let cache_control = HeaderValue::from_static("private, max-age=30, stale-while-revalidate=60");

    if etag_matches(&headers, &etag_value) {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(val) = HeaderValue::from_str(&etag_value) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, cache_control);
        return Ok(resp);
    }

    let mut resp = Json(ApiResponse::ok(payload)).into_response();
    if let Ok(val) = HeaderValue::from_str(&etag_value) {
        resp.headers_mut().insert(header::ETAG, val);
    }
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, cache_control);
    Ok(resp)
}

/// Retrieves a specific calendar by ID.
#[utoipa::path(
    get,
    path = "/v1/calendars/{id}",
    tag = "Calendars",
    params(
        ("id" = Uuid, Path, description = "Calendar unique identifier")
    ),
    responses(
        (status = 200, description = "Calendar found", body = ApiResponse<Calendar>),
        (status = 404, description = "Calendar not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_calendar(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_events_read(&tenant)?;
    let calendar = state
        .calendar_repo
        .find_by_id(tenant.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Calendar with ID '{id}' not found")))?;

    Ok(Json(ApiResponse::ok(calendar)))
}

/// Updates details of an existing calendar (`tenant:admin` or `platform:admin`).
#[utoipa::path(
    patch,
    path = "/v1/calendars/{id}",
    tag = "Calendars",
    params(
        ("id" = Uuid, Path, description = "Calendar unique identifier")
    ),
    request_body = UpdateCalendarCommand,
    responses(
        (status = 200, description = "Calendar updated successfully", body = ApiResponse<Calendar>),
        (status = 404, description = "Calendar not found", body = ApiResponse<serde_json::Value>),
        (status = 400, description = "Invalid update payload", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Validation error (e.g. invalid contact_phone or public_label)", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_calendar(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateCalendarCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_calendar_admin(&tenant)?;
    let use_case = UpdateCalendarUseCase::new(state.calendar_repo.clone());
    let calendar = use_case.execute(tenant.tenant_id, id, cmd).await?;

    Ok(Json(ApiResponse::ok(calendar)))
}

/// Soft-deletes a calendar by ID (`tenant:admin` or `platform:admin`).
#[utoipa::path(
    delete,
    path = "/v1/calendars/{id}",
    tag = "Calendars",
    params(
        ("id" = Uuid, Path, description = "Calendar unique identifier")
    ),
    responses(
        (status = 200, description = "Calendar deleted successfully", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Calendar not found", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized tenant context", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires tenant:admin or platform:admin", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_calendar(
    State(state): State<AppState>,
    tenant: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_calendar_admin(&tenant)?;
    let use_case = DeleteCalendarUseCase::new(state.calendar_repo.clone());
    use_case.execute(tenant.tenant_id, id).await?;

    Ok(Json(ApiResponse::message("Calendar deleted successfully")))
}

/// Unauthenticated opt-in public schedule endpoint (zero PII).
/// Returns `404 Not Found` if the calendar does not exist, is soft-deleted, or has `is_public = false`.
#[utoipa::path(
    get,
    path = "/v1/public/calendars/{id}/schedule",
    tag = "Public",
    params(
        ("id" = Uuid, Path, description = "Public calendar unique identifier"),
        PublicScheduleQueryParams
    ),
    responses(
        (status = 200, description = "Zero-PII public calendar schedule", body = ApiResponse<PublicCalendarSchedule>),
        (status = 404, description = "Calendar not found or not public", body = ApiResponse<serde_json::Value>),
        (status = 422, description = "Invalid date format, from > to, range > 31 days, or invalid slot duration", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_public_calendar_schedule(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(params): Query<PublicScheduleQueryParams>,
) -> Result<impl IntoResponse, AppError> {
    let use_case = GetPublicCalendarScheduleUseCase::new(
        state.calendar_repo.clone(),
        state.event_repo.clone(),
    );
    let schedule = use_case
        .execute(PublicCalendarScheduleQuery {
            calendar_id: id,
            from: params.from,
            to: params.to,
            slot_duration_minutes: params.slot_duration_minutes,
        })
        .await?;

    let mut resp = Json(ApiResponse::ok(schedule)).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=30, stale-while-revalidate=60"),
    );
    Ok(resp)
}
