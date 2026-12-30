use async_trait::async_trait;
use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{
    ApiKeyValidator, AuthenticatedKey, JwksConfig, JwksJwtValidator, JwtValidator,
};
use inventory_api::create_router;
use inventory_api::domain::models::{
    ExpireReservationsResult, MovementType, ReservationStatus, StockBatchItemQuery,
    StockBatchItemResult, StockLevel, StockMovement, StockReservation, StockSummary,
    TransferMovementsResult, Warehouse,
};
use inventory_api::domain::repositories::{
    CreateReservationData, CreateWarehouseData, ListMovementsFilter, ListReservationsFilter,
    ListStockFilter, MovementRepository, RecordMovementData, RecordTransferData,
    ReservationRepository, SearchStockFilters, StockRepository, UpdateStockSettingsData,
    UpdateWarehouseData, WarehouseRepository,
};
use inventory_api::infrastructure::{
    begin_tenant_tx, create_pool, DatabaseConfig, SqlxMovementRepository,
    SqlxReservationRepository, SqlxStockRepository, SqlxWarehouseRepository,
};
use inventory_api::presentation::AppState;
use jsonwebtoken::{
    encode,
    jwk::{AlgorithmParameters, CommonParameters, Jwk, JwkSet, RSAKeyParameters},
    Algorithm, EncodingKey, Header,
};
use rsa::pkcs8::EncodePrivateKey;
use rsa::traits::PublicKeyParts;
use rsa::RsaPrivateKey;
use std::collections::HashSet;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

// ============================================================================
// Test Helpers (Mock Validators, RSA Keypair, Stub Repositories)
// ============================================================================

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

struct TestRsaKeyPair {
    kid: String,
    encoding_key: EncodingKey,
    jwk_set: JwkSet,
}

impl TestRsaKeyPair {
    fn generate(kid: &str) -> Self {
        let mut rng = rand::thread_rng();
        let private_key = RsaPrivateKey::new(&mut rng, 2048).expect("rsa keygen");
        let pem = private_key
            .to_pkcs8_pem(rsa::pkcs8::LineEnding::LF)
            .expect("pkcs8 pem");
        let encoding_key = EncodingKey::from_rsa_pem(pem.as_bytes()).expect("encoding key");

        let n = URL_SAFE_NO_PAD.encode(private_key.n().to_bytes_be());
        let e = URL_SAFE_NO_PAD.encode(private_key.e().to_bytes_be());

        let jwk = Jwk {
            common: CommonParameters {
                key_id: Some(kid.to_string()),
                ..Default::default()
            },
            algorithm: AlgorithmParameters::RSA(RSAKeyParameters {
                n,
                e,
                ..Default::default()
            }),
        };

        Self {
            kid: kid.to_string(),
            encoding_key,
            jwk_set: JwkSet { keys: vec![jwk] },
        }
    }

    fn sign(&self, claims: &serde_json::Value) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.kid.clone());
        encode(&header, claims, &self.encoding_key).expect("sign jwt")
    }
}

struct StubWarehouseRepo;
#[async_trait]
impl WarehouseRepository for StubWarehouseRepo {
    async fn list(&self, _t: Uuid) -> Result<Vec<Warehouse>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<Warehouse>, AppError> {
        Ok(None)
    }
    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        let now = Utc::now();
        Ok(Warehouse {
            id: Uuid::new_v4(),
            tenant_id,
            name: data.name,
            code: data.code,
            is_default: data.is_default,
            is_active: data.is_active,
            metadata: data.metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        })
    }
    async fn update(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
        data: UpdateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        let now = Utc::now();
        Ok(Warehouse {
            id: warehouse_id,
            tenant_id,
            name: data.name.unwrap_or_else(|| "Updated".into()),
            code: data.code.unwrap_or_else(|| "MAIN".into()),
            is_default: data.is_default.unwrap_or(false),
            is_active: data.is_active.unwrap_or(true),
            metadata: data.metadata.unwrap_or_else(|| serde_json::json!({})),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        })
    }
    async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(true)
    }
}

struct StubStockRepo;
#[async_trait]
impl StockRepository for StubStockRepo {
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListStockFilter,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn search(
        &self,
        _t: Uuid,
        _c: &Criteria,
        _f: &SearchStockFilters,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn update_settings(
        &self,
        tenant_id: Uuid,
        stock_level_id: Uuid,
        data: UpdateStockSettingsData,
    ) -> Result<StockLevel, AppError> {
        Ok(StockLevel::from_parts(
            stock_level_id,
            tenant_id,
            Uuid::new_v4(),
            Uuid::new_v4(),
            None,
            10,
            0,
            data.reorder_point.unwrap_or(0),
            data.allow_backorder.unwrap_or(false),
            Utc::now(),
        ))
    }
    async fn batch_availability(
        &self,
        _t: Uuid,
        warehouse_id: Option<Uuid>,
        items: &[StockBatchItemQuery],
    ) -> Result<Vec<StockBatchItemResult>, AppError> {
        Ok(items
            .iter()
            .map(|q| StockBatchItemResult {
                catalog_item_id: q.catalog_item_id,
                variant_id: q.variant_id,
                warehouse_id,
                on_hand: 5,
                reserved: 1,
                available: 4,
                allow_backorder: false,
                in_stock: true,
            })
            .collect())
    }
    async fn summary(&self, _t: Uuid, _w: Option<Uuid>) -> Result<StockSummary, AppError> {
        Ok(StockSummary {
            tracked_items: 1,
            low_stock_count: 0,
            out_of_stock_count: 0,
            total_reserved_units: 1,
        })
    }
}

struct StubMovementRepo;
#[async_trait]
impl MovementRepository for StubMovementRepo {
    async fn record_movement(
        &self,
        tenant_id: Uuid,
        data: RecordMovementData,
    ) -> Result<(StockMovement, bool), AppError> {
        Ok((
            StockMovement {
                id: Uuid::new_v4(),
                tenant_id,
                warehouse_id: data.warehouse_id,
                catalog_item_id: data.catalog_item_id,
                variant_id: data.variant_id,
                movement_type: data.movement_type,
                quantity_delta: data.quantity_delta,
                balance_after: 10 + data.quantity_delta,
                reason: data.reason,
                reference_type: data.reference_type,
                reference_id: data.reference_id,
                actor_id: data.actor_id,
                idempotency_key: Some(data.idempotency_key),
                created_at: Utc::now(),
            },
            false,
        ))
    }
    async fn record_transfer(
        &self,
        tenant_id: Uuid,
        data: RecordTransferData,
    ) -> Result<(TransferMovementsResult, bool), AppError> {
        let now = Utc::now();
        Ok((
            TransferMovementsResult {
                out_movement: StockMovement {
                    id: Uuid::new_v4(),
                    tenant_id,
                    warehouse_id: data.from_warehouse_id,
                    catalog_item_id: data.catalog_item_id,
                    variant_id: data.variant_id,
                    movement_type: MovementType::TransferOut,
                    quantity_delta: -data.quantity,
                    balance_after: 5,
                    reason: data.reason.clone(),
                    reference_type: data.reference_type.clone(),
                    reference_id: data.reference_id,
                    actor_id: data.actor_id,
                    idempotency_key: Some(format!("{}:out", data.idempotency_key)),
                    created_at: now,
                },
                in_movement: StockMovement {
                    id: Uuid::new_v4(),
                    tenant_id,
                    warehouse_id: data.to_warehouse_id,
                    catalog_item_id: data.catalog_item_id,
                    variant_id: data.variant_id,
                    movement_type: MovementType::TransferIn,
                    quantity_delta: data.quantity,
                    balance_after: data.quantity,
                    reason: data.reason,
                    reference_type: data.reference_type,
                    reference_id: data.reference_id,
                    actor_id: data.actor_id,
                    idempotency_key: Some(format!("{}:in", data.idempotency_key)),
                    created_at: now,
                },
            },
            false,
        ))
    }
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListMovementsFilter,
    ) -> Result<(Vec<StockMovement>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn search(&self, _t: Uuid, _c: &Criteria) -> Result<(Vec<StockMovement>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
}

struct StubReservationRepo;
#[async_trait]
impl ReservationRepository for StubReservationRepo {
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListReservationsFilter,
    ) -> Result<(Vec<StockReservation>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateReservationData,
    ) -> Result<(StockReservation, bool), AppError> {
        let now = Utc::now();
        Ok((
            StockReservation {
                id: Uuid::new_v4(),
                tenant_id,
                warehouse_id: data.warehouse_id,
                catalog_item_id: data.catalog_item_id,
                variant_id: data.variant_id,
                quantity: data.quantity,
                status: ReservationStatus::Active,
                reference_type: data.reference_type,
                reference_id: data.reference_id,
                idempotency_key: Some(data.idempotency_key),
                expires_at: data.expires_at,
                created_at: now,
                updated_at: now,
            },
            false,
        ))
    }
    async fn commit(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        _a: Option<Uuid>,
    ) -> Result<StockReservation, AppError> {
        let now = Utc::now();
        Ok(StockReservation {
            id,
            tenant_id,
            warehouse_id: Uuid::new_v4(),
            catalog_item_id: Uuid::new_v4(),
            variant_id: None,
            quantity: 1,
            status: ReservationStatus::Committed,
            reference_type: None,
            reference_id: None,
            idempotency_key: None,
            expires_at: now + Duration::minutes(10),
            created_at: now,
            updated_at: now,
        })
    }
    async fn release(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        _a: Option<Uuid>,
        _r: Option<String>,
    ) -> Result<StockReservation, AppError> {
        let now = Utc::now();
        Ok(StockReservation {
            id,
            tenant_id,
            warehouse_id: Uuid::new_v4(),
            catalog_item_id: Uuid::new_v4(),
            variant_id: None,
            quantity: 1,
            status: ReservationStatus::Released,
            reference_type: None,
            reference_id: None,
            idempotency_key: None,
            expires_at: now + Duration::minutes(10),
            created_at: now,
            updated_at: now,
        })
    }
    async fn expire_overdue(&self, _t: Uuid) -> Result<ExpireReservationsResult, AppError> {
        Ok(ExpireReservationsResult {
            expired_count: 0,
            released_units: 0,
        })
    }
}

fn build_stub_state(
    tenant_id: Uuid,
    scopes: Vec<String>,
    features: HashSet<String>,
    jwt_validator: Option<Arc<dyn JwtValidator>>,
) -> AppState {
    let mut state = AppState::new(
        Arc::new(StubWarehouseRepo),
        Arc::new(StubStockRepo),
        Arc::new(StubMovementRepo),
        Arc::new(StubReservationRepo),
        Arc::new(MockApiKeyValidator {
            tenant_id,
            scopes,
            features,
        }),
    );
    if let Some(jwks) = jwt_validator {
        state = state.with_jwt_validator(jwks);
    }
    state
}

async fn body_json(resp: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    serde_json::from_slice(&bytes).expect("parse json body")
}

// ============================================================================
// 1. In-Memory Router Tests: Feature Flag, RBAC, B2C Rejection & Public Probes
// ============================================================================

#[tokio::test]
async fn test_feature_flag_rbac_and_b2c_rejection() {
    let tid = Uuid::new_v4();
    let uid = Uuid::new_v4();
    let kp = TestRsaKeyPair::generate("inv-test-kid");
    let issuer = "ikeda-identity";
    let jwks: Arc<dyn JwtValidator> = Arc::new(
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", issuer), kp.jwk_set.clone())
            .expect("jwks init"),
    );

    // 1. Health, Ready, and OpenAPI stay outside require_feature_layer
    let app_disabled = create_router(build_stub_state(
        tid,
        vec!["tenant:admin".into()],
        HashSet::new(), // inventory disabled
        Some(jwks.clone()),
    ));

    for path in ["/health", "/ready", "/openapi.json"] {
        let resp = app_disabled
            .clone()
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::OK,
            "probe {path} must return 200"
        );
    }

    // 2. features.inventory = false -> 403 MODULE_DISABLED via X-Api-Key
    let resp_api_key_disabled = app_disabled
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/stock")
                .header("X-Api-Key", "ik_test_disabled")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_api_key_disabled.status(), StatusCode::FORBIDDEN);
    let json_disabled = body_json(resp_api_key_disabled).await;
    assert_eq!(json_disabled["code"], "MODULE_DISABLED");

    // 3. features.inventory = false -> 403 MODULE_DISABLED via JWT
    let exp = (Utc::now().timestamp() + 600) as usize;
    let jwt_no_inv = kp.sign(&serde_json::json!({
        "iss": issuer,
        "sub": uid.to_string(),
        "tenant_id": tid.to_string(),
        "roles": ["tenant:admin"],
        "features": ["catalog", "crm"],
        "actor_type": "tenant_user",
        "exp": exp,
    }));
    let resp_jwt_disabled = app_disabled
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/stock/summary")
                .header(header::AUTHORIZATION, format!("Bearer {jwt_no_inv}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_jwt_disabled.status(), StatusCode::FORBIDDEN);
    let json_jwt_disabled = body_json(resp_jwt_disabled).await;
    assert_eq!(json_jwt_disabled["code"], "MODULE_DISABLED");

    // 4. B2C Customer JWT (actor_type = "customer") -> 403 Forbidden even when inventory enabled
    let app_enabled = create_router(build_stub_state(
        tid,
        vec!["inventory:write".into()],
        HashSet::from(["inventory".to_string()]),
        Some(jwks.clone()),
    ));
    let b2c_jwt = kp.sign(&serde_json::json!({
        "iss": issuer,
        "sub": uid.to_string(),
        "tenant_id": tid.to_string(),
        "roles": ["customer"],
        "features": ["inventory"],
        "actor_type": "customer",
        "exp": exp,
    }));
    let resp_b2c = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/stock")
                .header(header::AUTHORIZATION, format!("Bearer {b2c_jwt}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_b2c.status(), StatusCode::FORBIDDEN);

    // 5. Staff with `inventory:write` can register IN/OUT & reservations,
    //    but is BLOCKED (403) on ADJUSTMENT, transfer, stock settings, and warehouse CRUD
    let staff_jwt = kp.sign(&serde_json::json!({
        "iss": issuer,
        "sub": uid.to_string(),
        "tenant_id": tid.to_string(),
        "roles": ["tenant:member", "inventory:write"],
        "features": ["inventory"],
        "actor_type": "tenant_user",
        "exp": exp,
    }));

    // 5a. IN movement -> 201 Created
    let resp_in = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/movements")
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header("Idempotency-Key", "staff-in-1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "warehouse_id": Uuid::new_v4(),
                        "catalog_item_id": Uuid::new_v4(),
                        "movement_type": "IN",
                        "quantity": 5,
                        "reason": "Restock"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_in.status(), StatusCode::CREATED);

    // 5b. ADJUSTMENT movement -> 403 Forbidden for staff
    let resp_adj = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/movements")
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header("Idempotency-Key", "staff-adj-1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "warehouse_id": Uuid::new_v4(),
                        "catalog_item_id": Uuid::new_v4(),
                        "movement_type": "ADJUSTMENT",
                        "quantity": -2,
                        "reason": "Shrinkage"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_adj.status(), StatusCode::FORBIDDEN);

    // 5c. Transfer -> 403 Forbidden for staff
    let resp_transfer = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/movements/transfer")
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header("Idempotency-Key", "staff-tr-1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "from_warehouse_id": Uuid::new_v4(),
                        "to_warehouse_id": Uuid::new_v4(),
                        "catalog_item_id": Uuid::new_v4(),
                        "quantity": 2
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_transfer.status(), StatusCode::FORBIDDEN);

    // 5d. Warehouse creation -> 403 Forbidden for staff
    let resp_wh = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/warehouses")
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "name": "Bodega Norte",
                        "code": "NORTE"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_wh.status(), StatusCode::FORBIDDEN);

    // 5e. Stock settings -> 403 Forbidden for staff
    let resp_settings = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/v1/stock/{}/settings", Uuid::new_v4()))
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "reorder_point": 5 }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_settings.status(), StatusCode::FORBIDDEN);

    // 5f. Missing Idempotency-Key -> 400 Bad Request
    let resp_no_key = app_enabled
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/movements")
                .header(header::AUTHORIZATION, format!("Bearer {staff_jwt}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "warehouse_id": Uuid::new_v4(),
                        "catalog_item_id": Uuid::new_v4(),
                        "movement_type": "IN",
                        "quantity": 3
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_no_key.status(), StatusCode::BAD_REQUEST);

    // 6. tenant:admin allowed on ADJUSTMENT, transfer, settings, and warehouse creation
    let admin_jwt = kp.sign(&serde_json::json!({
        "iss": issuer,
        "sub": uid.to_string(),
        "tenant_id": tid.to_string(),
        "roles": ["tenant:admin"],
        "features": ["inventory"],
        "actor_type": "tenant_user",
        "exp": exp,
    }));
    let resp_admin_wh = app_enabled
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/v1/warehouses")
                .header(header::AUTHORIZATION, format!("Bearer {admin_jwt}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "name": "Bodega Principal",
                        "code": "MAIN",
                        "is_default": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_admin_wh.status(), StatusCode::CREATED);
}

// ============================================================================
// 2. Live PostgreSQL Integration Tests (`ikeda_app` NOBYPASSRLS)
//    Runs automatically when `INVENTORY_TEST_DATABASE_URL` is configured.
// ============================================================================

#[tokio::test]
async fn test_postgres_concurrency_idempotency_reservations_transfers_and_rls() {
    let Ok(db_url) = std::env::var("INVENTORY_TEST_DATABASE_URL") else {
        return;
    };

    let pool = create_pool(&DatabaseConfig {
        url: db_url,
        max_connections: 16,
        min_connections: 4,
        acquire_timeout_secs: 10,
    })
    .await
    .expect("connect to inventory test db");

    let wh_repo = Arc::new(SqlxWarehouseRepository::new(pool.clone()));
    let stock_repo = Arc::new(SqlxStockRepository::new(pool.clone()));
    let mov_repo = Arc::new(SqlxMovementRepository::new(pool.clone()));
    let res_repo = Arc::new(SqlxReservationRepository::new(pool.clone()));

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let actor_a = Uuid::new_v4();

    // Create warehouses for Tenant A and Tenant B
    let wh_a1 = wh_repo
        .create(
            tenant_a,
            CreateWarehouseData {
                name: "Bodega Central A".into(),
                code: "MAIN-A".into(),
                is_default: true,
                is_active: true,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("create wh_a1");

    let wh_a2 = wh_repo
        .create(
            tenant_a,
            CreateWarehouseData {
                name: "Sucursal Norte A".into(),
                code: "NORTH-A".into(),
                is_default: false,
                is_active: true,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("create wh_a2");

    let wh_b1 = wh_repo
        .create(
            tenant_b,
            CreateWarehouseData {
                name: "Bodega B".into(),
                code: "MAIN-B".into(),
                is_default: true,
                is_active: true,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .expect("create wh_b1");

    // ------------------------------------------------------------------------
    // TEST A: Real Concurrency (10 simultaneous OUT requests on stock = 5)
    // ------------------------------------------------------------------------
    let race_item = Uuid::new_v4();
    let (seed_mov, replayed) = mov_repo
        .record_movement(
            tenant_a,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: race_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 5,
                reason: Some("Initial stock".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("seed-race-{}", Uuid::new_v4()),
                request_hash: "seed-race-hash".to_string(),
            },
        )
        .await
        .expect("seed 5 units");
    assert!(!replayed);
    assert_eq!(seed_mov.balance_after, 5);

    let mut out_set = tokio::task::JoinSet::new();
    for idx in 0..10 {
        let repo = mov_repo.clone();
        let wh_id = wh_a1.id;
        out_set.spawn(async move {
            repo.record_movement(
                tenant_a,
                RecordMovementData {
                    warehouse_id: wh_id,
                    catalog_item_id: race_item,
                    variant_id: None,
                    movement_type: MovementType::Out,
                    quantity_delta: -1,
                    reason: Some(format!("Race OUT #{idx}")),
                    reference_type: None,
                    reference_id: None,
                    actor_id: Some(actor_a),
                    idempotency_key: format!("race-out-{idx}-{}", Uuid::new_v4()),
                    request_hash: format!("race-out-hash-{idx}"),
                },
            )
            .await
        });
    }

    let mut out_ok = 0usize;
    let mut out_conflict = 0usize;
    while let Some(res) = out_set.join_next().await {
        match res.expect("task join") {
            Ok(_) => out_ok += 1,
            Err(AppError::Conflict(_)) => out_conflict += 1,
            Err(other) => panic!("unexpected error in OUT race: {other:?}"),
        }
    }
    assert_eq!(out_ok, 5, "exactly 5 OUT requests must succeed");
    assert_eq!(
        out_conflict, 5,
        "exactly 5 OUT requests must get 409 Conflict"
    );

    let batch_after_out = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: race_item,
                variant_id: None,
            }],
        )
        .await
        .expect("batch after OUT race");
    assert_eq!(batch_after_out[0].on_hand, 0);
    assert_eq!(batch_after_out[0].available, 0);
    assert!(!batch_after_out[0].in_stock);

    // ------------------------------------------------------------------------
    // TEST B: Real Concurrency on Reservations (10 simultaneous holds on stock = 5)
    // ------------------------------------------------------------------------
    let res_race_item = Uuid::new_v4();
    mov_repo
        .record_movement(
            tenant_a,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: res_race_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 5,
                reason: Some("Seed for reservation race".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("seed-res-race-{}", Uuid::new_v4()),
                request_hash: "seed-res-race-hash".to_string(),
            },
        )
        .await
        .expect("seed reservation race item");

    let mut res_set = tokio::task::JoinSet::new();
    for idx in 0..10 {
        let repo = res_repo.clone();
        let wh_id = wh_a1.id;
        res_set.spawn(async move {
            repo.create(
                tenant_a,
                CreateReservationData {
                    warehouse_id: wh_id,
                    catalog_item_id: res_race_item,
                    variant_id: None,
                    quantity: 1,
                    expires_at: Utc::now() + Duration::minutes(10),
                    reference_type: Some("CART".into()),
                    reference_id: Some(Uuid::new_v4()),
                    actor_id: Some(actor_a),
                    idempotency_key: format!("race-res-{idx}-{}", Uuid::new_v4()),
                    request_hash: format!("race-res-hash-{idx}"),
                },
            )
            .await
        });
    }

    let mut res_ok = 0usize;
    let mut res_conflict = 0usize;
    while let Some(r) = res_set.join_next().await {
        match r.expect("join res task") {
            Ok(_) => res_ok += 1,
            Err(AppError::Conflict(_)) => res_conflict += 1,
            Err(other) => panic!("unexpected error in reservation race: {other:?}"),
        }
    }
    assert_eq!(res_ok, 5, "exactly 5 reservations must succeed");
    assert_eq!(
        res_conflict, 5,
        "exactly 5 reservations must get 409 Conflict"
    );

    let batch_after_res = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: res_race_item,
                variant_id: None,
            }],
        )
        .await
        .expect("batch after res race");
    assert_eq!(batch_after_res[0].on_hand, 5);
    assert_eq!(batch_after_res[0].reserved, 5);
    assert_eq!(batch_after_res[0].available, 0);

    // ------------------------------------------------------------------------
    // TEST C: Idempotency (Movement, Reservation, Transfer)
    // ------------------------------------------------------------------------
    let idem_item = Uuid::new_v4();
    let mov_key = format!("idem-mov-{}", Uuid::new_v4());
    let (m1, rep1) = mov_repo
        .record_movement(
            tenant_a,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 20,
                reason: Some("Initial purchase".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: mov_key.clone(),
                request_hash: "idem-mov-hash-v1".to_string(),
            },
        )
        .await
        .expect("first movement");
    let (m2, rep2) = mov_repo
        .record_movement(
            tenant_a,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 20,
                reason: Some("Initial purchase".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: mov_key.clone(),
                request_hash: "idem-mov-hash-v1".to_string(),
            },
        )
        .await
        .expect("replayed movement");
    assert!(!rep1);
    assert!(rep2);
    assert_eq!(m1.id, m2.id);
    assert_eq!(m2.balance_after, 20);

    // Same Idempotency-Key with different request_hash must return 409 Conflict
    let mov_hash_conflict = mov_repo
        .record_movement(
            tenant_a,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 99,
                reason: Some("Changed payload".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: mov_key,
                request_hash: "idem-mov-hash-v2-different".to_string(),
            },
        )
        .await;
    assert!(matches!(mov_hash_conflict, Err(AppError::Conflict(_))));

    // Reservation idempotency
    let res_key = format!("idem-res-{}", Uuid::new_v4());
    let (r1, r_rep1) = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 4,
                expires_at: Utc::now() + Duration::minutes(15),
                reference_type: Some("ORDER".into()),
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: res_key.clone(),
                request_hash: "idem-res-hash-v1".to_string(),
            },
        )
        .await
        .expect("first reservation");
    let (r2, r_rep2) = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 4,
                expires_at: Utc::now() + Duration::minutes(15),
                reference_type: Some("ORDER".into()),
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: res_key.clone(),
                request_hash: "idem-res-hash-v1".to_string(),
            },
        )
        .await
        .expect("replayed reservation");
    assert!(!r_rep1);
    assert!(r_rep2);
    assert_eq!(r1.id, r2.id);

    // Same reservation Idempotency-Key with different request_hash must return 409 Conflict
    let res_hash_conflict = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 8,
                expires_at: Utc::now() + Duration::minutes(15),
                reference_type: Some("ORDER".into()),
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: res_key,
                request_hash: "idem-res-hash-v2-different".to_string(),
            },
        )
        .await;
    assert!(matches!(res_hash_conflict, Err(AppError::Conflict(_))));

    // Verify available = 20 - 4 = 16
    let b_idem = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: idem_item,
                variant_id: None,
            }],
        )
        .await
        .expect("check after idempotent reservation");
    assert_eq!(b_idem[0].on_hand, 20);
    assert_eq!(b_idem[0].reserved, 4);
    assert_eq!(b_idem[0].available, 16);

    // Commit reservation -> on_hand = 16, reserved = 0, available = 16
    let committed = res_repo
        .commit(tenant_a, r1.id, Some(actor_a))
        .await
        .expect("commit reservation");
    assert_eq!(committed.status, ReservationStatus::Committed);

    let b_committed = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: idem_item,
                variant_id: None,
            }],
        )
        .await
        .expect("check after commit");
    assert_eq!(b_committed[0].on_hand, 16);
    assert_eq!(b_committed[0].reserved, 0);
    assert_eq!(b_committed[0].available, 16);

    // Release reservation -> restores available
    let (r_rel, _) = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 6,
                expires_at: Utc::now() + Duration::minutes(15),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("rel-res-{}", Uuid::new_v4()),
                request_hash: "rel-res-hash".to_string(),
            },
        )
        .await
        .expect("create reservation to release");
    let released = res_repo
        .release(
            tenant_a,
            r_rel.id,
            Some(actor_a),
            Some("Cart abandoned".into()),
        )
        .await
        .expect("release reservation");
    assert_eq!(released.status, ReservationStatus::Released);

    let b_released = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: idem_item,
                variant_id: None,
            }],
        )
        .await
        .expect("check after release");
    assert_eq!(b_released[0].on_hand, 16);
    assert_eq!(b_released[0].reserved, 0);
    assert_eq!(b_released[0].available, 16);

    // Lazy expiration of overdue reservation
    let (r_exp, _) = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 5,
                expires_at: Utc::now() + Duration::seconds(60),
                reference_type: Some("EXPIRY_TEST".into()),
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("exp-res-{}", Uuid::new_v4()),
                request_hash: "exp-res-hash".to_string(),
            },
        )
        .await
        .expect("create reservation to expire");

    // Backdate expires_at in DB under RLS to simulate TTL elapsed
    {
        let mut tx = begin_tenant_tx(&pool, tenant_a).await.expect("rls tx");
        sqlx::query(
            "UPDATE stock_reservations SET expires_at = NOW() - INTERVAL '5 seconds' WHERE tenant_id = $1 AND id = $2",
        )
        .bind(tenant_a)
        .bind(r_exp.id)
        .execute(&mut *tx)
        .await
        .expect("backdate expires_at");
        tx.commit().await.expect("commit backdate");
    }

    // Committing an expired reservation must atomically expire it and return 409 Conflict
    let commit_expired = res_repo.commit(tenant_a, r_exp.id, Some(actor_a)).await;
    assert!(matches!(commit_expired, Err(AppError::Conflict(_))));

    // Available stock is restored back to 16
    let b_expired = stock_repo
        .batch_availability(
            tenant_a,
            Some(wh_a1.id),
            &[StockBatchItemQuery {
                catalog_item_id: idem_item,
                variant_id: None,
            }],
        )
        .await
        .expect("check after lazy expiration");
    assert_eq!(b_expired[0].reserved, 0);
    assert_eq!(b_expired[0].available, 16);

    // ------------------------------------------------------------------------
    // TEST D: Atomic Transfer & Transfer Idempotency Replay
    // ------------------------------------------------------------------------
    let tr_key = format!("idem-tr-{}", Uuid::new_v4());
    let (tr1, tr_rep1) = mov_repo
        .record_transfer(
            tenant_a,
            RecordTransferData {
                from_warehouse_id: wh_a1.id,
                to_warehouse_id: wh_a2.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 6,
                reason: Some("Rebalance".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: tr_key.clone(),
                request_hash: "idem-tr-hash-v1".to_string(),
            },
        )
        .await
        .expect("first transfer");
    assert!(!tr_rep1);
    assert_eq!(tr1.out_movement.balance_after, 10);
    assert_eq!(tr1.in_movement.balance_after, 6);

    // Replaying same transfer Idempotency-Key returns same pair idempotently (no error, no double deduction)
    let (tr2, tr_rep2) = mov_repo
        .record_transfer(
            tenant_a,
            RecordTransferData {
                from_warehouse_id: wh_a1.id,
                to_warehouse_id: wh_a2.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 6,
                reason: Some("Rebalance".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: tr_key.clone(),
                request_hash: "idem-tr-hash-v1".to_string(),
            },
        )
        .await
        .expect("idempotent transfer replay");
    assert!(tr_rep2);
    assert_eq!(tr1.out_movement.id, tr2.out_movement.id);
    assert_eq!(tr1.in_movement.id, tr2.in_movement.id);

    // Same transfer Idempotency-Key with different request_hash must return 409 Conflict
    let tr_hash_conflict = mov_repo
        .record_transfer(
            tenant_a,
            RecordTransferData {
                from_warehouse_id: wh_a1.id,
                to_warehouse_id: wh_a2.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 2,
                reason: Some("Different transfer".into()),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: tr_key,
                request_hash: "idem-tr-hash-v2-different".to_string(),
            },
        )
        .await;
    assert!(matches!(tr_hash_conflict, Err(AppError::Conflict(_))));

    // Transfer exceeding available stock must fail with 409 Conflict
    let over_transfer = mov_repo
        .record_transfer(
            tenant_a,
            RecordTransferData {
                from_warehouse_id: wh_a1.id,
                to_warehouse_id: wh_a2.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 99,
                reason: None,
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("over-tr-{}", Uuid::new_v4()),
                request_hash: "over-tr-hash".to_string(),
            },
        )
        .await;
    assert!(matches!(over_transfer, Err(AppError::Conflict(_))));

    // ------------------------------------------------------------------------
    // TEST E: Strict Multi-Tenant RLS Isolation (Tenant A vs Tenant B)
    // ------------------------------------------------------------------------
    let tenant_b_warehouses = wh_repo.list(tenant_b).await.expect("list wh B");
    assert_eq!(tenant_b_warehouses.len(), 1);
    assert_eq!(tenant_b_warehouses[0].id, wh_b1.id);

    let (tenant_b_stock, total_b) = stock_repo
        .list(
            tenant_b,
            &ListStockFilter {
                page: 1,
                limit: 50,
                ..Default::default()
            },
        )
        .await
        .expect("list stock B");
    assert_eq!(total_b, 0);
    assert!(tenant_b_stock.is_empty());

    // Tenant B attempting to use Tenant A's warehouse_id -> 404 NotFound
    let cross_wh_mov = mov_repo
        .record_movement(
            tenant_b,
            RecordMovementData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                movement_type: MovementType::In,
                quantity_delta: 1,
                reason: None,
                reference_type: None,
                reference_id: None,
                actor_id: None,
                idempotency_key: format!("cross-wh-{}", Uuid::new_v4()),
                request_hash: "cross-wh-hash".to_string(),
            },
        )
        .await;
    assert!(matches!(cross_wh_mov, Err(AppError::NotFound(_))));

    // Tenant B attempting to commit/release Tenant A's reservation_id -> 404 NotFound
    let (res_a_active, _) = res_repo
        .create(
            tenant_a,
            CreateReservationData {
                warehouse_id: wh_a1.id,
                catalog_item_id: idem_item,
                variant_id: None,
                quantity: 1,
                expires_at: Utc::now() + Duration::minutes(10),
                reference_type: None,
                reference_id: None,
                actor_id: Some(actor_a),
                idempotency_key: format!("cross-res-target-{}", Uuid::new_v4()),
                request_hash: "cross-res-target-hash".to_string(),
            },
        )
        .await
        .expect("create active reservation for Tenant A");

    let cross_commit = res_repo.commit(tenant_b, res_a_active.id, None).await;
    assert!(matches!(cross_commit, Err(AppError::NotFound(_))));

    let cross_release = res_repo
        .release(tenant_b, res_a_active.id, None, None)
        .await;
    assert!(matches!(cross_release, Err(AppError::NotFound(_))));

    // Append-only enforcement on stock_movements: UPDATE/DELETE must be rejected by PostgreSQL
    {
        let mut tx = begin_tenant_tx(&pool, tenant_a).await.expect("rls tx");
        let upd_err = sqlx::query("UPDATE stock_movements SET reason = 'tampered' WHERE id = $1")
            .bind(m1.id)
            .execute(&mut *tx)
            .await;
        assert!(
            upd_err.is_err(),
            "stock_movements UPDATE must be prohibited"
        );
    }
}
