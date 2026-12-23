use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use chrono::{Duration, TimeZone, Utc};
use events_api::application::use_cases::{
    CreateCalendarCommand, CreateEventCommand, CreateEventExceptionCommand, UpdateCalendarCommand,
    UpdateEventCommand,
};
use events_api::domain::models::*;
use events_api::domain::repositories::{CalendarRepository, EventRepository};
use events_api::domain::services::scheduler::{NotificationScheduler, WebhookEventPayload};
use events_api::infrastructure::{MockNotificationScheduler, SqlxApiKeyValidator};
use events_api::presentation::{create_router, AppState};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{hash_api_key, ApiKeyValidator, AuthenticatedKey, HEADER_API_KEY};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

#[derive(Default)]
struct SharedMockCalendarRepo {
    calendars: Mutex<Vec<Calendar>>,
    settings: Mutex<HashMap<Uuid, CalendarSettings>>,
}

#[async_trait::async_trait]
impl CalendarRepository for SharedMockCalendarRepo {
    async fn create(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError> {
        let mut lock = self.calendars.lock().unwrap();
        if calendar.is_web_default {
            if let Some(owner_id) = calendar.owner_user_id {
                for existing in lock.iter_mut() {
                    if existing.tenant_id == tenant_id
                        && existing.owner_user_id == Some(owner_id)
                        && existing.is_web_default
                        && !existing.is_deleted()
                    {
                        existing.is_web_default = false;
                    }
                }
            }
        }
        lock.push(calendar.clone());
        Ok(calendar.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Calendar>, AppError> {
        let lock = self.calendars.lock().unwrap();
        Ok(lock
            .iter()
            .find(|c| c.tenant_id == tenant_id && c.id == id && !c.is_deleted())
            .cloned())
    }

    async fn find_public_by_id(&self, id: Uuid) -> Result<Option<PublicCalendarInfo>, AppError> {
        let lock = self.calendars.lock().unwrap();
        Ok(lock
            .iter()
            .find(|c| c.id == id && c.is_public && !c.is_deleted())
            .map(|c| PublicCalendarInfo {
                id: c.id,
                tenant_id: c.tenant_id,
                timezone: c.timezone.clone(),
                working_hours: c.working_hours.clone(),
            }))
    }

    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        let lock = self.calendars.lock().unwrap();
        let mut items: Vec<Calendar> = lock
            .iter()
            .filter(|c| c.tenant_id == tenant_id && !c.is_deleted())
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            a.display_order
                .cmp(&b.display_order)
                .then(a.created_at.cmp(&b.created_at))
        });
        Ok(items)
    }

    async fn find_public_web_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<Calendar>, AppError> {
        let lock = self.calendars.lock().unwrap();
        let mut items: Vec<Calendar> = lock
            .iter()
            .filter(|c| {
                c.tenant_id == tenant_id && c.is_public && c.is_web_default && !c.is_deleted()
            })
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            a.display_order
                .cmp(&b.display_order)
                .then(a.created_at.cmp(&b.created_at))
        });
        Ok(items)
    }

    async fn update(&self, tenant_id: Uuid, calendar: &Calendar) -> Result<Calendar, AppError> {
        let mut lock = self.calendars.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|c| c.tenant_id == tenant_id && c.id == calendar.id && !c.is_deleted())
        {
            if calendar.is_web_default {
                if let Some(owner_id) = calendar.owner_user_id {
                    for existing in lock.iter_mut() {
                        if existing.tenant_id == tenant_id
                            && existing.owner_user_id == Some(owner_id)
                            && existing.is_web_default
                            && !existing.is_deleted()
                            && existing.id != calendar.id
                        {
                            existing.is_web_default = false;
                        }
                    }
                }
            }
            lock[pos] = calendar.clone();
            Ok(calendar.clone())
        } else {
            Err(AppError::NotFound("Calendar not found".into()))
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.calendars.lock().unwrap();
        if let Some(c) = lock
            .iter_mut()
            .find(|c| c.tenant_id == tenant_id && c.id == id)
        {
            c.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    async fn get_settings(&self, tenant_id: Uuid) -> Result<CalendarSettings, AppError> {
        let lock = self.settings.lock().unwrap();
        Ok(lock.get(&tenant_id).cloned().unwrap_or_default())
    }

    async fn upsert_settings(
        &self,
        tenant_id: Uuid,
        settings: &CalendarSettings,
    ) -> Result<CalendarSettings, AppError> {
        self.settings
            .lock()
            .unwrap()
            .insert(tenant_id, settings.clone());
        Ok(settings.clone())
    }
}

#[derive(Default)]
struct SharedMockEventRepo {
    events: Mutex<Vec<Event>>,
    exceptions: Mutex<Vec<EventException>>,
}

#[async_trait::async_trait]
impl EventRepository for SharedMockEventRepo {
    async fn create(&self, _tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        self.events.lock().unwrap().push(event.clone());
        Ok(event.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Event>, AppError> {
        let lock = self.events.lock().unwrap();
        Ok(lock
            .iter()
            .find(|e| e.tenant_id == tenant_id && e.id == id && !e.is_deleted())
            .cloned())
    }

    async fn find_in_range(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        range: &TimeRange,
    ) -> Result<Vec<Event>, AppError> {
        let lock = self.events.lock().unwrap();
        Ok(lock
            .iter()
            .filter(|e| {
                e.tenant_id == tenant_id
                    && e.calendar_id == calendar_id
                    && !e.is_deleted()
                    && (e.time_range.overlaps(range) || e.is_recurring())
            })
            .cloned()
            .collect())
    }

    async fn find_by_criteria(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<Vec<Event>, AppError> {
        let lock = self.events.lock().unwrap();
        Ok(lock
            .iter()
            .filter(|e| e.tenant_id == tenant_id && e.calendar_id == calendar_id && !e.is_deleted())
            .cloned()
            .collect())
    }

    async fn find_exceptions(
        &self,
        tenant_id: Uuid,
        event_id: Uuid,
    ) -> Result<Vec<EventException>, AppError> {
        let lock = self.exceptions.lock().unwrap();
        Ok(lock
            .iter()
            .filter(|ex| ex.tenant_id == tenant_id && ex.event_id == event_id)
            .cloned()
            .collect())
    }

    async fn add_exception(
        &self,
        _tenant_id: Uuid,
        exception: &EventException,
    ) -> Result<EventException, AppError> {
        self.exceptions.lock().unwrap().push(exception.clone());
        Ok(exception.clone())
    }

    async fn update(&self, tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        let mut lock = self.events.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|e| e.tenant_id == tenant_id && e.id == event.id)
        {
            lock[pos] = event.clone();
            Ok(event.clone())
        } else {
            Err(AppError::NotFound("Event not found".into()))
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.events.lock().unwrap();
        if let Some(e) = lock
            .iter_mut()
            .find(|e| e.tenant_id == tenant_id && e.id == id)
        {
            e.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Default)]
struct TestInMemoryApiKeyValidator {
    keys: Mutex<HashMap<String, AuthenticatedKey>>,
}

impl TestInMemoryApiKeyValidator {
    fn register_key(&self, raw_key: &str, tenant_id: Uuid, scopes: Vec<String>) {
        let hash = hash_api_key(raw_key);
        self.keys.lock().unwrap().insert(
            hash,
            AuthenticatedKey {
                tenant_id,
                scopes,
                enabled_features: None,
            },
        );
    }
}

#[async_trait::async_trait]
impl ApiKeyValidator for TestInMemoryApiKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(self.keys.lock().unwrap().get(key_hash).cloned())
    }
}

fn setup_test_app(
    validator: Arc<dyn ApiKeyValidator>,
) -> (
    axum::Router,
    AppState,
    Arc<SharedMockCalendarRepo>,
    Arc<SharedMockEventRepo>,
) {
    let cal_repo = Arc::new(SharedMockCalendarRepo::default());
    let event_repo = Arc::new(SharedMockEventRepo::default());
    let state = AppState::new(cal_repo.clone(), event_repo.clone(), validator);
    let router = create_router(state.clone());
    (router, state, cal_repo, event_repo)
}

#[tokio::test]
async fn test_tenant_isolation_with_real_sqlx_api_keys_table() {
    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/events_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL not reachable at {db_url}. Skipping real DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();

    let raw_key_a = format!("ikeda_live_{}", Uuid::new_v4().simple());
    let raw_key_b = format!("ikeda_live_{}", Uuid::new_v4().simple());
    let hash_a = hash_api_key(&raw_key_a);
    let hash_b = hash_api_key(&raw_key_b);

    // 1. Insert real API Keys into PostgreSQL api_keys table (RLS-safe under NOBYPASSRLS)
    for (tid, name, key_hash) in [
        (tenant_a, "Tenant A Production Key", &hash_a),
        (tenant_b, "Tenant B Production Key", &hash_b),
    ] {
        let mut tx = pool.begin().await.expect("Failed to begin events key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ikeda_live', $3, '{"*"}', true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(key_hash)
        .execute(&mut *tx)
        .await
        .expect("Failed to insert Tenant API key");
        tx.commit().await.expect("Failed to commit events key tx");
    }

    // 2. Initialize application with real SqlxApiKeyValidator
    let sqlx_validator = Arc::new(SqlxApiKeyValidator::new(pool.clone()));
    let (app, _state, cal_repo, event_repo) = setup_test_app(sqlx_validator);

    // 3. Tenant A creates Calendar A via HTTP with X-Api-Key
    let cal_cmd = CreateCalendarCommand {
        name: "Tenant A Sensitive Calendar".to_string(),
        timezone: Some("UTC".to_string()),
        allow_overlaps: Some(false),
        ..Default::default()
    };

    let req_cal_a = Request::builder()
        .method("POST")
        .uri("/v1/calendars")
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, &raw_key_a)
        .body(Body::from(serde_json::to_string(&cal_cmd).unwrap()))
        .unwrap();

    let res_cal_a = app.clone().oneshot(req_cal_a).await.unwrap();
    assert_eq!(res_cal_a.status(), StatusCode::CREATED);
    let cal_bytes = axum::body::to_bytes(res_cal_a.into_body(), usize::MAX)
        .await
        .unwrap();
    let cal_json: serde_json::Value = serde_json::from_slice(&cal_bytes).unwrap();
    let cal_id = Uuid::parse_str(cal_json["data"]["id"].as_str().unwrap()).unwrap();

    // 4. Tenant A creates Event A via HTTP with X-Api-Key
    let now = Utc::now();
    let event_cmd = CreateEventCommand {
        calendar_id: cal_id,
        title: "Top Secret Strategy Review".to_string(),
        description: Some("Confidential".to_string()),
        starts_at: now + Duration::hours(1),
        ends_at: now + Duration::hours(2),
        timezone: None,
        rrule: None,
        status: None,
        external_resource_id: None,
        metadata: Some(serde_json::json!({ "budget": 500000 })),
    };

    let req_event_a = Request::builder()
        .method("POST")
        .uri("/v1/events")
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, &raw_key_a)
        .body(Body::from(serde_json::to_string(&event_cmd).unwrap()))
        .unwrap();

    let res_event_a = app.clone().oneshot(req_event_a).await.unwrap();
    assert_eq!(res_event_a.status(), StatusCode::CREATED);
    let event_bytes = axum::body::to_bytes(res_event_a.into_body(), usize::MAX)
        .await
        .unwrap();
    let event_json: serde_json::Value = serde_json::from_slice(&event_bytes).unwrap();
    let event_id = Uuid::parse_str(event_json["data"]["id"].as_str().unwrap()).unwrap();

    // 5. Tenant B attempts to list calendars with raw_key_b -> returns 0 items
    let req_b_list = Request::builder()
        .method("GET")
        .uri("/v1/calendars")
        .header(HEADER_API_KEY, &raw_key_b)
        .body(Body::empty())
        .unwrap();

    let res_b_list = app.clone().oneshot(req_b_list).await.unwrap();
    assert_eq!(res_b_list.status(), StatusCode::OK);
    let list_bytes = axum::body::to_bytes(res_b_list.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_json: serde_json::Value = serde_json::from_slice(&list_bytes).unwrap();
    assert_eq!(list_json["data"].as_array().unwrap().len(), 0);

    // 6. Tenant B attempts to GET Calendar A by ID with raw_key_b -> 404 NOT_FOUND
    let req_b_get_cal = Request::builder()
        .method("GET")
        .uri(format!("/v1/calendars/{cal_id}"))
        .header(HEADER_API_KEY, &raw_key_b)
        .body(Body::empty())
        .unwrap();

    let res_b_get_cal = app.clone().oneshot(req_b_get_cal).await.unwrap();
    assert_eq!(res_b_get_cal.status(), StatusCode::NOT_FOUND);

    // 7. Tenant B attempts to GET Event A by ID with raw_key_b -> 404 NOT_FOUND
    let req_b_get_event = Request::builder()
        .method("GET")
        .uri(format!("/v1/events/{event_id}"))
        .header(HEADER_API_KEY, &raw_key_b)
        .body(Body::empty())
        .unwrap();

    let res_b_get_event = app.clone().oneshot(req_b_get_event).await.unwrap();
    assert_eq!(res_b_get_event.status(), StatusCode::NOT_FOUND);

    // 8. Tenant B attempts to PATCH Event A with raw_key_b -> 404 NOT_FOUND
    let patch_cmd = UpdateEventCommand {
        title: Some("Hacked Event Title".to_string()),
        description: None,
        starts_at: None,
        ends_at: None,
        status: None,
        metadata: None,
    };
    let req_b_patch = Request::builder()
        .method("PATCH")
        .uri(format!("/v1/events/{event_id}"))
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, &raw_key_b)
        .body(Body::from(serde_json::to_string(&patch_cmd).unwrap()))
        .unwrap();

    let res_b_patch = app.clone().oneshot(req_b_patch).await.unwrap();
    assert_eq!(res_b_patch.status(), StatusCode::NOT_FOUND);

    // 9. Tenant B attempts to DELETE Event A with raw_key_b -> 404 NOT_FOUND
    let req_b_delete = Request::builder()
        .method("DELETE")
        .uri(format!("/v1/events/{event_id}"))
        .header(HEADER_API_KEY, &raw_key_b)
        .body(Body::empty())
        .unwrap();

    let res_b_delete = app.clone().oneshot(req_b_delete).await.unwrap();
    assert_eq!(res_b_delete.status(), StatusCode::NOT_FOUND);

    // 10. Attempt request with invalid API Key -> 401 UNAUTHORIZED
    let req_invalid = Request::builder()
        .method("GET")
        .uri("/v1/calendars")
        .header(HEADER_API_KEY, "invalid_bogus_key_xyz")
        .body(Body::empty())
        .unwrap();

    let res_invalid = app.clone().oneshot(req_invalid).await.unwrap();
    assert_eq!(res_invalid.status(), StatusCode::UNAUTHORIZED);

    // Verify Tenant A's event was never touched or deleted
    let event_check = event_repo.find_by_id(tenant_a, event_id).await.unwrap();
    assert!(event_check.is_some());
    assert_eq!(event_check.unwrap().title, "Top Secret Strategy Review");

    let cal_check = cal_repo.find_by_id(tenant_a, cal_id).await.unwrap();
    assert!(cal_check.is_some());
}

#[tokio::test]
async fn test_overlapping_events_on_strict_calendar_returns_409_conflict() {
    let mock_validator = Arc::new(TestInMemoryApiKeyValidator::default());
    let tenant_id = Uuid::new_v4();
    let api_key = "ikeda_test_key_strict_cal";
    mock_validator.register_key(api_key, tenant_id, vec!["*".into()]);

    let (app, _, _, _) = setup_test_app(mock_validator);

    // 1. Create strict calendar (allow_overlaps = false)
    let cal_cmd = CreateCalendarCommand {
        name: "Doctor Examination Room".to_string(),
        timezone: Some("UTC".to_string()),
        allow_overlaps: Some(false),
        ..Default::default()
    };

    let req = Request::builder()
        .method("POST")
        .uri("/v1/calendars")
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, api_key)
        .body(Body::from(serde_json::to_string(&cal_cmd).unwrap()))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let body_bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let cal_json: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
    let cal_id = cal_json["data"]["id"].as_str().unwrap();

    let now = Utc::now();
    let start_1 = now + Duration::hours(2);
    let end_1 = now + Duration::hours(3);

    // 2. Schedule First Event (14:00 - 15:00) -> 201 Created
    let event1_cmd = CreateEventCommand {
        calendar_id: Uuid::parse_str(cal_id).unwrap(),
        title: "Surgery Appointment 1".to_string(),
        description: None,
        starts_at: start_1,
        ends_at: end_1,
        timezone: None,
        rrule: None,
        status: None,
        external_resource_id: None,
        metadata: None,
    };

    let req = Request::builder()
        .method("POST")
        .uri("/v1/events")
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, api_key)
        .body(Body::from(serde_json::to_string(&event1_cmd).unwrap()))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);

    // 3. Schedule Colliding Event (14:30 - 15:30) -> 409 Conflict
    let event2_cmd = CreateEventCommand {
        calendar_id: Uuid::parse_str(cal_id).unwrap(),
        title: "Conflicting Surgery".to_string(),
        description: None,
        starts_at: start_1 + Duration::minutes(30),
        ends_at: end_1 + Duration::minutes(30),
        timezone: None,
        rrule: None,
        status: None,
        external_resource_id: None,
        metadata: None,
    };

    let req = Request::builder()
        .method("POST")
        .uri("/v1/events")
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, api_key)
        .body(Body::from(serde_json::to_string(&event2_cmd).unwrap()))
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    let body_bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let err_json: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(err_json["success"], false);
    assert!(err_json["message"].as_str().unwrap().contains("conflicts"));
}

#[tokio::test]
async fn test_recurring_event_with_cancellation_exception_returns_exact_occurrences() {
    let mock_validator = Arc::new(TestInMemoryApiKeyValidator::default());
    let tenant_id = Uuid::new_v4();
    let api_key = "ikeda_test_key_recurring";
    mock_validator.register_key(api_key, tenant_id, vec!["*".into()]);

    let (app, state, _, _) = setup_test_app(mock_validator);

    let cal = Calendar::new(tenant_id, "Gym Class", "UTC", true, None);
    let created_cal = state.calendar_repo.create(tenant_id, &cal).await.unwrap();

    // 1. Create a daily recurring event for 5 days
    let start_date = Utc.with_ymd_and_hms(2026, 12, 1, 9, 0, 0).unwrap();
    let end_date = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();

    let event = Event::new(
        tenant_id,
        created_cal.id,
        "Daily Yoga",
        None,
        TimeRange::new(start_date, end_date).unwrap(),
        "UTC",
        Some("FREQ=DAILY;COUNT=5".to_string()),
        EventStatus::Confirmed,
        None,
        serde_json::json!({}),
    );
    let created_event = state.event_repo.create(tenant_id, &event).await.unwrap();

    // 2. Add an exception cancelling day 3 (2026-12-03)
    let day3_dt = Utc.with_ymd_and_hms(2026, 12, 3, 9, 0, 0).unwrap();
    let exception = EventException::cancel(tenant_id, created_event.id, day3_dt);
    state
        .event_repo
        .add_exception(tenant_id, &exception)
        .await
        .unwrap();

    // 3. Query occurrences via GET /v1/events across the 5 days
    let query_start = Utc
        .with_ymd_and_hms(2026, 12, 1, 0, 0, 0)
        .unwrap()
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let query_end = Utc
        .with_ymd_and_hms(2026, 12, 6, 0, 0, 0)
        .unwrap()
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();

    let uri = format!(
        "/v1/events?calendar_id={}&starts_at={}&ends_at={}",
        created_cal.id, query_start, query_end
    );

    let req = Request::builder()
        .method("GET")
        .uri(&uri)
        .header(HEADER_API_KEY, api_key)
        .body(Body::empty())
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let body_bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let body_json: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
    let instances = body_json["data"].as_array().unwrap();

    // Exactly 4 occurrences returned (Day 1, Day 2, Day 4, Day 5) - Day 3 was cancelled!
    assert_eq!(instances.len(), 4);
}

#[tokio::test]
async fn test_calendar_and_event_crud_via_http() {
    let mock_validator = Arc::new(TestInMemoryApiKeyValidator::default());
    let tenant_id = Uuid::new_v4();
    let api_key = "ikeda_crud_key";
    mock_validator.register_key(api_key, tenant_id, vec!["*".into()]);

    let (app, _, _, _) = setup_test_app(mock_validator);

    // 1. Create Calendar
    let create_cal = CreateCalendarCommand {
        name: "Conference Hall".to_string(),
        timezone: Some("UTC".to_string()),
        allow_overlaps: Some(true),
        ..Default::default()
    };
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/calendars")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, api_key)
                .body(Body::from(serde_json::to_string(&create_cal).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let cal_id = Uuid::parse_str(json["data"]["id"].as_str().unwrap()).unwrap();

    // 2. Patch Calendar
    let patch_cal = UpdateCalendarCommand {
        name: Some("Grand Hall".to_string()),
        ..Default::default()
    };
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/calendars/{cal_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, api_key)
                .body(Body::from(serde_json::to_string(&patch_cal).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 3. Delete Calendar
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/calendars/{cal_id}"))
                .header(HEADER_API_KEY, api_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_create_event_exception_endpoint() {
    let mock_validator = Arc::new(TestInMemoryApiKeyValidator::default());
    let tenant_id = Uuid::new_v4();
    let api_key = "ikeda_exception_key";
    mock_validator.register_key(api_key, tenant_id, vec!["*".into()]);

    let (app, state, _, _) = setup_test_app(mock_validator);

    let cal = Calendar::new(tenant_id, "Yoga Studio", "UTC", true, None);
    let created_cal = state.calendar_repo.create(tenant_id, &cal).await.unwrap();

    let now = Utc::now();
    let recurring = Event::new(
        tenant_id,
        created_cal.id,
        "Daily Practice",
        None,
        TimeRange::new(now, now + Duration::hours(1)).unwrap(),
        "UTC",
        Some("FREQ=DAILY;COUNT=7".to_string()),
        EventStatus::Confirmed,
        None,
        serde_json::json!({}),
    );
    let created_event = state
        .event_repo
        .create(tenant_id, &recurring)
        .await
        .unwrap();

    let cmd = CreateEventExceptionCommand {
        original_starts_at: now + Duration::days(2),
        is_cancelled: true,
        rescheduled_starts_at: None,
        rescheduled_ends_at: None,
    };

    let req = Request::builder()
        .method("POST")
        .uri(format!("/v1/events/{}/exceptions", created_event.id))
        .header(header::CONTENT_TYPE, "application/json")
        .header(HEADER_API_KEY, api_key)
        .body(Body::from(serde_json::to_string(&cmd).unwrap()))
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
}

#[tokio::test]
async fn test_qstash_scheduler_integration() {
    let scheduler = MockNotificationScheduler::default();
    let tenant_id = Uuid::new_v4();
    let event_id = Uuid::new_v4();
    let calendar_id = Uuid::new_v4();
    let now = Utc::now();
    let reminder_time = now + Duration::minutes(15);

    let payload = WebhookEventPayload {
        event_id,
        tenant_id,
        calendar_id,
        event_type: "event.reminder".to_string(),
        starts_at: now + Duration::hours(1),
        ends_at: now + Duration::hours(2),
        title: "Doctor Consultation".to_string(),
        metadata: serde_json::json!({ "customer_email": "patient@example.com" }),
    };

    let msg_id = scheduler
        .schedule_reminder(
            tenant_id,
            "https://api.client.com/webhooks/reminder",
            reminder_time,
            payload.clone(),
        )
        .await
        .unwrap();

    assert!(msg_id.starts_with("mock_msg_"));

    let lock = scheduler.scheduled_reminders.lock().unwrap();
    assert_eq!(lock.len(), 1);
    assert_eq!(lock[0].0, "https://api.client.com/webhooks/reminder");
    assert_eq!(lock[0].1, reminder_time);
    assert_eq!(lock[0].2, payload);
}

#[tokio::test]
async fn test_public_web_calendars_isolation_zero_pii_etag_swap_validation_and_rbac() {
    let mock_validator = Arc::new(TestInMemoryApiKeyValidator::default());
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let owner_1 = Uuid::new_v4();
    let owner_2 = Uuid::new_v4();

    let key_a_admin = "ikeda_key_a_admin";
    let key_a_read = "ikeda_key_a_read";
    let key_a_staff = "ikeda_key_a_staff";
    let key_b_admin = "ikeda_key_b_admin";
    let key_b_read = "ikeda_key_b_read";

    mock_validator.register_key(key_a_admin, tenant_a, vec!["tenant:admin".into()]);
    mock_validator.register_key(key_a_read, tenant_a, vec!["events:read".into()]);
    mock_validator.register_key(
        key_a_staff,
        tenant_a,
        vec!["tenant:member".into(), "events:write".into()],
    );
    mock_validator.register_key(key_b_admin, tenant_b, vec!["tenant:admin".into()]);
    mock_validator.register_key(key_b_read, tenant_b, vec!["events:read".into()]);

    let (app, _, _, _) = setup_test_app(mock_validator);

    // 1. Staff (even with events:write) gets 403 on POST /v1/calendars
    let res_staff_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/calendars")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_staff)
                .body(Body::from(
                    serde_json::json!({ "name": "Blocked Staff Calendar" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_create.status(), StatusCode::FORBIDDEN);

    // 2. Invalid contact_phone returns 422 Unprocessable Entity
    let res_bad_phone = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/calendars")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_admin)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Bad Phone",
                        "contact_phone": "<script>alert(1)</script>"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bad_phone.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 3. Tenant A creates 2 calendars for owner_1 (second swaps first as web default)
    //    and 1 calendar for owner_2 (unaffected by owner_1's swap)
    let create_cal = |key: &str, body: serde_json::Value| {
        let app_clone = app.clone();
        let key_owned = key.to_string();
        async move {
            let res = app_clone
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/v1/calendars")
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(HEADER_API_KEY, key_owned)
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::CREATED);
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            Uuid::parse_str(json["data"]["id"].as_str().unwrap()).unwrap()
        }
    };

    let cal_a1 = create_cal(
        key_a_admin,
        serde_json::json!({
            "name": "Camila Box 1",
            "timezone": "America/Santiago",
            "is_public": true,
            "owner_user_id": owner_1,
            "is_web_default": true,
            "public_label": "Camila · Masoterapia",
            "contact_phone": "+56 9 1111 1111",
            "display_order": 2
        }),
    )
    .await;

    let cal_a2 = create_cal(
        key_a_admin,
        serde_json::json!({
            "name": "Camila Box 2",
            "timezone": "America/Santiago",
            "is_public": true,
            "owner_user_id": owner_1,
            "is_web_default": false,
            "public_label": "Camila · Pilates",
            "contact_phone": "+56 9 2222 2222",
            "display_order": 1
        }),
    )
    .await;

    let cal_a_owner2 = create_cal(
        key_a_admin,
        serde_json::json!({
            "name": "Diego Box",
            "timezone": "America/Santiago",
            "is_public": true,
            "owner_user_id": owner_2,
            "is_web_default": true,
            "public_label": "Diego · Kinesiología",
            "contact_phone": "+56 9 3333 3333",
            "display_order": 0
        }),
    )
    .await;

    // Tenant B creates a public web-default calendar with sensitive phone
    let cal_b1 = create_cal(
        key_b_admin,
        serde_json::json!({
            "name": "Tenant B Secret Calendar",
            "timezone": "America/Santiago",
            "is_public": true,
            "owner_user_id": owner_1,
            "is_web_default": true,
            "public_label": "Tenant B Pro",
            "contact_phone": "+56 9 9999 9999",
            "display_order": 0
        }),
    )
    .await;

    // 4. Staff gets 403 on PATCH /v1/calendars/{id}
    let res_staff_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/calendars/{cal_a2}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_staff)
                .body(Body::from(
                    serde_json::json!({ "is_web_default": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_patch.status(), StatusCode::FORBIDDEN);

    // 5. Tenant B cannot PATCH Tenant A's calendar (404)
    let res_cross_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/calendars/{cal_a1}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_b_admin)
                .body(Body::from(
                    serde_json::json!({ "name": "Hijacked" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_cross_patch.status(), StatusCode::NOT_FOUND);

    // 6. Atomic swap Case A: PATCH { is_web_default: true } WITHOUT resending owner_user_id
    //    unsets cal_a1 while keeping cal_a_owner2 and cal_b1 intact.
    let res_swap_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/calendars/{cal_a2}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_admin)
                .body(Body::from(
                    serde_json::json!({ "is_web_default": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_swap_a.status(), StatusCode::OK);

    // 7. GET /v1/public/calendars for Tenant A (read-only key) returns ONLY cal_a_owner2 & cal_a2
    //    ordered by display_order ASC, NEVER includes owner_user_id, and supports ETag + 304
    let res_pub_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/public/calendars")
                .header(HEADER_API_KEY, key_a_read)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_pub_a.status(), StatusCode::OK);
    let etag_a = res_pub_a
        .headers()
        .get(header::ETAG)
        .expect("ETag header must be present")
        .to_str()
        .unwrap()
        .to_string();
    assert!(res_pub_a.headers().contains_key(header::CACHE_CONTROL));

    let bytes_a = axum::body::to_bytes(res_pub_a.into_body(), usize::MAX)
        .await
        .unwrap();
    let json_a: serde_json::Value = serde_json::from_slice(&bytes_a).unwrap();
    assert_eq!(json_a["data"]["whatsapp_mode"], "GENERAL");
    let list_a = json_a["data"]["calendars"].as_array().unwrap();
    assert_eq!(list_a.len(), 2);
    assert_eq!(list_a[0]["id"], cal_a_owner2.to_string());
    assert_eq!(list_a[1]["id"], cal_a2.to_string());
    for item in list_a {
        assert!(
            item.get("owner_user_id").is_none(),
            "owner_user_id MUST NEVER be exposed in /v1/public/calendars"
        );
        assert!(item.get("tenant_id").is_none());
        assert_eq!(item["slot_interval_minutes"], 30);
    }

    // 304 Not Modified on matching If-None-Match
    let res_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/public/calendars")
                .header(HEADER_API_KEY, key_a_read)
                .header(header::IF_NONE_MATCH, &etag_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_304.status(), StatusCode::NOT_MODIFIED);

    // 7b. Staff gets 403 on PATCH /v1/calendar-settings
    let res_staff_settings = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/calendar-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_staff)
                .body(Body::from(
                    serde_json::json!({ "whatsapp_mode": "PER_CALENDAR" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_settings.status(), StatusCode::FORBIDDEN);

    // 7c. Admin updates whatsapp_mode -> PER_CALENDAR, which invalidates GET /v1/public/calendars ETag
    let res_patch_settings = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/calendar-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_admin)
                .body(Body::from(
                    serde_json::json!({ "whatsapp_mode": "PER_CALENDAR" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_patch_settings.status(), StatusCode::OK);

    // Old ETag must now return 200 OK (not 304) with updated whatsapp_mode = PER_CALENDAR
    let res_after_mode = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/public/calendars")
                .header(HEADER_API_KEY, key_a_read)
                .header(header::IF_NONE_MATCH, &etag_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_after_mode.status(), StatusCode::OK);
    let etag_a_after = res_after_mode
        .headers()
        .get(header::ETAG)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert_ne!(etag_a, etag_a_after);
    let bytes_after = axum::body::to_bytes(res_after_mode.into_body(), usize::MAX)
        .await
        .unwrap();
    let json_after: serde_json::Value = serde_json::from_slice(&bytes_after).unwrap();
    assert_eq!(json_after["data"]["whatsapp_mode"], "PER_CALENDAR");

    // Tenant B still has GENERAL and only sees cal_b1 (zero leakage of Tenant A's calendars or settings)
    let res_pub_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/public/calendars")
                .header(HEADER_API_KEY, key_b_read)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_pub_b.status(), StatusCode::OK);
    let bytes_b = axum::body::to_bytes(res_pub_b.into_body(), usize::MAX)
        .await
        .unwrap();
    let json_b: serde_json::Value = serde_json::from_slice(&bytes_b).unwrap();
    assert_eq!(json_b["data"]["whatsapp_mode"], "GENERAL");
    let list_b = json_b["data"]["calendars"].as_array().unwrap();
    assert_eq!(list_b.len(), 1);
    assert_eq!(list_b[0]["id"], cal_b1.to_string());

    // 8. Atomic swap Case B: reassigning owner_user_id on a calendar that already has is_web_default=true
    //    swaps the new owner's existing default (cal_a_owner2) without error, and allows clearing contact_phone to null.
    let res_swap_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/calendars/{cal_a2}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, key_a_admin)
                .body(Body::from(
                    serde_json::json!({
                        "owner_user_id": owner_2,
                        "contact_phone": null
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_swap_b.status(), StatusCode::OK);
    let bytes_swap_b = axum::body::to_bytes(res_swap_b.into_body(), usize::MAX)
        .await
        .unwrap();
    let json_swap_b: serde_json::Value = serde_json::from_slice(&bytes_swap_b).unwrap();
    assert_eq!(json_swap_b["data"]["owner_user_id"], owner_2.to_string());
    assert_eq!(json_swap_b["data"]["is_web_default"], true);
    assert!(json_swap_b["data"]["contact_phone"].is_null());

    // Now Tenant A only has cal_a2 as web default (cal_a_owner2 was unset atomically)
    let res_pub_a2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/public/calendars")
                .header(HEADER_API_KEY, key_a_read)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let bytes_a2 = axum::body::to_bytes(res_pub_a2.into_body(), usize::MAX)
        .await
        .unwrap();
    let json_a2: serde_json::Value = serde_json::from_slice(&bytes_a2).unwrap();
    let list_a2 = json_a2["data"]["calendars"].as_array().unwrap();
    assert_eq!(list_a2.len(), 1);
    assert_eq!(list_a2[0]["id"], cal_a2.to_string());
    assert!(list_a2[0]["contact_phone"].is_null());
}

#[tokio::test]
async fn test_calendar_web_default_atomic_swap_and_rls_on_postgres() {
    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/events_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL not reachable at {db_url}. Skipping real RLS swap test.");
            return;
        }
    };

    let repo = Arc::new(
        events_api::infrastructure::repositories::SqlxCalendarRepository::new(pool.clone()),
    );
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let owner_1 = Uuid::new_v4();
    let owner_2 = Uuid::new_v4();

    let create_uc = events_api::application::use_cases::CreateCalendarUseCase::new(repo.clone());
    let update_uc = events_api::application::use_cases::UpdateCalendarUseCase::new(repo.clone());

    let cal_a1 = create_uc
        .execute(
            tenant_a,
            CreateCalendarCommand {
                name: "PG A1".into(),
                timezone: Some("America/Santiago".into()),
                allow_overlaps: Some(false),
                is_public: Some(true),
                owner_user_id: Some(owner_1),
                is_web_default: Some(true),
                public_label: Some("A1 Web".into()),
                contact_phone: Some("+56 9 1234 5678".into()),
                display_order: Some(2),
                working_hours: None,
            },
        )
        .await
        .expect("create cal_a1");

    let cal_a2 = create_uc
        .execute(
            tenant_a,
            CreateCalendarCommand {
                name: "PG A2".into(),
                timezone: Some("America/Santiago".into()),
                allow_overlaps: Some(false),
                is_public: Some(true),
                owner_user_id: Some(owner_1),
                is_web_default: Some(false),
                public_label: Some("A2 Web".into()),
                contact_phone: Some("+56 9 8765 4321".into()),
                display_order: Some(1),
                working_hours: None,
            },
        )
        .await
        .expect("create cal_a2");

    let cal_a_o2 = create_uc
        .execute(
            tenant_a,
            CreateCalendarCommand {
                name: "PG A Owner2".into(),
                timezone: Some("America/Santiago".into()),
                allow_overlaps: Some(false),
                is_public: Some(true),
                owner_user_id: Some(owner_2),
                is_web_default: Some(true),
                public_label: Some("Owner2 Web".into()),
                contact_phone: None,
                display_order: Some(0),
                working_hours: None,
            },
        )
        .await
        .expect("create cal_a_o2");

    let cal_b1 = create_uc
        .execute(
            tenant_b,
            CreateCalendarCommand {
                name: "PG B1".into(),
                timezone: Some("America/Santiago".into()),
                allow_overlaps: Some(false),
                is_public: Some(true),
                owner_user_id: Some(owner_1),
                is_web_default: Some(true),
                public_label: Some("B1 Web".into()),
                contact_phone: Some("+56 9 0000 0000".into()),
                display_order: Some(0),
                working_hours: None,
            },
        )
        .await
        .expect("create cal_b1");

    // Swap Case A: set is_web_default = true on cal_a2 without sending owner_user_id
    let updated_a2 = update_uc
        .execute(
            tenant_a,
            cal_a2.id,
            UpdateCalendarCommand {
                is_web_default: Some(true),
                ..Default::default()
            },
        )
        .await
        .expect("swap case A must succeed without 23505");
    assert!(updated_a2.is_web_default);
    assert_eq!(updated_a2.owner_user_id, Some(owner_1));

    let refreshed_a1 = repo.find_by_id(tenant_a, cal_a1.id).await.unwrap().unwrap();
    assert!(!refreshed_a1.is_web_default);

    // Swap Case B: reassign owner_user_id = owner_2 on cal_a2 (which already has is_web_default = true)
    let reassigned_a2 = update_uc
        .execute(
            tenant_a,
            cal_a2.id,
            UpdateCalendarCommand {
                owner_user_id: Some(Some(owner_2)),
                ..Default::default()
            },
        )
        .await
        .expect("swap case B must succeed without 23505");
    assert!(reassigned_a2.is_web_default);
    assert_eq!(reassigned_a2.owner_user_id, Some(owner_2));

    let refreshed_a_o2 = repo
        .find_by_id(tenant_a, cal_a_o2.id)
        .await
        .unwrap()
        .unwrap();
    assert!(!refreshed_a_o2.is_web_default);

    // RLS isolation: Tenant A only sees cal_a2; Tenant B only sees cal_b1
    let pub_a = repo.find_public_web_by_tenant(tenant_a).await.unwrap();
    assert_eq!(pub_a.len(), 1);
    assert_eq!(pub_a[0].id, cal_a2.id);

    let pub_b = repo.find_public_web_by_tenant(tenant_b).await.unwrap();
    assert_eq!(pub_b.len(), 1);
    assert_eq!(pub_b[0].id, cal_b1.id);

    // Tenant B cannot update Tenant A's calendar
    let cross_err = update_uc
        .execute(
            tenant_b,
            cal_a2.id,
            UpdateCalendarCommand {
                name: Some("Cross Tenant".into()),
                ..Default::default()
            },
        )
        .await;
    assert!(matches!(cross_err, Err(AppError::NotFound(_))));

    // RLS isolation for calendar_settings (default GENERAL, upsert PER_CALENDAR on Tenant A only)
    assert_eq!(
        repo.get_settings(tenant_a).await.unwrap().whatsapp_mode,
        CalendarWhatsappMode::General
    );
    assert_eq!(
        repo.get_settings(tenant_b).await.unwrap().whatsapp_mode,
        CalendarWhatsappMode::General
    );

    let saved_a = repo
        .upsert_settings(
            tenant_a,
            &CalendarSettings {
                whatsapp_mode: CalendarWhatsappMode::PerCalendar,
            },
        )
        .await
        .expect("upsert calendar_settings for tenant_a");
    assert_eq!(saved_a.whatsapp_mode, CalendarWhatsappMode::PerCalendar);
    assert_eq!(
        repo.get_settings(tenant_a).await.unwrap().whatsapp_mode,
        CalendarWhatsappMode::PerCalendar
    );
    // Tenant B must remain completely isolated (still GENERAL)
    assert_eq!(
        repo.get_settings(tenant_b).await.unwrap().whatsapp_mode,
        CalendarWhatsappMode::General
    );
}
