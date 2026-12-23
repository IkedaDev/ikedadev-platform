use super::calendar_handlers::{self, *};
use super::event_handlers::{self, *};
use super::state::AppState;
use crate::application::use_cases::{
    CreateCalendarCommand, CreateEventCommand, CreateEventExceptionCommand, UpdateCalendarCommand,
    UpdateCalendarSettingsCommand, UpdateEventCommand,
};
use crate::domain::models::{
    AvailabilityResult, Calendar, CalendarSettings, CalendarWhatsappMode, Event, EventException,
    EventInstance, EventStatus, PublicCalendarSchedule, PublicCalendarsResponse, PublicWebCalendar,
    TimeRange,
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
    /// Service running state.
    pub status: String,
    /// Service identifier.
    pub service: String,
    /// Semantic version of the service.
    pub version: String,
}

/// OpenAPI documentation schema definition for Events API.
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        calendar_handlers::create_calendar,
        calendar_handlers::list_calendars,
        calendar_handlers::get_calendar_settings,
        calendar_handlers::patch_calendar_settings,
        calendar_handlers::list_public_calendars,
        calendar_handlers::get_calendar,
        calendar_handlers::patch_calendar,
        calendar_handlers::delete_calendar,
        calendar_handlers::get_public_calendar_schedule,
        event_handlers::create_event,
        event_handlers::list_events_by_range,
        event_handlers::search_events,
        event_handlers::get_event,
        event_handlers::patch_event,
        event_handlers::delete_event,
        event_handlers::create_event_exception,
        event_handlers::get_calendar_availability
    ),
    components(
        schemas(
            HealthStatus,
            ApiResponse<HealthStatus>,
            ApiResponse<Calendar>,
            ApiResponse<Vec<Calendar>>,
            ApiResponse<CalendarSettings>,
            ApiResponse<PublicCalendarsResponse>,
            ApiResponse<Event>,
            ApiResponse<Vec<EventInstance>>,
            ApiResponse<EventException>,
            ApiResponse<AvailabilityResult>,
            ApiResponse<PublicCalendarSchedule>,
            Calendar,
            CalendarSettings,
            CalendarWhatsappMode,
            UpdateCalendarSettingsCommand,
            PublicCalendarsResponse,
            PublicWebCalendar,
            CreateCalendarCommand,
            UpdateCalendarCommand,
            Event,
            CreateEventCommand,
            UpdateEventCommand,
            CreateEventExceptionCommand,
            EventException,
            EventInstance,
            EventStatus,
            TimeRange,
            AvailabilityResult,
            PublicCalendarSchedule,
            PublicScheduleQueryParams,
            EventQueryParams,
            EventSearchRequest,
            AvailabilityQueryParams,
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
        (name = "Calendars", description = "Tenant calendar management and availability calculation"),
        (name = "Public", description = "Unauthenticated opt-in public calendar availability (zero PII)"),
        (name = "Events", description = "Multi-tenant event scheduling, recurrence expansion and criteria search")
    ),
    info(
        title = "IkedaDev Events API",
        version = "0.1.0",
        description = "Multi-tenant Calendar and Event management service with RFC 5545 recurrence and dynamic criteria filtering."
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
        service: "events-api".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

/// Builds and configures the presentation router with default standalone options.
pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

/// Builds and configures the presentation router with explicit mounting options.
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
        // Calendars & Calendar Settings
        .route("/v1/calendars", post(create_calendar).get(list_calendars))
        .route(
            "/v1/calendar-settings",
            get(get_calendar_settings).patch(patch_calendar_settings),
        )
        .route("/v1/public/calendars", get(list_public_calendars))
        .route(
            "/v1/calendars/{id}",
            get(get_calendar)
                .patch(patch_calendar)
                .delete(delete_calendar),
        )
        .route(
            "/v1/calendars/{id}/availability",
            get(get_calendar_availability),
        )
        // Events
        .route("/v1/events", post(create_event).get(list_events_by_range))
        .route("/v1/events/search", post(search_events))
        .route(
            "/v1/events/{id}",
            get(get_event).patch(patch_event).delete(delete_event),
        )
        .route("/v1/events/{id}/exceptions", post(create_event_exception))
        .layer(require_feature_layer(&state, "events"));

    Router::new()
        // Health
        .route("/health", get(health_check))
        .merge(protected)
        // Public opt-in schedule (no auth, zero PII — outside feature layer)
        .route(
            "/v1/public/calendars/{id}/schedule",
            get(get_public_calendar_schedule),
        )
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
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(state)
}
