use async_trait::async_trait;
use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use chrono::{DateTime, Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey};
use offers_api::create_router;
use offers_api::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferSchedule, OfferTarget,
    OfferTargetInput, OfferType, OfferWebhook, PublicActiveOffer, RedemptionReferenceType,
    RedemptionStatus, ScheduleWindow, TargetScopeType,
};
use offers_api::domain::repositories::{
    CreateOfferData, CreateOfferWebhookData, OfferRedemptionCounts, OfferRepository,
    OfferWebhookRepository, RedemptionExecutionInput, RedemptionExecutionResult,
    ScheduledFlushDecision, UpdateOfferData, UpdateOfferWebhookData,
};
use offers_api::domain::services::EvaluationLineInput;
use offers_api::infrastructure::{
    create_pool, DatabaseConfig, SqlxOfferRepository, SqlxOfferWebhookRepository,
};
use offers_api::presentation::AppState;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

struct MockApiKeyValidator {
    tenant_id: Uuid,
    scopes: Vec<String>,
    features: HashSet<String>,
}

#[async_trait]
impl ApiKeyValidator for MockApiKeyValidator {
    async fn validate_key_hash(
        &self,
        _key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(Some(AuthenticatedKey {
            tenant_id: self.tenant_id,
            scopes: self.scopes.clone(),
            enabled_features: Some(self.features.clone()),
        }))
    }
}

struct StubOfferRepo {
    public_offers: Vec<PublicActiveOffer>,
}

#[async_trait]
impl OfferRepository for StubOfferRepo {
    async fn create(&self, _tenant_id: Uuid, _data: CreateOfferData) -> Result<Offer, AppError> {
        Err(AppError::InternalServerError("stub".into()))
    }
    async fn find_by_id(&self, _tenant_id: Uuid, _id: Uuid) -> Result<Option<Offer>, AppError> {
        Ok(None)
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _data: UpdateOfferData,
    ) -> Result<Offer, AppError> {
        Err(AppError::InternalServerError("stub".into()))
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
    async fn search(
        &self,
        _tenant_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<(Vec<Offer>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn list_public_active(
        &self,
        _tenant_id: Uuid,
        _now: DateTime<Utc>,
    ) -> Result<Vec<PublicActiveOffer>, AppError> {
        Ok(self.public_offers.clone())
    }
    async fn load_evaluation_candidates(
        &self,
        _tenant_id: Uuid,
        _currency: &str,
        _coupon_code: Option<&str>,
        _client_id: Option<Uuid>,
    ) -> Result<
        (
            Vec<Offer>,
            Option<Offer>,
            HashMap<Uuid, OfferRedemptionCounts>,
        ),
        AppError,
    > {
        Ok((Vec::new(), None, HashMap::new()))
    }
    async fn execute_redemption(
        &self,
        _tenant_id: Uuid,
        _input: RedemptionExecutionInput,
    ) -> Result<RedemptionExecutionResult, AppError> {
        Ok(RedemptionExecutionResult {
            replayed: false,
            redemptions: Vec::new(),
        })
    }
    async fn reverse_redemption(
        &self,
        _tenant_id: Uuid,
        _redemption_id: Uuid,
    ) -> Result<OfferRedemption, AppError> {
        Err(AppError::NotFound("not found".into()))
    }
    async fn list_redemptions_by_offer(
        &self,
        _tenant_id: Uuid,
        _offer_id: Uuid,
        _page: u32,
        _limit: u32,
    ) -> Result<(Vec<OfferRedemption>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
}

struct StubOfferWebhookRepo;

#[async_trait]
impl OfferWebhookRepository for StubOfferWebhookRepo {
    async fn create(&self, _data: CreateOfferWebhookData) -> Result<OfferWebhook, AppError> {
        Err(AppError::InternalServerError("stub".into()))
    }
    async fn list(&self, _tenant_id: Uuid) -> Result<Vec<OfferWebhook>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<OfferWebhook>, AppError> {
        Ok(None)
    }
    async fn find_active_for_event(
        &self,
        _tenant_id: Uuid,
        _event_name: &str,
    ) -> Result<Vec<OfferWebhook>, AppError> {
        Ok(Vec::new())
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _data: UpdateOfferWebhookData,
    ) -> Result<OfferWebhook, AppError> {
        Err(AppError::InternalServerError("stub".into()))
    }
    async fn record_delivery(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _status_code: i16,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn mark_pending(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError> {
        Ok(None)
    }
    async fn claim_or_defer_scheduled_flush(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<ScheduledFlushDecision, AppError> {
        Ok(ScheduledFlushDecision::AlreadyFlushed)
    }
    async fn clear_scheduled_for(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _expected_scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn claim_pending_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(OfferWebhook, i32)>, AppError> {
        Ok(None)
    }
    async fn claim_all_pending(
        &self,
        _tenant_id: Uuid,
    ) -> Result<Vec<(OfferWebhook, i32)>, AppError> {
        Ok(Vec::new())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
        Ok(())
    }
}

#[tokio::test]
async fn test_http_module_disabled_and_active_offers_etag_304() {
    let tid = Uuid::new_v4();
    let now = Utc::now();
    let sample_public = PublicActiveOffer {
        id: Uuid::new_v4(),
        name: "Happy Hour Martes-Jueves".to_string(),
        description: Some("15% de descuento en horario valle".to_string()),
        discount_type: DiscountType::PercentageBps,
        discount_value: 1500,
        max_discount_amount: Some(10_000),
        currency: "CLP".to_string(),
        starts_at: now - Duration::days(1),
        ends_at: Some(now + Duration::days(30)),
        min_subtotal_amount: 0,
        conditions_version: 1,
        conditions: OfferConditionsV1 {
            schedule: Some(OfferSchedule {
                timezone: "America/Santiago".to_string(),
                windows: vec![ScheduleWindow {
                    days: vec![2, 3, 4],
                    start: "10:00".to_string(),
                    end: "14:00".to_string(),
                }],
            }),
        },
        priority: 10,
        is_stackable: false,
        targets: vec![OfferTarget {
            id: Uuid::new_v4(),
            scope_type: TargetScopeType::All,
            target_id: None,
        }],
        updated_at: now,
    };

    // 1. When tenant does NOT have `offers` feature -> 403 MODULE_DISABLED
    let disabled_validator = Arc::new(MockApiKeyValidator {
        tenant_id: tid,
        scopes: vec!["offers:read".to_string()],
        features: HashSet::from(["catalog".to_string()]),
    });
    let app_disabled = create_router(AppState::new(
        Arc::new(StubOfferRepo {
            public_offers: vec![sample_public.clone()],
        }),
        Arc::new(StubOfferWebhookRepo),
        disabled_validator,
    ));

    let res = app_disabled
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/offers/active")
                .header("X-Api-Key", "ik_test_key")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body["code"], "MODULE_DISABLED");

    // 2. When tenant HAS `offers` feature -> 200 OK with ETag + Cache-Control, then 304 on If-None-Match
    let enabled_validator = Arc::new(MockApiKeyValidator {
        tenant_id: tid,
        scopes: vec!["offers:read".to_string()],
        features: HashSet::from(["offers".to_string()]),
    });
    let app = create_router(AppState::new(
        Arc::new(StubOfferRepo {
            public_offers: vec![sample_public],
        }),
        Arc::new(StubOfferWebhookRepo),
        enabled_validator,
    ));

    let first = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/offers/active")
                .header("X-Api-Key", "ik_test_key")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let etag = first
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("ETag header must be present")
        .to_string();
    assert!(first.headers().get(header::CACHE_CONTROL).is_some());

    let second = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/offers/active")
                .header("X-Api-Key", "ik_test_key")
                .header(header::IF_NONE_MATCH, etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(second.status(), StatusCode::NOT_MODIFIED);

    // 3. POST /v1/offers/redeem without Idempotency-Key -> 422 Unprocessable Entity
    let redeem_no_key = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/offers/redeem")
                .header("X-Api-Key", "ik_test_key")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "lines": [{
                            "item_id": Uuid::new_v4(),
                            "unit_price": 10000,
                            "quantity": 1,
                            "currency": "CLP"
                        }],
                        "reference_type": "INVOICE"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(redeem_no_key.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 4. Internal QStash flush callback is outside require_feature_layer and returns 401 without valid signature
    let qstash_unauth = app_disabled
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/internal/qstash/flush-webhooks")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "tenant_id": tid,
                        "webhook_id": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(qstash_unauth.status(), StatusCode::UNAUTHORIZED);
}

/// Live PostgreSQL RLS, concurrency (`SELECT ... FOR UPDATE`), idempotency & reversal integration test.
/// Runs automatically when `OFFERS_TEST_DATABASE_URL` is configured (skips cleanly otherwise).
#[tokio::test]
async fn test_postgres_rls_concurrency_idempotency_and_reversal() {
    let Ok(db_url) = std::env::var("OFFERS_TEST_DATABASE_URL") else {
        return;
    };

    let pool = create_pool(&DatabaseConfig {
        url: db_url,
        max_connections: 10,
        min_connections: 2,
        acquire_timeout_secs: 10,
    })
    .await
    .expect("connect to offers test db");

    let repo = Arc::new(SqlxOfferRepository::new(pool.clone()));
    let webhook_repo = Arc::new(SqlxOfferWebhookRepository::new(pool));
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let item_id = Uuid::new_v4();
    let client_id = Uuid::new_v4();
    let now = Utc::now();

    // 1. Create a coupon in Tenant A with max_redemptions = 1 and max_redemptions_per_client = 1
    let code = format!("RACE{}", &Uuid::new_v4().simple().to_string()[..8]).to_uppercase();
    let created = repo
        .create(
            tenant_a,
            CreateOfferData {
                offer_type: OfferType::Coupon,
                code: Some(code.clone()),
                name: "Single-Use Race Coupon".to_string(),
                description: None,
                discount_type: DiscountType::FixedAmount,
                discount_value: 5_000,
                max_discount_amount: None,
                currency: "CLP".to_string(),
                starts_at: now - Duration::minutes(10),
                ends_at: Some(now + Duration::hours(2)),
                min_subtotal_amount: 0,
                max_redemptions: Some(1),
                max_redemptions_per_client: Some(1),
                conditions_version: 1,
                conditions: OfferConditionsV1::default(),
                priority: 10,
                is_stackable: false,
                is_public: false,
                is_active: true,
                metadata: serde_json::json!({}),
                targets: vec![OfferTargetInput {
                    scope_type: TargetScopeType::All,
                    target_id: None,
                }],
            },
        )
        .await
        .expect("create coupon in tenant A");

    // 2. RLS check: Tenant B cannot read Tenant A's coupon
    assert!(repo
        .find_by_id(tenant_b, created.id)
        .await
        .expect("rls query")
        .is_none());

    // 3. Concurrency check: 5 simultaneous /redeem calls with distinct Idempotency-Keys -> exactly 1 succeeds
    let mut join_set = tokio::task::JoinSet::new();
    for i in 0..5 {
        let repo_clone = Arc::clone(&repo);
        let code_clone = code.clone();
        join_set.spawn(async move {
            let idem = format!("race-key-{i}-{}", Uuid::new_v4());
            let res = repo_clone
                .execute_redemption(
                    tenant_a,
                    RedemptionExecutionInput {
                        idempotency_key: idem.clone(),
                        request_hash: format!("hash-{i}"),
                        lines: vec![EvaluationLineInput {
                            item_id,
                            variant_id: None,
                            category_id: None,
                            unit_price: 20_000,
                            quantity: 1,
                            currency: "CLP".to_string(),
                        }],
                        coupon_code: Some(code_clone),
                        client_id: Some(client_id),
                        reference_type: RedemptionReferenceType::Invoice,
                        reference_id: None,
                        server_now: Utc::now(),
                        schedule_at: None,
                        expected_discount_total: None,
                        expected_final_total: None,
                        metadata: serde_json::json!({}),
                    },
                )
                .await;
            (idem, format!("hash-{i}"), res)
        });
    }

    let mut winners = Vec::new();
    let mut conflicts = 0usize;
    while let Some(joined) = join_set.join_next().await {
        let (idem, hash, res) = joined.expect("task should not panic");
        match res {
            Ok(exec) => winners.push((idem, hash, exec)),
            Err(AppError::Conflict(_)) => conflicts += 1,
            Err(other) => panic!("unexpected error in concurrency race: {other:?}"),
        }
    }
    assert_eq!(winners.len(), 1, "exactly 1 concurrent redeem must win");
    assert_eq!(
        conflicts, 4,
        "remaining 4 concurrent redeems must fail with 409 Conflict"
    );

    let (winning_idem, winning_hash, winning_exec) = winners.remove(0);
    assert!(!winning_exec.replayed);
    assert_eq!(winning_exec.redemptions.len(), 1);
    let redemption_id = winning_exec.redemptions[0].id;

    // 4. Idempotency replay with same key + same hash -> returns same redemption with replayed = true
    let replay = repo
        .execute_redemption(
            tenant_a,
            RedemptionExecutionInput {
                idempotency_key: winning_idem.clone(),
                request_hash: winning_hash,
                lines: vec![EvaluationLineInput {
                    item_id,
                    variant_id: None,
                    category_id: None,
                    unit_price: 20_000,
                    quantity: 1,
                    currency: "CLP".to_string(),
                }],
                coupon_code: Some(code.clone()),
                client_id: Some(client_id),
                reference_type: RedemptionReferenceType::Invoice,
                reference_id: None,
                server_now: Utc::now(),
                schedule_at: None,
                expected_discount_total: None,
                expected_final_total: None,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("idempotent replay must succeed");
    assert!(replay.replayed);
    assert_eq!(replay.redemptions[0].id, redemption_id);

    // 5. Idempotency conflict with same key + DIFFERENT hash -> 409 Conflict
    let mismatch = repo
        .execute_redemption(
            tenant_a,
            RedemptionExecutionInput {
                idempotency_key: winning_idem,
                request_hash: "different-payload-hash".to_string(),
                lines: vec![EvaluationLineInput {
                    item_id,
                    variant_id: None,
                    category_id: None,
                    unit_price: 25_000,
                    quantity: 1,
                    currency: "CLP".to_string(),
                }],
                coupon_code: Some(code.clone()),
                client_id: Some(client_id),
                reference_type: RedemptionReferenceType::Invoice,
                reference_id: None,
                server_now: Utc::now(),
                schedule_at: None,
                expected_discount_total: None,
                expected_final_total: None,
                metadata: serde_json::json!({}),
            },
        )
        .await;
    assert!(matches!(mismatch, Err(AppError::Conflict(_))));

    // 6. Reverse redemption frees quota -> next redemption succeeds
    let reversed = repo
        .reverse_redemption(tenant_a, redemption_id)
        .await
        .expect("reversal must succeed");
    assert_eq!(reversed.status, RedemptionStatus::Reversed);

    let after_reversal = repo
        .execute_redemption(
            tenant_a,
            RedemptionExecutionInput {
                idempotency_key: format!("after-rev-{}", Uuid::new_v4()),
                request_hash: "after-rev-hash".to_string(),
                lines: vec![EvaluationLineInput {
                    item_id,
                    variant_id: None,
                    category_id: None,
                    unit_price: 20_000,
                    quantity: 1,
                    currency: "CLP".to_string(),
                }],
                coupon_code: Some(code),
                client_id: Some(client_id),
                reference_type: RedemptionReferenceType::Invoice,
                reference_id: None,
                server_now: Utc::now(),
                schedule_at: None,
                expected_discount_total: None,
                expected_final_total: None,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("redemption after reversal must succeed");
    assert!(!after_reversal.replayed);
    assert_eq!(
        after_reversal.redemptions[0].discount_amount_snapshot,
        5_000
    );

    // 7. Anti-price-drift guard: expected_final_total mismatch aborts with 409 OFFER_PRICE_CHANGED without consuming quota
    let drift_coupon_code =
        format!("DRIFT{}", &Uuid::new_v4().simple().to_string()[..8]).to_uppercase();
    let drift_offer = repo
        .create(
            tenant_a,
            CreateOfferData {
                offer_type: OfferType::Coupon,
                code: Some(drift_coupon_code.clone()),
                name: "Drift Guard Coupon".to_string(),
                description: None,
                discount_type: DiscountType::FixedAmount,
                discount_value: 3_000,
                max_discount_amount: None,
                currency: "CLP".to_string(),
                starts_at: now - Duration::minutes(10),
                ends_at: Some(now + Duration::hours(2)),
                min_subtotal_amount: 0,
                max_redemptions: Some(1),
                max_redemptions_per_client: None,
                conditions_version: 1,
                conditions: OfferConditionsV1::default(),
                priority: 10,
                is_stackable: false,
                is_public: false,
                is_active: true,
                metadata: serde_json::json!({}),
                targets: vec![OfferTargetInput {
                    scope_type: TargetScopeType::All,
                    target_id: None,
                }],
            },
        )
        .await
        .expect("create drift coupon");

    let mismatch_err = repo
        .execute_redemption(
            tenant_a,
            RedemptionExecutionInput {
                idempotency_key: format!("drift-mismatch-{}", Uuid::new_v4()),
                request_hash: "drift-mismatch-hash".to_string(),
                lines: vec![EvaluationLineInput {
                    item_id,
                    variant_id: None,
                    category_id: None,
                    unit_price: 20_000,
                    quantity: 1,
                    currency: "CLP".to_string(),
                }],
                coupon_code: Some(drift_coupon_code.clone()),
                client_id: None,
                reference_type: RedemptionReferenceType::Order,
                reference_id: None,
                server_now: Utc::now(),
                schedule_at: None,
                expected_discount_total: Some(5_000),
                expected_final_total: Some(15_000),
                metadata: serde_json::json!({}),
            },
        )
        .await;
    assert!(matches!(
        mismatch_err,
        Err(AppError::ConflictWithCode { ref code, .. }) if code == "OFFER_PRICE_CHANGED"
    ));

    // Quota was NOT consumed by the rejected attempt, so matching expected_final_total succeeds
    let matching_ok = repo
        .execute_redemption(
            tenant_a,
            RedemptionExecutionInput {
                idempotency_key: format!("drift-match-{}", Uuid::new_v4()),
                request_hash: "drift-match-hash".to_string(),
                lines: vec![EvaluationLineInput {
                    item_id,
                    variant_id: None,
                    category_id: None,
                    unit_price: 20_000,
                    quantity: 1,
                    currency: "CLP".to_string(),
                }],
                coupon_code: Some(drift_coupon_code),
                client_id: None,
                reference_type: RedemptionReferenceType::Order,
                reference_id: None,
                server_now: Utc::now(),
                schedule_at: None,
                expected_discount_total: Some(3_000),
                expected_final_total: Some(17_000),
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("matching expected totals must succeed");
    assert_eq!(matching_ok.redemptions[0].offer_id, drift_offer.id);

    // 8. offer_webhooks RLS isolation + atomic flush
    let created_hook = webhook_repo
        .create(CreateOfferWebhookData {
            tenant_id: tenant_a,
            name: "Astro Storefront".to_string(),
            target_url: "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test"
                .to_string(),
            events: vec!["offer.created".to_string(), "offer.updated".to_string()],
            is_active: true,
            trigger_mode: ikeda_core::webhooks::WebhookTriggerMode::Debounced,
            cooldown_seconds: 120,
        })
        .await
        .expect("create offer webhook in tenant A");
    assert!(webhook_repo
        .find_by_id(tenant_b, created_hook.id)
        .await
        .expect("rls hook query")
        .is_none());
    let (first_in_batch, _) = webhook_repo
        .mark_pending(tenant_a, created_hook.id)
        .await
        .expect("mark pending")
        .expect("active hook");
    assert!(first_in_batch);
    let claimed = webhook_repo
        .claim_all_pending(tenant_a)
        .await
        .expect("claim pending");
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].1, 1);
    let second_claim = webhook_repo
        .claim_all_pending(tenant_a)
        .await
        .expect("second claim must be empty");
    assert!(second_claim.is_empty());
}
