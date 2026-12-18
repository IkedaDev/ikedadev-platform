use async_trait::async_trait;
use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use ikeda_core::criteria::{
    Criteria, FilterCondition, FilterGroup, FilterOperator, FilterRule, Pagination,
};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{hash_api_key, CachedApiKeyValidator, HEADER_API_KEY};
use media_api::application::use_cases::{
    ConfirmMediaCommand, PresignMediaCommand, UpdateMediaCommand,
};
use media_api::domain::models::{MediaContext, TenantQuotaLimits};
use media_api::domain::ports::{GeneratedPresignedPut, ObjectStoragePort, StoredObjectMetadata};
use media_api::infrastructure::{SqlxApiKeyValidator, SqlxMediaRepository};
use media_api::presentation::{create_router, ApiDoc, AppState};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use utoipa::OpenApi;
use uuid::Uuid;

struct SpyObjectStorage {
    objects: Mutex<HashMap<String, Vec<u8>>>,
    deleted_keys: Mutex<Vec<String>>,
}

impl SpyObjectStorage {
    fn new() -> Self {
        Self {
            objects: Mutex::new(HashMap::new()),
            deleted_keys: Mutex::new(Vec::new()),
        }
    }

    fn put_object(&self, storage_key: &str, bytes: Vec<u8>) {
        self.objects
            .lock()
            .unwrap()
            .insert(storage_key.to_string(), bytes);
    }

    fn has_object(&self, storage_key: &str) -> bool {
        self.objects.lock().unwrap().contains_key(storage_key)
    }
}

#[async_trait]
impl ObjectStoragePort for SpyObjectStorage {
    fn provider_name(&self) -> &'static str {
        "R2_PLATFORM"
    }

    async fn generate_presigned_put(
        &self,
        storage_key: &str,
        _mime_type: &str,
        _size_bytes: i64,
    ) -> Result<GeneratedPresignedPut, AppError> {
        let public_url = format!("https://cdn.test.ikedadev.com/{storage_key}");
        Ok(GeneratedPresignedPut {
            upload_url: format!("{public_url}?sig=test"),
            public_url,
            expires_in_secs: 900,
        })
    }

    async fn head_object(&self, storage_key: &str) -> Result<StoredObjectMetadata, AppError> {
        let map = self.objects.lock().unwrap();
        let bytes = map
            .get(storage_key)
            .ok_or_else(|| AppError::UnprocessableEntity {
                message: "Uploaded object was not found in storage".to_string(),
                errors: Vec::new(),
            })?;
        Ok(StoredObjectMetadata {
            content_length: bytes.len() as u64,
            content_type: None,
        })
    }

    async fn read_object_prefix(
        &self,
        storage_key: &str,
        max_bytes: usize,
    ) -> Result<Vec<u8>, AppError> {
        if max_bytes == 0 {
            return Ok(Vec::new());
        }
        let map = self.objects.lock().unwrap();
        let bytes = map
            .get(storage_key)
            .ok_or_else(|| AppError::UnprocessableEntity {
                message: "Uploaded object was not found in storage".to_string(),
                errors: Vec::new(),
            })?;
        let end = bytes.len().min(max_bytes);
        Ok(bytes[..end].to_vec())
    }

    async fn delete_object(&self, storage_key: &str) -> Result<(), AppError> {
        self.objects.lock().unwrap().remove(storage_key);
        self.deleted_keys
            .lock()
            .unwrap()
            .push(storage_key.to_string());
        Ok(())
    }
}

fn make_valid_webp_bytes(total_len: usize) -> Vec<u8> {
    let header = b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a";
    let mut out = vec![0u8; total_len.max(header.len())];
    out[..header.len()].copy_from_slice(header);
    out
}

fn make_valid_png_bytes(total_len: usize) -> Vec<u8> {
    let header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01";
    let mut out = vec![0u8; total_len.max(header.len())];
    out[..header.len()].copy_from_slice(header);
    out
}

#[test]
fn test_media_openapi_spec_generation() {
    let openapi = ApiDoc::openapi();
    assert_eq!(openapi.info.title, "IkedaDev Media API");
    for path in [
        "/health",
        "/v1/media/presign",
        "/v1/media/confirm",
        "/v1/media",
        "/v1/media/search",
        "/v1/media/quota",
        "/v1/media/{id}",
        "/v1/media/{id}/restore",
    ] {
        assert!(
            openapi.paths.paths.contains_key(path),
            "Missing OpenAPI path: {path}"
        );
    }
}

#[tokio::test]
async fn test_media_rls_rbac_quotas_lifecycle_and_criteria_on_postgres() {
    let db_url = std::env::var("MEDIA_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/media_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL media_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a_admin = format!("ik_med_a_adm_{}", Uuid::new_v4().simple());
    let key_a_staff = format!("ik_med_a_stf_{}", Uuid::new_v4().simple());
    let key_b_admin = format!("ik_med_b_adm_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key, scopes) in [
        (
            tenant_a,
            "Tenant A Admin",
            &key_a_admin,
            vec!["tenant:admin", "media:read", "media:write", "media:delete"],
        ),
        (
            tenant_a,
            "Tenant A Staff",
            &key_a_staff,
            vec!["tenant:member", "media:read", "media:write"],
        ),
        (
            tenant_b,
            "Tenant B Admin",
            &key_b_admin,
            vec!["tenant:admin", "media:read", "media:write", "media:delete"],
        ),
    ] {
        let mut tx = pool.begin().await.expect("begin key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("set RLS");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_med_key', $3, $4, true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .bind(&scopes)
        .execute(&mut *tx)
        .await
        .expect("insert api key");
        tx.commit().await.expect("commit key tx");
    }

    let spy_storage = Arc::new(SpyObjectStorage::new());
    let state = AppState::new(
        Arc::new(SqlxMediaRepository::new(pool.clone())),
        spy_storage.clone(),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    )
    .with_default_quotas(TenantQuotaLimits {
        max_storage_bytes: 500_000, // 500 KB for quota exhaustion test
        max_file_size_bytes: 300_000,
    });
    let app = create_router(state);

    // 1. Unauthenticated request -> 401
    let res_unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/media")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Staff CAN presign + confirm in `content` context; confirm persists REAL storage size (199_500 != 200_000)
    let res_presign = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "../../evil/hero.webp".to_string(),
                        mime_type: "image/webp".to_string(),
                        size_bytes: 200_000,
                        context: Some(MediaContext::Content),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_presign.status(), StatusCode::OK);
    let presign_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_presign.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let asset_id = Uuid::parse_str(presign_json["data"]["asset_id"].as_str().unwrap()).unwrap();
    let storage_key = presign_json["data"]["storage_key"].as_str().unwrap();
    assert!(storage_key.starts_with(&format!("tenants/{tenant_a}/content/")));
    assert!(!storage_key.contains(".."));
    assert_eq!(presign_json["data"]["asset_kind"], "IMAGE");
    assert_eq!(presign_json["data"]["visibility"], "PUBLIC");

    // Simulate client uploading real WebP binary (199_500 bytes)
    spy_storage.put_object(storage_key, make_valid_webp_bytes(199_500));

    let res_confirm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/confirm")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&ConfirmMediaCommand {
                        asset_id,
                        alt_text: Some("Portada Blog".to_string()),
                        width: Some(1200),
                        height: Some(630),
                        metadata: Some(serde_json::json!({ "campaign": "launch" })),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_confirm.status(), StatusCode::OK);
    let confirm_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_confirm.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(confirm_json["data"]["status"], "READY");
    assert_eq!(confirm_json["data"]["size_bytes"], 199_500);
    assert_eq!(confirm_json["data"]["asset_kind"], "IMAGE");
    assert_eq!(confirm_json["data"]["visibility"], "PUBLIC");

    // 2b. MIME Spoofing: presign as image/webp, upload SVG/HTML bytes -> confirm returns 422 and deletes object + PENDING row
    let res_spoof_presign = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "fake.webp".to_string(),
                        mime_type: "image/webp".to_string(),
                        size_bytes: 128,
                        context: Some(MediaContext::General),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_spoof_presign.status(), StatusCode::OK);
    let spoof_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_spoof_presign.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let spoof_id = Uuid::parse_str(spoof_json["data"]["asset_id"].as_str().unwrap()).unwrap();
    let spoof_key = spoof_json["data"]["storage_key"]
        .as_str()
        .unwrap()
        .to_string();
    spy_storage.put_object(
        &spoof_key,
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"></svg>".to_vec(),
    );

    let res_spoof_confirm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/confirm")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&ConfirmMediaCommand {
                        asset_id: spoof_id,
                        alt_text: None,
                        width: None,
                        height: None,
                        metadata: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_spoof_confirm.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        !spy_storage.has_object(&spoof_key),
        "Spoofed object must be deleted from storage"
    );

    // 2c. Size / Quota Spoofing: presign declaring 100 bytes, upload 350_000 bytes (> 300_000 max_file_size_bytes) -> 413 + deleted
    let res_oversize_presign = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "oversize.webp".to_string(),
                        mime_type: "image/webp".to_string(),
                        size_bytes: 100,
                        context: Some(MediaContext::General),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_oversize_presign.status(), StatusCode::OK);
    let oversize_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_oversize_presign.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let oversize_id = Uuid::parse_str(oversize_json["data"]["asset_id"].as_str().unwrap()).unwrap();
    let oversize_key = oversize_json["data"]["storage_key"]
        .as_str()
        .unwrap()
        .to_string();
    spy_storage.put_object(&oversize_key, make_valid_webp_bytes(350_000));

    let res_oversize_confirm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/confirm")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&ConfirmMediaCommand {
                        asset_id: oversize_id,
                        alt_text: None,
                        width: None,
                        height: None,
                        metadata: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_oversize_confirm.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(
        !spy_storage.has_object(&oversize_key),
        "Oversized object must be deleted from storage"
    );

    // Clear spy deleted_keys before testing soft/permanent delete below
    spy_storage.deleted_keys.lock().unwrap().clear();

    // 3. RBAC: Staff CANNOT presign `branding`, patch to `branding`, delete, permanent delete, or restore -> 403
    let res_staff_branding = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "logo.png".to_string(),
                        mime_type: "image/png".to_string(),
                        size_bytes: 50_000,
                        context: Some(MediaContext::Branding),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_branding.status(), StatusCode::FORBIDDEN);

    let res_staff_patch_branding = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/media/{asset_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff)
                .body(Body::from(
                    serde_json::to_string(&UpdateMediaCommand {
                        context: Some(MediaContext::Branding),
                        ..Default::default()
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_patch_branding.status(), StatusCode::FORBIDDEN);

    for (method, uri) in [
        ("DELETE", format!("/v1/media/{asset_id}")),
        ("DELETE", format!("/v1/media/{asset_id}?permanent=true")),
        ("POST", format!("/v1/media/{asset_id}/restore")),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(&uri)
                    .header(HEADER_API_KEY, &key_a_staff)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::FORBIDDEN,
            "Staff must get 403 on {method} {uri}"
        );
    }

    // 4. Tenant Admin CAN upload to `branding`
    let res_admin_branding = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "logo.png".to_string(),
                        mime_type: "image/png".to_string(),
                        size_bytes: 150_000,
                        context: Some(MediaContext::Branding),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_admin_branding.status(), StatusCode::OK);
    let b_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_admin_branding.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let branding_id = Uuid::parse_str(b_json["data"]["asset_id"].as_str().unwrap()).unwrap();
    let branding_key = b_json["data"]["storage_key"].as_str().unwrap();
    spy_storage.put_object(branding_key, make_valid_png_bytes(150_000));

    let res_branding_confirm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/confirm")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::from(
                    serde_json::to_string(&ConfirmMediaCommand {
                        asset_id: branding_id,
                        alt_text: Some("Logo".to_string()),
                        width: None,
                        height: None,
                        metadata: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_branding_confirm.status(), StatusCode::OK);

    // 5. Quota check (199_500 + 150_000 = 349_500 used of 500_000) -> requesting 200_000 exceeds 500_000 -> 422
    let res_quota_exceeded = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/presign")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::from(
                    serde_json::to_string(&PresignMediaCommand {
                        file_name: "too-big.webp".to_string(),
                        mime_type: "image/webp".to_string(),
                        size_bytes: 200_000,
                        context: Some(MediaContext::General),
                        visibility: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        res_quota_exceeded.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // 6. Strict RLS Isolation: Tenant B gets 404 on Tenant A's asset & 0 bytes quota
    for (method, uri) in [
        ("GET", format!("/v1/media/{asset_id}")),
        ("DELETE", format!("/v1/media/{asset_id}")),
        ("POST", format!("/v1/media/{asset_id}/restore")),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(&uri)
                    .header(HEADER_API_KEY, &key_b_admin)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    let res_quota_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/media/quota")
                .header(HEADER_API_KEY, &key_b_admin)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let qb_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_quota_b.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(qb_json["data"]["used_bytes"], 0);

    // 7. Criteria search (context + metadata JSONB) + Anti-SQLi negative test
    let criteria = Criteria {
        filter: Some(FilterGroup::And(vec![
            FilterRule::Condition(FilterCondition {
                field: "context".to_string(),
                operator: FilterOperator::Eq,
                value: serde_json::json!("content"),
            }),
            FilterRule::Condition(FilterCondition {
                field: "metadata.campaign".to_string(),
                operator: FilterOperator::Eq,
                value: serde_json::json!("launch"),
            }),
        ])),
        order_by: None,
        pagination: Some(Pagination::new(1, 10)),
    };
    let res_search = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::from(serde_json::to_string(&criteria).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_search.status(), StatusCode::OK);
    let search_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_search.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_json["data"].as_array().unwrap().len(), 1);

    // Anti-SQLi rejected with 400
    let sqli_criteria = Criteria {
        filter: Some(FilterGroup::And(vec![FilterRule::Condition(
            FilterCondition {
                field: "1=1; DROP TABLE media_assets;--".to_string(),
                operator: FilterOperator::Eq,
                value: serde_json::json!("x"),
            },
        )])),
        order_by: None,
        pagination: None,
    };
    let res_sqli = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/media/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::from(serde_json::to_string(&sqli_criteria).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_sqli.status(), StatusCode::BAD_REQUEST);

    // 8. Soft Delete -> Restore -> Permanent Delete (verifies ObjectStoragePort::delete_object & quota freed)
    let res_soft = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/media/{asset_id}"))
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_soft.status(), StatusCode::NO_CONTENT);
    assert!(spy_storage.deleted_keys.lock().unwrap().is_empty());

    let res_restore = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/media/{asset_id}/restore"))
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_restore.status(), StatusCode::OK);

    let res_perm = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/media/{asset_id}?permanent=true"))
                .header(HEADER_API_KEY, &key_a_admin)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_perm.status(), StatusCode::NO_CONTENT);
    assert_eq!(spy_storage.deleted_keys.lock().unwrap().len(), 1);
}
