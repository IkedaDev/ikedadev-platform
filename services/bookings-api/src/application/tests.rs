use crate::application::use_cases::{
    CreateBookingCommand, CreateBookingUseCase, DeleteBookingUseCase, GetBookingUseCase,
    TransitionBookingStatusCommand, TransitionBookingStatusUseCase, UpdateBookingCommand,
    UpdateBookingUseCase,
};
use crate::domain::models::{Booking, BookingStatus};
use crate::domain::repositories::{
    BookingRepository, BookingSearchPage, IdempotencyRecord, IdempotentCreateResult,
};
use crate::domain::services::{
    BookingItemInput, MAX_BOOKING_CANCELLATION_REASON_LEN, MAX_BOOKING_NOTES_LEN,
    MAX_BOOKING_TIMEZONE_LEN, MAX_ITEM_NAME_SNAPSHOT_LEN, MAX_ITEM_SKU_SNAPSHOT_LEN,
};
use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct InMemoryBookingRepo {
    bookings: Mutex<HashMap<(Uuid, Uuid), Booking>>,
    idempotency: Mutex<HashMap<(Uuid, String), IdempotencyRecord>>,
}

#[async_trait]
impl BookingRepository for InMemoryBookingRepo {
    async fn create_with_idempotency(
        &self,
        tenant_id: Uuid,
        booking: &Booking,
        idempotency: Option<(&str, &str, DateTime<Utc>)>,
    ) -> Result<IdempotentCreateResult, AppError> {
        if let Some((key, req_hash, expires_at)) = idempotency {
            let mut idem_map = self.idempotency.lock().unwrap();
            if let Some(existing) = idem_map.get(&(tenant_id, key.to_string())) {
                if existing.expires_at > Utc::now() {
                    if existing.request_hash == req_hash {
                        return Ok(IdempotentCreateResult::Replayed {
                            status: existing.response_status,
                            body: existing.response_body.clone(),
                        });
                    }
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different request payload".to_string(),
                    ));
                }
            }
            let body = serde_json::to_value(ApiResponse::created(
                booking.clone(),
                "Booking created successfully",
            ))
            .unwrap();
            idem_map.insert(
                (tenant_id, key.to_string()),
                IdempotencyRecord {
                    key: key.to_string(),
                    request_hash: req_hash.to_string(),
                    response_status: 201,
                    response_body: body,
                    expires_at,
                },
            );
        }

        let mut map = self.bookings.lock().unwrap();
        map.insert((tenant_id, booking.id), booking.clone());
        Ok(IdempotentCreateResult::Created(Box::new(booking.clone())))
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Booking>, AppError> {
        let map = self.bookings.lock().unwrap();
        Ok(map
            .get(&(tenant_id, id))
            .filter(|b| b.deleted_at.is_none())
            .cloned())
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        booking: &Booking,
        expected_status: BookingStatus,
        _replace_items: bool,
    ) -> Result<Booking, AppError> {
        let mut map = self.bookings.lock().unwrap();
        if let Some(entry) = map.get_mut(&(tenant_id, booking.id)) {
            if entry.deleted_at.is_none() {
                if entry.status != expected_status {
                    return Err(AppError::Conflict(format!(
                        "Booking '{}' status changed concurrently",
                        booking.id
                    )));
                }
                *entry = booking.clone();
                return Ok(booking.clone());
            }
        }
        Err(AppError::NotFound(format!(
            "Booking '{}' not found",
            booking.id
        )))
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut map = self.bookings.lock().unwrap();
        if let Some(entry) = map.get_mut(&(tenant_id, id)) {
            if entry.deleted_at.is_none() {
                entry.deleted_at = Some(Utc::now());
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn search_by_criteria(
        &self,
        tenant_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<BookingSearchPage, AppError> {
        let map = self.bookings.lock().unwrap();
        let items: Vec<Booking> = map
            .iter()
            .filter(|((tid, _), b)| *tid == tenant_id && b.deleted_at.is_none())
            .map(|(_, b)| b.clone())
            .collect();
        let total_items = items.len() as u64;
        Ok(BookingSearchPage { items, total_items })
    }
}

fn sample_create_cmd(start: DateTime<Utc>) -> CreateBookingCommand {
    CreateBookingCommand {
        client_id: Uuid::new_v4(),
        calendar_id: Some(Uuid::new_v4()),
        event_id: Some(Uuid::new_v4()),
        starts_at: start,
        ends_at: start + Duration::minutes(60),
        timezone: Some("America/Santiago".to_string()),
        status: None,
        currency: Some("CLP".to_string()),
        notes: Some("Primera reserva".to_string()),
        metadata: Some(serde_json::json!({ "channel": "web" })),
        items: vec![BookingItemInput {
            catalog_item_id: Uuid::new_v4(),
            variant_id: None,
            name_snapshot: "Servicio Estándar".to_string(),
            sku_snapshot: Some("SVC-STD".to_string()),
            quantity: 1,
            unit_price_snapshot: 23_800,
            tax_rate_bps: 1_900,
            tax_included: true,
            duration_minutes_snapshot: 60,
            buffer_minutes_snapshot: 0,
            metadata: None,
        }],
    }
}

#[tokio::test]
async fn test_idempotent_create_replays_same_payload_and_conflicts_on_different_payload() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let uc = CreateBookingUseCase::new(repo);
    let tenant_id = Uuid::new_v4();
    let cmd = sample_create_cmd(Utc::now());

    let first = uc
        .execute(tenant_id, None, cmd.clone(), Some("idem-001"))
        .await
        .unwrap();
    let created_id = match first {
        IdempotentCreateResult::Created(b) => b.id,
        IdempotentCreateResult::Replayed { .. } => panic!("Expected Created"),
    };

    // Replay with exact same payload
    let second = uc
        .execute(tenant_id, None, cmd.clone(), Some("idem-001"))
        .await
        .unwrap();
    match second {
        IdempotentCreateResult::Replayed { status, body } => {
            assert_eq!(status, 201);
            assert_eq!(body["data"]["id"].as_str().unwrap(), created_id.to_string());
        }
        IdempotentCreateResult::Created(_) => panic!("Expected Replayed"),
    }

    // Same key with different payload -> 409 Conflict
    let mut modified = cmd;
    modified.notes = Some("Changed payload".to_string());
    let conflict = uc
        .execute(tenant_id, None, modified, Some("idem-001"))
        .await;
    assert!(matches!(conflict, Err(AppError::Conflict(_))));
}

#[tokio::test]
async fn test_terminal_booking_blocks_updates_and_further_transitions() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let create_uc = CreateBookingUseCase::new(repo.clone());
    let transition_uc = TransitionBookingStatusUseCase::new(repo.clone());
    let update_uc = UpdateBookingUseCase::new(repo.clone());
    let get_uc = GetBookingUseCase::new(repo.clone());
    let delete_uc = DeleteBookingUseCase::new(repo);

    let tenant_id = Uuid::new_v4();
    let created = match create_uc
        .execute(tenant_id, None, sample_create_cmd(Utc::now()), None)
        .await
        .unwrap()
    {
        IdempotentCreateResult::Created(b) => b,
        IdempotentCreateResult::Replayed { .. } => panic!("Expected Created"),
    };

    // Transition SCHEDULED -> CANCELLED with metadata merge
    let cancelled = transition_uc
        .execute(
            tenant_id,
            created.id,
            None,
            TransitionBookingStatusCommand {
                status: BookingStatus::Cancelled,
                cancellation_reason: Some("Cliente reprogramó".to_string()),
                metadata: Some(serde_json::json!({ "cancelled_by": "portal" })),
            },
        )
        .await
        .unwrap();

    assert_eq!(cancelled.status, BookingStatus::Cancelled);
    assert!(cancelled.cancelled_at.is_some());
    assert_eq!(
        cancelled.cancellation_reason.as_deref(),
        Some("Cliente reprogramó")
    );
    assert_eq!(cancelled.metadata["channel"], "web");
    assert_eq!(cancelled.metadata["cancelled_by"], "portal");

    // Editing a cancelled booking -> 409 Conflict
    let edit_err = update_uc
        .execute(
            tenant_id,
            created.id,
            None,
            UpdateBookingCommand {
                notes: Some("No debería permitir".to_string()),
                ..Default::default()
            },
        )
        .await;
    assert!(matches!(edit_err, Err(AppError::Conflict(_))));

    // Reactivating a cancelled booking -> 409 Conflict
    let reactivate_err = transition_uc
        .execute(
            tenant_id,
            created.id,
            None,
            TransitionBookingStatusCommand {
                status: BookingStatus::Scheduled,
                cancellation_reason: None,
                metadata: None,
            },
        )
        .await;
    assert!(matches!(reactivate_err, Err(AppError::Conflict(_))));

    // Soft delete works and hides from get
    delete_uc.execute(tenant_id, created.id).await.unwrap();
    assert!(matches!(
        get_uc.execute(tenant_id, created.id).await,
        Err(AppError::NotFound(_))
    ));
}

#[tokio::test]
async fn test_oversized_idempotency_key_returns_unprocessable_entity() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let uc = CreateBookingUseCase::new(repo);
    let tenant_id = Uuid::new_v4();
    let long_key = "k".repeat(256);

    let err = uc
        .execute(
            tenant_id,
            None,
            sample_create_cmd(Utc::now()),
            Some(&long_key),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));
}

#[tokio::test]
async fn test_optimistic_status_guard_rejects_stale_expected_status() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let create_uc = CreateBookingUseCase::new(repo.clone());
    let tenant_id = Uuid::new_v4();

    let created = match create_uc
        .execute(tenant_id, None, sample_create_cmd(Utc::now()), None)
        .await
        .unwrap()
    {
        IdempotentCreateResult::Created(b) => *b,
        IdempotentCreateResult::Replayed { .. } => panic!("Expected Created"),
    };

    // Attempt to update expecting Pending when actual status is Scheduled -> 409 Conflict
    let err = repo
        .update(tenant_id, &created, BookingStatus::Pending, false)
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)));
}

fn assert_max_length_validation_error(err: AppError, expected_field: &str) {
    match err {
        AppError::UnprocessableEntity { errors, .. } => {
            assert!(
                errors
                    .iter()
                    .any(|e| e.field == expected_field && e.code.as_deref() == Some("max_length")),
                "Expected max_length validation error for '{expected_field}', got: {errors:?}"
            );
        }
        other => {
            panic!("Expected AppError::UnprocessableEntity for '{expected_field}', got: {other:?}")
        }
    }
}

#[tokio::test]
async fn test_create_booking_enforces_max_lengths_and_accepts_exact_boundaries() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let uc = CreateBookingUseCase::new(repo);
    let tenant_id = Uuid::new_v4();

    // 1. notes > 4_000 (including 120 KB payload)
    for over_len in [MAX_BOOKING_NOTES_LEN + 1, 120_000] {
        let mut cmd = sample_create_cmd(Utc::now());
        cmd.notes = Some("n".repeat(over_len));
        let err = uc.execute(tenant_id, None, cmd, None).await.unwrap_err();
        assert_max_length_validation_error(err, "notes");
    }

    // 2. timezone > 64
    let mut cmd = sample_create_cmd(Utc::now());
    cmd.timezone = Some("t".repeat(MAX_BOOKING_TIMEZONE_LEN + 1));
    let err = uc.execute(tenant_id, None, cmd, None).await.unwrap_err();
    assert_max_length_validation_error(err, "timezone");

    // 3. items[0].name_snapshot > 255
    let mut cmd = sample_create_cmd(Utc::now());
    cmd.items[0].name_snapshot = "a".repeat(MAX_ITEM_NAME_SNAPSHOT_LEN + 1);
    let err = uc.execute(tenant_id, None, cmd, None).await.unwrap_err();
    assert_max_length_validation_error(err, "items[0].name_snapshot");

    // 4. items[0].sku_snapshot > 100
    let mut cmd = sample_create_cmd(Utc::now());
    cmd.items[0].sku_snapshot = Some("S".repeat(MAX_ITEM_SKU_SNAPSHOT_LEN + 1));
    let err = uc.execute(tenant_id, None, cmd, None).await.unwrap_err();
    assert_max_length_validation_error(err, "items[0].sku_snapshot");

    // 5. Exact boundary values (including multi-byte Unicode characters) are accepted
    let mut boundary_cmd = sample_create_cmd(Utc::now());
    boundary_cmd.notes = Some("á".repeat(MAX_BOOKING_NOTES_LEN));
    boundary_cmd.timezone = Some("Z".repeat(MAX_BOOKING_TIMEZONE_LEN));
    boundary_cmd.items[0].name_snapshot = "é".repeat(MAX_ITEM_NAME_SNAPSHOT_LEN);
    boundary_cmd.items[0].sku_snapshot = Some("K".repeat(MAX_ITEM_SKU_SNAPSHOT_LEN));

    let created = uc
        .execute(tenant_id, None, boundary_cmd, None)
        .await
        .expect("Exact boundary lengths should succeed on create");
    assert!(matches!(created, IdempotentCreateResult::Created(_)));
}

#[tokio::test]
async fn test_update_booking_enforces_max_lengths_and_accepts_exact_boundaries() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let create_uc = CreateBookingUseCase::new(repo.clone());
    let update_uc = UpdateBookingUseCase::new(repo);
    let tenant_id = Uuid::new_v4();

    let created = match create_uc
        .execute(tenant_id, None, sample_create_cmd(Utc::now()), None)
        .await
        .unwrap()
    {
        IdempotentCreateResult::Created(b) => b,
        IdempotentCreateResult::Replayed { .. } => panic!("Expected Created"),
    };

    // 1. notes > 4_000 (including 120 KB payload)
    for over_len in [MAX_BOOKING_NOTES_LEN + 1, 120_000] {
        let err = update_uc
            .execute(
                tenant_id,
                created.id,
                None,
                UpdateBookingCommand {
                    notes: Some("x".repeat(over_len)),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert_max_length_validation_error(err, "notes");
    }

    // 2. timezone > 64
    let err = update_uc
        .execute(
            tenant_id,
            created.id,
            None,
            UpdateBookingCommand {
                timezone: Some("T".repeat(MAX_BOOKING_TIMEZONE_LEN + 1)),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_max_length_validation_error(err, "timezone");

    // 3. items[0].name_snapshot > 255
    let mut bad_name_item = sample_create_cmd(Utc::now()).items.remove(0);
    bad_name_item.name_snapshot = "N".repeat(MAX_ITEM_NAME_SNAPSHOT_LEN + 1);
    let err = update_uc
        .execute(
            tenant_id,
            created.id,
            None,
            UpdateBookingCommand {
                items: Some(vec![bad_name_item]),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_max_length_validation_error(err, "items[0].name_snapshot");

    // 4. items[0].sku_snapshot > 100
    let mut bad_sku_item = sample_create_cmd(Utc::now()).items.remove(0);
    bad_sku_item.sku_snapshot = Some("S".repeat(MAX_ITEM_SKU_SNAPSHOT_LEN + 1));
    let err = update_uc
        .execute(
            tenant_id,
            created.id,
            None,
            UpdateBookingCommand {
                items: Some(vec![bad_sku_item]),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert_max_length_validation_error(err, "items[0].sku_snapshot");

    // 5. Exact boundary values are accepted
    let mut boundary_item = sample_create_cmd(Utc::now()).items.remove(0);
    boundary_item.name_snapshot = "ó".repeat(MAX_ITEM_NAME_SNAPSHOT_LEN);
    boundary_item.sku_snapshot = Some("S".repeat(MAX_ITEM_SKU_SNAPSHOT_LEN));
    let updated = update_uc
        .execute(
            tenant_id,
            created.id,
            None,
            UpdateBookingCommand {
                timezone: Some("T".repeat(MAX_BOOKING_TIMEZONE_LEN)),
                notes: Some("ñ".repeat(MAX_BOOKING_NOTES_LEN)),
                items: Some(vec![boundary_item]),
                ..Default::default()
            },
        )
        .await
        .expect("Exact boundary lengths should succeed on update");
    assert_eq!(updated.timezone.chars().count(), MAX_BOOKING_TIMEZONE_LEN);
    assert_eq!(
        updated.notes.as_deref().unwrap().chars().count(),
        MAX_BOOKING_NOTES_LEN
    );
    assert_eq!(
        updated.items[0].name_snapshot.chars().count(),
        MAX_ITEM_NAME_SNAPSHOT_LEN
    );
    assert_eq!(
        updated.items[0]
            .sku_snapshot
            .as_deref()
            .unwrap()
            .chars()
            .count(),
        MAX_ITEM_SKU_SNAPSHOT_LEN
    );
}

#[tokio::test]
async fn test_transition_booking_enforces_cancellation_reason_max_length_and_accepts_boundary() {
    let repo = Arc::new(InMemoryBookingRepo::default());
    let create_uc = CreateBookingUseCase::new(repo.clone());
    let transition_uc = TransitionBookingStatusUseCase::new(repo);
    let tenant_id = Uuid::new_v4();

    let created = match create_uc
        .execute(tenant_id, None, sample_create_cmd(Utc::now()), None)
        .await
        .unwrap()
    {
        IdempotentCreateResult::Created(b) => b,
        IdempotentCreateResult::Replayed { .. } => panic!("Expected Created"),
    };

    // 1. cancellation_reason > 1_000 -> 422 UnprocessableEntity
    let err = transition_uc
        .execute(
            tenant_id,
            created.id,
            None,
            TransitionBookingStatusCommand {
                status: BookingStatus::Cancelled,
                cancellation_reason: Some("r".repeat(MAX_BOOKING_CANCELLATION_REASON_LEN + 1)),
                metadata: None,
            },
        )
        .await
        .unwrap_err();
    assert_max_length_validation_error(err, "cancellation_reason");

    // 2. Exact boundary (1_000 Unicode chars) -> accepted
    let cancelled = transition_uc
        .execute(
            tenant_id,
            created.id,
            None,
            TransitionBookingStatusCommand {
                status: BookingStatus::Cancelled,
                cancellation_reason: Some("ú".repeat(MAX_BOOKING_CANCELLATION_REASON_LEN)),
                metadata: None,
            },
        )
        .await
        .expect("Exact boundary cancellation_reason should succeed");
    assert_eq!(cancelled.status, BookingStatus::Cancelled);
    assert_eq!(
        cancelled
            .cancellation_reason
            .as_deref()
            .unwrap()
            .chars()
            .count(),
        MAX_BOOKING_CANCELLATION_REASON_LEN
    );
}
