use async_trait::async_trait;
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
};
use events_api::domain::models::{
    Calendar, CalendarSettings, Event, EventException, PublicCalendarInfo, TimeRange,
};
use events_api::domain::repositories::{CalendarRepository, EventRepository};
use events_api::presentation::{create_router, AppState};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey};
use std::collections::HashSet;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

struct DummyCalendarRepo;
#[async_trait]
impl CalendarRepository for DummyCalendarRepo {
    async fn create(&self, _tenant_id: Uuid, cal: &Calendar) -> Result<Calendar, AppError> {
        Ok(cal.clone())
    }
    async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        Ok(Vec::new())
    }
    async fn find_public_web_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(&self, _tenant_id: Uuid, _id: Uuid) -> Result<Option<Calendar>, AppError> {
        Ok(None)
    }
    async fn find_public_by_id(&self, _id: Uuid) -> Result<Option<PublicCalendarInfo>, AppError> {
        Ok(None)
    }
    async fn update(&self, _tenant_id: Uuid, cal: &Calendar) -> Result<Calendar, AppError> {
        Ok(cal.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
    async fn get_settings(&self, _tenant_id: Uuid) -> Result<CalendarSettings, AppError> {
        Ok(CalendarSettings::default())
    }
    async fn upsert_settings(
        &self,
        _tenant_id: Uuid,
        settings: &CalendarSettings,
    ) -> Result<CalendarSettings, AppError> {
        Ok(settings.clone())
    }
}

struct DummyEventRepo;
#[async_trait]
impl EventRepository for DummyEventRepo {
    async fn create(&self, _tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        Ok(event.clone())
    }
    async fn find_by_id(&self, _tenant_id: Uuid, _id: Uuid) -> Result<Option<Event>, AppError> {
        Ok(None)
    }
    async fn find_in_range(
        &self,
        _tenant_id: Uuid,
        _calendar_id: Uuid,
        _range: &TimeRange,
    ) -> Result<Vec<Event>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_criteria(
        &self,
        _tenant_id: Uuid,
        _calendar_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<Vec<Event>, AppError> {
        Ok(Vec::new())
    }
    async fn update(&self, _tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        Ok(event.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
    async fn add_exception(
        &self,
        _tenant_id: Uuid,
        ex: &EventException,
    ) -> Result<EventException, AppError> {
        Ok(ex.clone())
    }
    async fn find_exceptions(
        &self,
        _tenant_id: Uuid,
        _event_id: Uuid,
    ) -> Result<Vec<EventException>, AppError> {
        Ok(Vec::new())
    }
}

struct FeatureValidator {
    enabled: HashSet<String>,
}

#[async_trait]
impl ApiKeyValidator for FeatureValidator {
    async fn validate_key_hash(&self, _h: &str) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(Some(AuthenticatedKey {
            tenant_id: Uuid::new_v4(),
            scopes: vec!["events:read".to_string()],
            enabled_features: Some(self.enabled.clone()),
        }))
    }
}

#[tokio::test]
async fn test_events_api_blocks_disabled_module_and_keeps_public_and_health_exempt() {
    let validator = Arc::new(FeatureValidator {
        enabled: HashSet::from(["crm".to_string()]),
    });
    let state = AppState::new(
        Arc::new(DummyCalendarRepo),
        Arc::new(DummyEventRepo),
        validator,
    );
    let app = create_router(state);

    // /v1/calendars is blocked with 403 MODULE_DISABLED
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/calendars")
                .header("X-Api-Key", "ik_test_no_events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let json_body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json_body["code"], "MODULE_DISABLED");

    // /v1/public/calendars/{id}/schedule is exempt from feature guard (returns 404 from repo, not 403)
    let cal_id = Uuid::new_v4();
    let public_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/v1/public/calendars/{cal_id}/schedule?from=2026-12-06&to=2026-12-07"
                ))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(public_res.status(), StatusCode::NOT_FOUND);

    // /health remains exempt and returns 200
    let health = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health.status(), StatusCode::OK);
}
